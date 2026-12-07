use soroban_sdk::{contractevent, Address, Env};

#[contractevent(topics = ["pay", "fund"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TreasuryFunded {
    #[topic]
    pub employer: Address,
    pub amount: i128,
    pub new_deposited: i128,
}

#[contractevent(topics = ["pay", "surplus"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SurplusWithdrawn {
    #[topic]
    pub employer: Address,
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
    pub final_net_paid: i128,
    pub tax_withheld: i128,
}

#[contractevent(topics = ["pay", "cancel"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StreamCancelled {
    #[topic]
    pub stream_id: u64,
    pub employee: Address,
    pub final_net_paid: i128,
    pub tax_withheld: i128,
    pub released_surplus: i128,
}

#[contractevent(topics = ["pay", "tax"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TaxRemitted {
    #[topic]
    pub employer: Address,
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

pub fn emit_treasury_funded(env: &Env, employer: &Address, amount: i128, new_deposited: i128) {
    TreasuryFunded {
        employer: employer.clone(),
        amount,
        new_deposited,
    }
    .publish(env);
}

pub fn emit_surplus_withdrawn(
    env: &Env,
    employer: &Address,
    amount: i128,
    remaining_deposited: i128,
) {
    SurplusWithdrawn {
        employer: employer.clone(),
        amount,
        remaining_deposited,
    }
    .publish(env);
}

pub fn emit_stream_created(
    env: &Env,
    stream_id: u64,
    employer: &Address,
    employee: &Address,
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
    requested_net: i128,
    payout: i128,
    fee: i128,
    total_net_withdrawn: i128,
) {
    WageWithdrawn {
        stream_id,
        employee: employee.clone(),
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
    final_net_paid: i128,
    tax_withheld: i128,
) {
    StreamReconciled {
        stream_id,
        employee: employee.clone(),
        final_net_paid,
        tax_withheld,
    }
    .publish(env);
}

pub fn emit_stream_cancelled(
    env: &Env,
    stream_id: u64,
    employee: &Address,
    final_net_paid: i128,
    tax_withheld: i128,
    released_surplus: i128,
) {
    StreamCancelled {
        stream_id,
        employee: employee.clone(),
        final_net_paid,
        tax_withheld,
        released_surplus,
    }
    .publish(env);
}

pub fn emit_tax_remitted(
    env: &Env,
    employer: &Address,
    recipient: &Address,
    amount: i128,
    remaining_tax_withheld: i128,
) {
    TaxRemitted {
        employer: employer.clone(),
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
