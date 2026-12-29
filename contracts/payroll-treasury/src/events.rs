use soroban_sdk::{contractevent, Address, BytesN, Env};

#[contractevent(topics = ["pay", "fund"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TreasuryFunded {
    #[topic]
    pub employer: Address,
    pub token: Address,
    pub amount: i128,
    pub new_deposited: i128,
}

#[contractevent(topics = ["pay", "surplus"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SurplusWithdrawn {
    #[topic]
    pub employer: Address,
    pub token: Address,
    pub amount: i128,
    pub remaining_deposited: i128,
}

#[contractevent(topics = ["pay", "stream"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StreamCreated {
    #[topic]
    pub stream_id: u64,
    pub employer: Address,
    pub employee: Address,
    pub token: Address,
    pub rate_per_second: i128,
    pub start_time: u64,
    pub end_time: u64,
    pub withholding_bps: u32,
    pub ewa_cap_bps: u32,
    pub total_allocation: i128,
}

#[contractevent(topics = ["pay", "draw"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WageWithdrawn {
    #[topic]
    pub stream_id: u64,
    pub employee: Address,
    pub token: Address,
    pub requested_net: i128,
    pub payout: i128,
    pub fee: i128,
    pub total_net_withdrawn: i128,
}

#[contractevent(topics = ["pay", "reconcile"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StreamReconciled {
    #[topic]
    pub stream_id: u64,
    pub employee: Address,
    pub token: Address,
    pub final_net_paid: i128,
    pub tax_withheld: i128,
}

#[contractevent(topics = ["pay", "cancel"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StreamCancelled {
    #[topic]
    pub stream_id: u64,
    pub employee: Address,
    pub token: Address,
    pub final_net_paid: i128,
    pub tax_withheld: i128,
    pub released_surplus: i128,
}

#[contractevent(topics = ["pay", "tax"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TaxRemitted {
    #[topic]
    pub employer: Address,
    pub token: Address,
    pub recipient: Address,
    pub amount: i128,
    pub remaining_tax_withheld: i128,
}

#[contractevent(topics = ["pay", "config"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ConfigUpdated {
    pub fee_collector: Address,
    pub fee_bps: u32,
}

#[contractevent(topics = ["pay", "pause"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PauseChanged {
    pub paused: bool,
}

#[contractevent(topics = ["pay", "token"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TokenAllowlistUpdated {
    #[topic]
    pub token: Address,
    pub allowed: bool,
}

#[contractevent(topics = ["pay", "upgrade"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ContractUpgraded {
    pub wasm_hash: BytesN<32>,
}

#[contractevent(topics = ["pay", "yvault"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct YieldVaultUpdated {
    #[topic]
    pub token: Address,
    pub vault: Option<Address>,
}

#[contractevent(topics = ["pay", "ydep"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct YieldDeposited {
    #[topic]
    pub employer: Address,
    pub token: Address,
    pub amount: i128,
    pub yield_principal: i128,
}

#[contractevent(topics = ["pay", "yrec"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct YieldRecalled {
    #[topic]
    pub employer: Address,
    pub token: Address,
    pub amount: i128,
    pub yield_principal: i128,
}

#[contractevent(topics = ["pay", "yharv"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct YieldHarvested {
    #[topic]
    pub employer: Address,
    pub token: Address,
    pub recipient: Address,
    pub amount: i128,
}

pub fn emit_treasury_funded(
    env: &Env,
    employer: &Address,
    token: &Address,
    amount: i128,
    new_deposited: i128,
) {
    TreasuryFunded {
        employer: employer.clone(),
        token: token.clone(),
        amount,
        new_deposited,
    }
    .publish(env);
}

pub fn emit_surplus_withdrawn(
    env: &Env,
    employer: &Address,
    token: &Address,
    amount: i128,
    remaining_deposited: i128,
) {
    SurplusWithdrawn {
        employer: employer.clone(),
        token: token.clone(),
        amount,
        remaining_deposited,
    }
    .publish(env);
}

#[allow(clippy::too_many_arguments)]
pub fn emit_stream_created(
    env: &Env,
    stream_id: u64,
    employer: &Address,
    employee: &Address,
    token: &Address,
    rate_per_second: i128,
    start_time: u64,
    end_time: u64,
    withholding_bps: u32,
    ewa_cap_bps: u32,
    total_allocation: i128,
) {
    StreamCreated {
        stream_id,
        employer: employer.clone(),
        employee: employee.clone(),
        token: token.clone(),
        rate_per_second,
        start_time,
        end_time,
        withholding_bps,
        ewa_cap_bps,
        total_allocation,
    }
    .publish(env);
}

pub fn emit_wage_withdrawn(
    env: &Env,
    stream_id: u64,
    employee: &Address,
    token: &Address,
    requested_net: i128,
    payout: i128,
    fee: i128,
    total_net_withdrawn: i128,
) {
    WageWithdrawn {
        stream_id,
        employee: employee.clone(),
        token: token.clone(),
        requested_net,
        payout,
        fee,
        total_net_withdrawn,
    }
    .publish(env);
}

pub fn emit_stream_reconciled(
    env: &Env,
    stream_id: u64,
    employee: &Address,
    token: &Address,
    final_net_paid: i128,
    tax_withheld: i128,
) {
    StreamReconciled {
        stream_id,
        employee: employee.clone(),
        token: token.clone(),
        final_net_paid,
        tax_withheld,
    }
    .publish(env);
}

pub fn emit_stream_cancelled(
    env: &Env,
    stream_id: u64,
    employee: &Address,
    token: &Address,
    final_net_paid: i128,
    tax_withheld: i128,
    released_surplus: i128,
) {
    StreamCancelled {
        stream_id,
        employee: employee.clone(),
        token: token.clone(),
        final_net_paid,
        tax_withheld,
        released_surplus,
    }
    .publish(env);
}

pub fn emit_tax_remitted(
    env: &Env,
    employer: &Address,
    token: &Address,
    recipient: &Address,
    amount: i128,
    remaining_tax_withheld: i128,
) {
    TaxRemitted {
        employer: employer.clone(),
        token: token.clone(),
        recipient: recipient.clone(),
        amount,
        remaining_tax_withheld,
    }
    .publish(env);
}

pub fn emit_config_updated(env: &Env, fee_collector: &Address, fee_bps: u32) {
    ConfigUpdated {
        fee_collector: fee_collector.clone(),
        fee_bps,
    }
    .publish(env);
}

pub fn emit_pause_changed(env: &Env, paused: bool) {
    PauseChanged { paused }.publish(env);
}

pub fn emit_token_allowlist_updated(env: &Env, token: &Address, allowed: bool) {
    TokenAllowlistUpdated {
        token: token.clone(),
        allowed,
    }
    .publish(env);
}

pub fn emit_contract_upgraded(env: &Env, wasm_hash: &BytesN<32>) {
    ContractUpgraded {
        wasm_hash: wasm_hash.clone(),
    }
    .publish(env);
}

pub fn emit_yield_vault_updated(env: &Env, token: &Address, vault: &Option<Address>) {
    YieldVaultUpdated {
        token: token.clone(),
        vault: vault.clone(),
    }
    .publish(env);
}

pub fn emit_yield_deposited(
    env: &Env,
    employer: &Address,
    token: &Address,
    amount: i128,
    yield_principal: i128,
) {
    YieldDeposited {
        employer: employer.clone(),
        token: token.clone(),
        amount,
        yield_principal,
    }
    .publish(env);
}

pub fn emit_yield_recalled(
    env: &Env,
    employer: &Address,
    token: &Address,
    amount: i128,
    yield_principal: i128,
) {
    YieldRecalled {
        employer: employer.clone(),
        token: token.clone(),
        amount,
        yield_principal,
    }
    .publish(env);
}

pub fn emit_yield_harvested(
    env: &Env,
    employer: &Address,
    token: &Address,
    recipient: &Address,
    amount: i128,
) {
    YieldHarvested {
        employer: employer.clone(),
        token: token.clone(),
        recipient: recipient.clone(),
        amount,
    }
    .publish(env);
}
