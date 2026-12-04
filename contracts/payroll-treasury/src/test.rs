#![cfg(test)]

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token, Address, Env,
};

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
    employer: Address,
    employee: Address,
    fee_collector: Address,
}

fn setup() -> Harness<'static> {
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
    // 0% protocol fee in test for exact integer verification
    client.initialize(&admin, &token_addr, &fee_collector, &0, &None);

    Harness {
        env,
        client,
        token,
        employer,
        employee,
        fee_collector,
    }
}

#[test]
fn test_continuous_accrual_ewa_cap_solvency_and_reconciliation() {
    let h = setup();
    // Employer funds 10_000_000
    h.client.fund_treasury(&h.employer, &10_000_000);

    // Stream: 1_000/sec for 1_000s = 1_000_000 total_allocation
    // 20% tax withholding (2000 bps), 80% EWA draw cap (8000 bps)
    let start = 1_700_000_000u64;
    let end = start + 1_000;
    let sid = h.client.create_stream(
        &h.employer,
        &h.employee,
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
        .try_withdraw_surplus(&h.employer, &9_500_000)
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

    let treasury = h.client.get_treasury(&h.employer);
    assert_eq!(treasury.reserved, 0);
    assert_eq!(treasury.tax_withheld, 200_000);
    assert_eq!(treasury.deposited, 9_200_000);

    // Solvency guard: cannot withdraw tax_withheld (200_000) as surplus
    assert!(h
        .client
        .try_withdraw_surplus(&h.employer, &9_000_001)
        .is_err());

    // Surplus withdrawal of free balance (9_000_000) now succeeds
    h.client.withdraw_surplus(&h.employer, &9_000_000);
    assert_eq!(h.client.get_treasury(&h.employer).deposited, 200_000);
    assert_eq!(h.token.balance(&h.fee_collector), 0);

    // Remit withheld taxes to tax authority
    let tax_authority = Address::generate(&h.env);
    h.client.remit_tax(&h.employer, &tax_authority, &200_000);
    assert_eq!(h.token.balance(&tax_authority), 200_000);
    let final_treasury = h.client.get_treasury(&h.employer);
    assert_eq!(final_treasury.deposited, 0);
    assert_eq!(final_treasury.tax_withheld, 0);
}

#[test]
fn test_mid_period_cancel_stream_settles_pro_rata_and_frees_surplus() {
    let h = setup();
    h.client.fund_treasury(&h.employer, &2_000_000);

    let start = 1_700_000_000u64;
    let end = start + 1_000;
    let sid = h.client.create_stream(
        &h.employer,
        &h.employee,
        &1_000,
        &start,
        &end,
        &1_000, // 10% tax
        &8_000, // 80% EWA cap
    );

    // Cancel at 250s -> gross = 250_000, tax = 25_000, net = 225_000
    h.env.ledger().with_mut(|l| l.timestamp = start + 250);
    let paid = h.client.cancel_stream(&sid);
    assert_eq!(paid, 225_000);
    assert_eq!(h.token.balance(&h.employee), 225_000);

    let stream = h.client.get_stream(&sid);
    assert_eq!(stream.status, StreamStatus::Cancelled);
    assert_eq!(stream.tax_accounted, 25_000);

    let treasury = h.client.get_treasury(&h.employer);
    assert_eq!(treasury.reserved, 0);
    assert_eq!(treasury.tax_withheld, 25_000);
}

#[soroban_sdk::contract]
pub struct MockRegistry;

#[soroban_sdk::contractimpl]
impl MockRegistry {
    pub fn is_owner_active(env: Env, owner: Address) -> bool {
        env.storage().instance().get(&owner).unwrap_or(false)
    }
    pub fn set_active(env: Env, owner: Address, active: bool) {
        env.storage().instance().set(&owner, &active);
    }
}

#[test]
fn test_linked_employer_registry_pause_and_update_config() {
    use soroban_sdk::String as SorobanString;

    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| l.timestamp = 1_700_000_000);

    let admin = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let employer = Address::generate(&env);
    let employee = Address::generate(&env);
    let fee_collector = Address::generate(&env);
    let new_fee_collector = Address::generate(&env);

    let (token, asset_admin, token_addr) = create_token(&env, &token_admin);
    asset_admin.mint(&employer, &10_000_000);

    let reg_id = env.register(MockRegistry, ());
    let reg_client = MockRegistryClient::new(&env, &reg_id);

    let cid = env.register(PayrollTreasuryContract, ());
    let client = PayrollTreasuryContractClient::new(&env, &cid);
    client.initialize(
        &admin,
        &token_addr,
        &fee_collector,
        &50,
        &Some(reg_id.clone()),
    );

    // Unregistered / inactive employer cannot fund
    assert!(client.try_fund_treasury(&employer, &1_000_000).is_err());

    // Activate employer in registry
    reg_client.set_active(&employer, &true);
    client.fund_treasury(&employer, &1_000_000);

    let start = 1_700_000_000u64;
    let end = start + 1_000;
    let sid = client.create_stream(&employer, &employee, &100, &start, &end, &1_000, &8_000);

    // Deactivate employer -> cannot create new streams
    reg_client.set_active(&employer, &false);
    assert!(client
        .try_create_stream(&employer, &employee, &100, &start, &end, &1_000, &8_000)
        .is_err());

    // Pause blocks withdraw_earned & fund_treasury, but cancel_stream still works
    client.set_paused(&true);
    env.ledger().with_mut(|l| l.timestamp = start + 500);
    assert!(client.try_withdraw_earned(&sid, &0).is_err());
    client.cancel_stream(&sid);
    assert_eq!(token.balance(&employee), 45_000);

    // Unpause & update_config
    client.set_paused(&false);
    let updated = client.update_config(&new_fee_collector, &100, &None);
    assert_eq!(updated.fee_bps, 100);
    assert_eq!(updated.fee_collector, new_fee_collector);
    let _ = SorobanString::from_str(&env, "ok");
}
