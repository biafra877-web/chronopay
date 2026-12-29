#![cfg(test)]

use super::*;
use soroban_sdk::{
    contract, contractimpl,
    testutils::{Address as _, Ledger},
    token, Address, Env,
};

#[contract]
pub struct MockEmployerRegistry;

#[contractimpl]
impl MockEmployerRegistry {
    pub fn is_owner_active(env: Env, owner: Address) -> bool {
        env.storage().persistent().get(&owner).unwrap_or(false)
    }

    pub fn set_owner_active(env: Env, owner: Address, active: bool) {
        env.storage().persistent().set(&owner, &active);
    }
}

#[contract]
pub struct MockYieldVault;

#[contractimpl]
impl MockYieldVault {
    pub fn deposit(env: Env, from: Address, token: Address, amount: i128) -> i128 {
        let vault_addr = env.current_contract_address();
        let token_client = token::Client::new(&env, &token);
        token_client.transfer_from(&vault_addr, &from, &vault_addr, &amount);
        let cur: i128 = env
            .storage()
            .persistent()
            .get(&(from.clone(), token.clone()))
            .unwrap_or(0);
        let next = cur + amount;
        env.storage().persistent().set(&(from, token), &next);
        next
    }

    pub fn withdraw(env: Env, to: Address, token: Address, amount: i128) -> i128 {
        let vault_addr = env.current_contract_address();
        let cur: i128 = env
            .storage()
            .persistent()
            .get(&(to.clone(), token.clone()))
            .unwrap_or(0);
        assert!(cur >= amount, "insufficient vault balance");
        let next = cur - amount;
        env.storage()
            .persistent()
            .set(&(to.clone(), token.clone()), &next);
        let token_client = token::Client::new(&env, &token);
        token_client.transfer(&vault_addr, &to, &amount);
        amount
    }

    pub fn balance(env: Env, owner: Address, token: Address) -> i128 {
        env.storage().persistent().get(&(owner, token)).unwrap_or(0)
    }

    pub fn accrue_yield(env: Env, owner: Address, token: Address, yield_amount: i128) {
        let cur: i128 = env
            .storage()
            .persistent()
            .get(&(owner.clone(), token.clone()))
            .unwrap_or(0);
        env.storage()
            .persistent()
            .set(&(owner, token), &(cur + yield_amount));
    }
}

fn create_token<'a>(
    env: &Env,
    admin: &Address,
) -> (token::Client<'a>, token::StellarAssetClient<'a>, Address) {
    let sac = env.register_stellar_asset_contract_v2(admin.clone());
    let addr = sac.address();
    (
        token::Client::new(env, &addr),
        token::StellarAssetClient::new(env, &addr),
        addr,
    )
}

struct Harness<'a> {
    env: Env,
    client: PayrollTreasuryContractClient<'a>,
    token: token::Client<'a>,
    token_addr: Address,
    token_admin: Address,
    employer: Address,
    employee: Address,
    fee_collector: Address,
}

fn setup(fee_bps: u32) -> Harness<'static> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| l.timestamp = 1_700_000_000);

    let admin = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let employer = Address::generate(&env);
    let employee = Address::generate(&env);
    let fee_collector = Address::generate(&env);

    let (token, asset_admin, token_addr) = create_token(&env, &token_admin);
    asset_admin.mint(&employer, &50_000_000);

    let cid = env.register(PayrollTreasuryContract, ());
    let client = PayrollTreasuryContractClient::new(&env, &cid);
    client.initialize(&admin, &token_addr, &fee_collector, &fee_bps, &None);

    Harness {
        env,
        client,
        token,
        token_addr,
        token_admin,
        employer,
        employee,
        fee_collector,
    }
}

#[test]
fn test_continuous_accrual_ewa_cap_solvency_and_reconciliation() {
    let h = setup(0);
    h.client
        .fund_treasury(&h.employer, &h.token_addr, &10_000_000);

    // Stream: 1_000/sec for 1_000s = 1_000_000 total_allocation
    // 20% tax withholding (2000 bps), 80% EWA draw cap (8000 bps)
    let start = 1_700_000_000u64;
    let end = start + 1_000;
    let sid = h.client.create_stream(
        &h.employer,
        &h.employee,
        &h.token_addr,
        &1_000,
        &start,
        &end,
        &2_000,
        &8_000,
    );
    assert_eq!(sid, 1);
    assert_eq!(h.client.stream_count(), 1);

    // Solvency guard: cannot withdraw reserved funds (free surplus = 9_000_000)
    assert!(h
        .client
        .try_withdraw_surplus(&h.employer, &h.token_addr, &9_500_000)
        .is_err());

    // Advance 500s (50% of period):
    // gross = 500_000, tax = 100_000, net = 400_000, unlocked (80%) = 320_000
    h.env.ledger().with_mut(|l| l.timestamp = start + 500);
    let snap = h.client.get_accrual(&sid);
    assert_eq!(snap.gross_accrued, 500_000);
    assert_eq!(snap.tax_accrued, 100_000);
    assert_eq!(snap.net_accrued, 400_000);
    assert_eq!(snap.unlocked_net, 320_000);
    assert_eq!(snap.withdrawable_net, 320_000);

    // Drawing more than EWA cap must fail
    assert!(h.client.try_withdraw_earned(&sid, &320_001).is_err());

    // Draw 300_000
    let paid = h.client.withdraw_earned(&sid, &300_000);
    assert_eq!(paid, 300_000);
    assert_eq!(h.token.balance(&h.employee), 300_000);

    // Cannot reconcile before end_time
    assert!(h.client.try_reconcile_stream(&sid).is_err());

    // Advance past end_time -> total net = 800_000, tax = 200_000
    // Remaining net = 500_000
    h.env.ledger().with_mut(|l| l.timestamp = end + 10);
    let final_paid = h.client.reconcile_stream(&sid);
    assert_eq!(final_paid, 500_000);
    assert_eq!(h.token.balance(&h.employee), 800_000);

    let stream = h.client.get_stream(&sid);
    assert_eq!(stream.status, StreamStatus::Reconciled);
    assert_eq!(stream.tax_accounted, 200_000);

    let treasury = h.client.get_treasury(&h.employer, &h.token_addr);
    assert_eq!(treasury.reserved, 0);
    assert_eq!(treasury.tax_withheld, 200_000);
    assert_eq!(treasury.deposited, 9_200_000);

    // Employer can withdraw free surplus (9_200_000 - 200_000 = 9_000_000)
    // but cannot withdraw escrowed tax_withheld
    assert!(h
        .client
        .try_withdraw_surplus(&h.employer, &h.token_addr, &9_000_001)
        .is_err());
    h.client
        .withdraw_surplus(&h.employer, &h.token_addr, &9_000_000);

    // Remit tax to authority
    let tax_authority = Address::generate(&h.env);
    h.client
        .remit_tax(&h.employer, &h.token_addr, &tax_authority, &200_000);
    assert_eq!(h.token.balance(&tax_authority), 200_000);
    let after_tax = h.client.get_treasury(&h.employer, &h.token_addr);
    assert_eq!(after_tax.deposited, 0);
    assert_eq!(after_tax.tax_withheld, 0);
}

#[test]
fn test_mid_period_cancel_stream_settles_pro_rata_and_frees_surplus() {
    let h = setup(0);
    h.client
        .fund_treasury(&h.employer, &h.token_addr, &5_000_000);

    let start = 1_700_000_000u64;
    let end = start + 1_000;
    let sid = h.client.create_stream(
        &h.employer,
        &h.employee,
        &h.token_addr,
        &1_000,
        &start,
        &end,
        &1_000, // 10% tax
        &8_000,
    );

    // Cancel at 400s: gross = 400_000, tax = 40_000, net = 360_000
    h.env.ledger().with_mut(|l| l.timestamp = start + 400);
    let settled = h.client.cancel_stream(&sid);
    assert_eq!(settled, 360_000);
    assert_eq!(h.token.balance(&h.employee), 360_000);

    let stream = h.client.get_stream(&sid);
    assert_eq!(stream.status, StreamStatus::Cancelled);
    assert_eq!(stream.tax_accounted, 40_000);

    let treasury = h.client.get_treasury(&h.employer, &h.token_addr);
    assert_eq!(treasury.reserved, 0);
    assert_eq!(treasury.tax_withheld, 40_000);
    assert_eq!(treasury.deposited, 4_640_000);

    // Double cancel / reconcile must fail
    assert!(h.client.try_cancel_stream(&sid).is_err());
    assert!(h.client.try_reconcile_stream(&sid).is_err());
}

#[test]
fn test_linked_employer_registry_pause_and_safe_exit() {
    let h = setup(0);
    let reg_id = h.env.register(MockEmployerRegistry, ());
    let reg_client = MockEmployerRegistryClient::new(&h.env, &reg_id);

    h.client
        .update_config(&h.fee_collector, &25, &Some(reg_id.clone()));

    // Unverified / inactive employer is blocked from funding
    assert!(h
        .client
        .try_fund_treasury(&h.employer, &h.token_addr, &1_000_000)
        .is_err());

    // Activate employer in registry -> funding & stream creation succeed
    reg_client.set_owner_active(&h.employer, &true);
    h.client
        .fund_treasury(&h.employer, &h.token_addr, &2_000_000);
    let start = 1_700_000_000u64;
    let end = start + 1_000;
    let sid = h.client.create_stream(
        &h.employer,
        &h.employee,
        &h.token_addr,
        &1_000,
        &start,
        &end,
        &1_000,
        &8_000,
    );

    // Pause blocks new deposits, streams, and EWA draws
    h.client.set_paused(&true);
    assert!(h
        .client
        .try_fund_treasury(&h.employer, &h.token_addr, &100_000)
        .is_err());
    assert!(h.client.try_withdraw_earned(&sid, &0).is_err());

    // Safe exit: reconcile_stream & withdraw_surplus remain available while paused
    h.env.ledger().with_mut(|l| l.timestamp = end + 1);
    let paid = h.client.reconcile_stream(&sid);
    assert_eq!(paid, 900_000);
    h.client
        .withdraw_surplus(&h.employer, &h.token_addr, &1_000_000);
}

#[test]
fn test_multi_token_isolation_and_allowlist() {
    let h = setup(0);
    let (_, eurc_admin, eurc_addr) = create_token(&h.env, &h.token_admin);
    eurc_admin.mint(&h.employer, &10_000_000);

    // Disallowed token cannot be funded
    assert!(!h.client.is_token_allowed(&eurc_addr));
    assert!(h
        .client
        .try_fund_treasury(&h.employer, &eurc_addr, &1_000_000)
        .is_err());

    // Allowlist EURC
    h.client.set_token_allowed(&eurc_addr, &true);
    assert!(h.client.is_token_allowed(&eurc_addr));

    h.client
        .fund_treasury(&h.employer, &h.token_addr, &1_000_000);
    h.client.fund_treasury(&h.employer, &eurc_addr, &2_000_000);

    let start = 1_700_000_000u64;
    let end = start + 1_000;
    let sid_usdc = h.client.create_stream(
        &h.employer,
        &h.employee,
        &h.token_addr,
        &500,
        &start,
        &end,
        &0,
        &10_000,
    );
    let sid_eurc = h.client.create_stream(
        &h.employer,
        &h.employee,
        &eurc_addr,
        &1_000,
        &start,
        &end,
        &0,
        &10_000,
    );

    assert_eq!(
        h.client.get_treasury(&h.employer, &h.token_addr).reserved,
        500_000
    );
    assert_eq!(
        h.client.get_treasury(&h.employer, &eurc_addr).reserved,
        1_000_000
    );

    h.env.ledger().with_mut(|l| l.timestamp = start + 500);
    assert_eq!(h.client.withdraw_earned(&sid_usdc, &0), 250_000);
    assert_eq!(h.client.withdraw_earned(&sid_eurc, &0), 500_000);

    let eurc_client = token::Client::new(&h.env, &eurc_addr);
    assert_eq!(h.token.balance(&h.employee), 250_000);
    assert_eq!(eurc_client.balance(&h.employee), 500_000);
}

#[test]
fn test_protocol_fee_split_and_boundary_guards() {
    let h = setup(50); // 0.50% fee
    h.client
        .fund_treasury(&h.employer, &h.token_addr, &5_000_000);

    let start = 1_700_000_100u64;
    let end = start + 1_000;

    // Invalid schedule / bps rejected
    assert!(h
        .client
        .try_create_stream(
            &h.employer,
            &h.employee,
            &h.token_addr,
            &0,
            &start,
            &end,
            &0,
            &8_000
        )
        .is_err());
    assert!(h
        .client
        .try_create_stream(
            &h.employer,
            &h.employee,
            &h.token_addr,
            &1_000,
            &end,
            &start,
            &0,
            &8_000
        )
        .is_err());
    assert!(h
        .client
        .try_create_stream(
            &h.employer,
            &h.employee,
            &h.token_addr,
            &1_000,
            &start,
            &end,
            &10_000,
            &8_000
        )
        .is_err());

    let sid = h.client.create_stream(
        &h.employer,
        &h.employee,
        &h.token_addr,
        &1_000,
        &start,
        &end,
        &0,
        &10_000,
    );

    // Before start_time -> nothing to withdraw
    assert!(h.client.try_withdraw_earned(&sid, &0).is_err());

    // Advance 200s -> 200_000 withdrawable, 50 bps fee = 1_000, payout = 199_000
    h.env.ledger().with_mut(|l| l.timestamp = start + 200);
    let payout = h.client.withdraw_earned(&sid, &0);
    assert_eq!(payout, 199_000);
    assert_eq!(h.token.balance(&h.employee), 199_000);
    assert_eq!(h.token.balance(&h.fee_collector), 1_000);
}

#[test]
fn test_two_step_admin_and_randomized_solvency_invariant() {
    let h = setup(25); // 0.25% protocol fee
    let new_admin = Address::generate(&h.env);
    assert!(h.client.try_accept_admin().is_err());
    h.client.propose_admin(&new_admin);
    h.client.accept_admin();
    assert_eq!(h.client.get_config().admin, new_admin);

    let contract_addr = h.client.address.clone();
    let tax_recipient = Address::generate(&h.env);
    let mut now = 1_700_000_000u64;
    let mut seed: u64 = 0x5EED_C410_9047_1234;
    let mut stream_ids = [0u64; 16];
    let mut stream_count = 0usize;

    let next_rand = |s: &mut u64| -> u64 {
        *s = s
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        *s >> 32
    };

    h.client
        .fund_treasury(&h.employer, &h.token_addr, &10_000_000);

    for _step in 0..60 {
        now += (next_rand(&mut seed) % 120) + 1;
        h.env.ledger().with_mut(|l| l.timestamp = now);

        let op = next_rand(&mut seed) % 6;
        match op {
            0 => {
                // Fund random small amount if employer has balance
                let emp_bal = h.token.balance(&h.employer);
                if emp_bal >= 500_000 {
                    let amt = ((next_rand(&mut seed) % 400_000) + 50_000) as i128;
                    let _ = h.client.try_fund_treasury(&h.employer, &h.token_addr, &amt);
                }
            }
            1 if stream_count < stream_ids.len() => {
                let rate = ((next_rand(&mut seed) % 500) + 100) as i128;
                let dur = (next_rand(&mut seed) % 500) + 200;
                let tax_bps = ((next_rand(&mut seed) % 30) * 100) as u32;
                let ewa_bps = (((next_rand(&mut seed) % 6) + 5) * 1000) as u32;
                if let Ok(Ok(sid)) = h.client.try_create_stream(
                    &h.employer,
                    &h.employee,
                    &h.token_addr,
                    &rate,
                    &now,
                    &(now + dur),
                    &tax_bps,
                    &ewa_bps,
                ) {
                    stream_ids[stream_count] = sid;
                    stream_count += 1;
                }
            }
            2 if stream_count > 0 => {
                let idx = (next_rand(&mut seed) as usize) % stream_count;
                let _ = h.client.try_withdraw_earned(&stream_ids[idx], &0);
            }
            3 if stream_count > 0 => {
                let idx = (next_rand(&mut seed) as usize) % stream_count;
                let _ = h.client.try_reconcile_stream(&stream_ids[idx]);
            }
            4 if stream_count > 0 => {
                let idx = (next_rand(&mut seed) as usize) % stream_count;
                let _ = h.client.try_cancel_stream(&stream_ids[idx]);
            }
            _ => {
                let t = h.client.get_treasury(&h.employer, &h.token_addr);
                let free = t.deposited - t.reserved - t.tax_withheld;
                if free > 10_000 {
                    let _ = h
                        .client
                        .try_withdraw_surplus(&h.employer, &h.token_addr, &(free / 2));
                }
                if t.tax_withheld > 0 {
                    let _ = h.client.try_remit_tax(
                        &h.employer,
                        &h.token_addr,
                        &tax_recipient,
                        &t.tax_withheld,
                    );
                }
            }
        }

        // Core solvency & backing invariants must hold after every single step
        let t = h.client.get_treasury(&h.employer, &h.token_addr);
        assert!(t.deposited >= 0);
        assert!(t.reserved >= 0);
        assert!(t.tax_withheld >= 0);
        assert!(
            t.deposited >= t.reserved + t.tax_withheld,
            "Solvency violated: deposited={} < reserved={} + tax={}",
            t.deposited,
            t.reserved,
            t.tax_withheld
        );
        assert_eq!(h.token.balance(&contract_addr), t.deposited);
    }
}

#[test]
fn test_yield_vault_deploy_auto_recall_and_harvest() {
    let h = setup(0);
    let vault_id = h.env.register(MockYieldVault, ());
    let vault_client = MockYieldVaultClient::new(&h.env, &vault_id);

    h.client
        .set_yield_vault(&h.token_addr, &Some(vault_id.clone()));
    assert_eq!(
        h.client.get_yield_vault(&h.token_addr),
        Some(vault_id.clone())
    );

    h.client
        .fund_treasury(&h.employer, &h.token_addr, &1_000_000);
    let start = 1_700_000_000u64;
    let end = start + 1_000;
    let sid = h.client.create_stream(
        &h.employer,
        &h.employee,
        &h.token_addr,
        &1_000,
        &start,
        &end,
        &2_000, // 20% tax
        &8_000, // 80% EWA cap
    );

    // Deploy 100% of reserved payroll into yield vault
    let after_dep = h
        .client
        .deploy_to_yield(&h.employer, &h.token_addr, &1_000_000);
    assert_eq!(after_dep.yield_principal, 1_000_000);
    assert_eq!(h.token.balance(&h.client.address), 0);
    assert_eq!(h.token.balance(&vault_id), 1_000_000);

    // Cannot swap/remove yield vault while principal is deployed
    assert!(h.client.try_set_yield_vault(&h.token_addr, &None).is_err());

    // Simulate 5% yield accrual in the vault
    let asset_admin = token::StellarAssetClient::new(&h.env, &h.token_addr);
    asset_admin.mint(&vault_id, &50_000);
    vault_client.accrue_yield(&h.client.address, &h.token_addr, &50_000);

    let summary = h.client.get_yield_summary(&h.employer, &h.token_addr);
    assert_eq!(summary.principal, 1_000_000);
    assert_eq!(summary.estimated_yield, 50_000);

    // Advance 500s and withdraw 300_000 -> auto-recalls 300_000 from vault just-in-time
    h.env.ledger().with_mut(|l| l.timestamp = start + 500);
    let paid = h.client.withdraw_earned(&sid, &300_000);
    assert_eq!(paid, 300_000);
    assert_eq!(h.token.balance(&h.employee), 300_000);

    let mid_t = h.client.get_treasury(&h.employer, &h.token_addr);
    assert_eq!(mid_t.yield_principal, 700_000);
    assert_eq!(mid_t.deposited, 700_000);

    // Harvest 50_000 accrued yield without touching principal
    let yield_recipient = Address::generate(&h.env);
    let harvested = h
        .client
        .harvest_yield(&h.employer, &h.token_addr, &yield_recipient);
    assert_eq!(harvested, 50_000);
    assert_eq!(h.token.balance(&yield_recipient), 50_000);

    // Advance past end_time and reconcile -> auto-recalls remaining 500_000 net payout
    h.env.ledger().with_mut(|l| l.timestamp = end + 10);
    let final_paid = h.client.reconcile_stream(&sid);
    assert_eq!(final_paid, 500_000);
    assert_eq!(h.token.balance(&h.employee), 800_000);

    // Remaining 200_000 is tax_withheld still in yield; recall and remit
    let post_rec = h.client.get_treasury(&h.employer, &h.token_addr);
    assert_eq!(post_rec.yield_principal, 200_000);
    assert_eq!(post_rec.tax_withheld, 200_000);

    let tax_auth = Address::generate(&h.env);
    h.client
        .remit_tax(&h.employer, &h.token_addr, &tax_auth, &200_000);
    assert_eq!(h.token.balance(&tax_auth), 200_000);

    let final_t = h.client.get_treasury(&h.employer, &h.token_addr);
    assert_eq!(final_t.deposited, 0);
    assert_eq!(final_t.yield_principal, 0);
    assert_eq!(h.token.balance(&vault_id), 0);
}

#[test]
fn test_randomized_yield_solvency_invariant() {
    let h = setup(25);
    let vault_id = h.env.register(MockYieldVault, ());
    let vault_client = MockYieldVaultClient::new(&h.env, &vault_id);
    let asset_admin = token::StellarAssetClient::new(&h.env, &h.token_addr);
    h.client
        .set_yield_vault(&h.token_addr, &Some(vault_id.clone()));

    let contract_addr = h.client.address.clone();
    let yield_recipient = Address::generate(&h.env);
    let tax_recipient = Address::generate(&h.env);
    let mut now = 1_700_000_000u64;
    let mut seed: u64 = 0xBEEF_9988_7766_5544;
    let mut stream_ids = [0u64; 12];
    let mut stream_count = 0usize;

    let next_rand = |s: &mut u64| -> u64 {
        *s = s
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        *s >> 32
    };

    h.client
        .fund_treasury(&h.employer, &h.token_addr, &10_000_000);

    for _step in 0..70 {
        now += (next_rand(&mut seed) % 120) + 1;
        h.env.ledger().with_mut(|l| l.timestamp = now);

        let op = next_rand(&mut seed) % 8;
        match op {
            0 => {
                let t = h.client.get_treasury(&h.employer, &h.token_addr);
                let liquid = t.deposited - t.yield_principal;
                if liquid > 20_000 {
                    let amt = ((next_rand(&mut seed) % (liquid as u64 / 2)) + 1_000) as i128;
                    let _ = h
                        .client
                        .try_deploy_to_yield(&h.employer, &h.token_addr, &amt);
                }
            }
            1 => {
                let t = h.client.get_treasury(&h.employer, &h.token_addr);
                if t.yield_principal > 10_000 {
                    let amt =
                        ((next_rand(&mut seed) % (t.yield_principal as u64 / 2)) + 1_000) as i128;
                    let _ = h
                        .client
                        .try_recall_from_yield(&h.employer, &h.token_addr, &amt);
                }
            }
            2 => {
                let t = h.client.get_treasury(&h.employer, &h.token_addr);
                if t.yield_principal > 0 {
                    let y = ((next_rand(&mut seed) % 5_000) + 100) as i128;
                    asset_admin.mint(&vault_id, &y);
                    vault_client.accrue_yield(&contract_addr, &h.token_addr, &y);
                    let _ =
                        h.client
                            .try_harvest_yield(&h.employer, &h.token_addr, &yield_recipient);
                }
            }
            3 if stream_count < stream_ids.len() => {
                let rate = ((next_rand(&mut seed) % 400) + 100) as i128;
                let dur = (next_rand(&mut seed) % 400) + 200;
                if let Ok(Ok(sid)) = h.client.try_create_stream(
                    &h.employer,
                    &h.employee,
                    &h.token_addr,
                    &rate,
                    &now,
                    &(now + dur),
                    &1_500,
                    &8_000,
                ) {
                    stream_ids[stream_count] = sid;
                    stream_count += 1;
                }
            }
            4 if stream_count > 0 => {
                let idx = (next_rand(&mut seed) as usize) % stream_count;
                let _ = h.client.try_withdraw_earned(&stream_ids[idx], &0);
            }
            5 if stream_count > 0 => {
                let idx = (next_rand(&mut seed) as usize) % stream_count;
                let _ = h.client.try_reconcile_stream(&stream_ids[idx]);
            }
            6 if stream_count > 0 => {
                let idx = (next_rand(&mut seed) as usize) % stream_count;
                let _ = h.client.try_cancel_stream(&stream_ids[idx]);
            }
            _ => {
                let t = h.client.get_treasury(&h.employer, &h.token_addr);
                if t.tax_withheld > 0 {
                    let _ = h.client.try_remit_tax(
                        &h.employer,
                        &h.token_addr,
                        &tax_recipient,
                        &t.tax_withheld,
                    );
                }
            }
        }

        let t = h.client.get_treasury(&h.employer, &h.token_addr);
        assert!(t.deposited >= 0);
        assert!(t.reserved >= 0);
        assert!(t.tax_withheld >= 0);
        assert!(t.yield_principal >= 0);
        assert!(t.deposited >= t.yield_principal);
        assert!(t.deposited >= t.reserved + t.tax_withheld);
        assert_eq!(
            h.token.balance(&contract_addr) + t.yield_principal,
            t.deposited
        );
    }
}

#[test]
fn test_batch_create_and_reconcile_streams() {
    let h = setup(0);
    h.client
        .fund_treasury(&h.employer, &h.token_addr, &1_000_000);

    // Empty batch rejected
    let empty_specs: soroban_sdk::Vec<StreamSpec> = soroban_sdk::Vec::new(&h.env);
    assert!(h
        .client
        .try_create_streams_batch(&h.employer, &h.token_addr, &empty_specs)
        .is_err());

    let empty_ids: soroban_sdk::Vec<u64> = soroban_sdk::Vec::new(&h.env);
    assert!(h.client.try_reconcile_streams_batch(&empty_ids).is_err());

    let start = 1_700_000_000u64;
    let end = start + 1_000;

    // Over-surplus batch rejected with zero partial state mutation
    let mut too_big: soroban_sdk::Vec<StreamSpec> = soroban_sdk::Vec::new(&h.env);
    for _ in 0..3 {
        too_big.push_back(StreamSpec {
            employee: Address::generate(&h.env),
            rate_per_second: 500,
            start_time: start,
            end_time: end,
            withholding_bps: 1_000,
            ewa_cap_bps: 8_000,
        });
    }
    assert!(h
        .client
        .try_create_streams_batch(&h.employer, &h.token_addr, &too_big)
        .is_err());
    assert_eq!(h.client.stream_count(), 0);

    // Valid batch of 5 streams (100/sec * 1000s = 100_000 each = 500_000 total)
    let mut specs: soroban_sdk::Vec<StreamSpec> = soroban_sdk::Vec::new(&h.env);
    let mut employees: [Option<Address>; 5] = [None, None, None, None, None];
    for slot in employees.iter_mut() {
        let emp = Address::generate(&h.env);
        specs.push_back(StreamSpec {
            employee: emp.clone(),
            rate_per_second: 100,
            start_time: start,
            end_time: end,
            withholding_bps: 2_000, // 20% tax
            ewa_cap_bps: 8_000,
        });
        *slot = Some(emp);
    }

    let ids = h
        .client
        .create_streams_batch(&h.employer, &h.token_addr, &specs);
    assert_eq!(ids.len(), 5);
    assert_eq!(h.client.stream_count(), 5);
    assert_eq!(
        h.client.get_treasury(&h.employer, &h.token_addr).reserved,
        500_000
    );

    // Advance past end_time and batch reconcile all 5 streams
    h.env.ledger().with_mut(|l| l.timestamp = end + 10);
    let total_paid = h.client.reconcile_streams_batch(&ids);
    assert_eq!(total_paid, 400_000); // 80% net of 500_000

    for emp in employees.iter().flatten() {
        assert_eq!(h.token.balance(emp), 80_000);
    }
    let post = h.client.get_treasury(&h.employer, &h.token_addr);
    assert_eq!(post.reserved, 0);
    assert_eq!(post.tax_withheld, 100_000);
}
