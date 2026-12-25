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
