use soroban_sdk::{contracttype, Address};

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum StreamStatus {
    Active = 0,
    Reconciled = 1,
    Cancelled = 2,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub admin: Address,
    pub default_token: Address,
    pub fee_collector: Address,
    pub fee_bps: u32,
    pub employer_registry: Option<Address>,
    pub paused: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EmployerTreasury {
    pub deposited: i128,
    pub reserved: i128,
    pub tax_withheld: i128,
    pub yield_principal: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct YieldSummary {
    pub vault: Option<Address>,
    pub principal: i128,
    pub estimated_yield: i128,
    pub total_vault_principal: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Stream {
    pub id: u64,
    pub employer: Address,
    pub employee: Address,
    pub token: Address,
    pub rate_per_second: i128,
    pub start_time: u64,
    pub end_time: u64,
    pub withholding_bps: u32,
    pub ewa_cap_bps: u32,
    pub total_allocation: i128,
    pub net_withdrawn: i128,
    pub tax_accounted: i128,
    pub status: StreamStatus,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StreamSpec {
    pub employee: Address,
    pub rate_per_second: i128,
    pub start_time: u64,
    pub end_time: u64,
    pub withholding_bps: u32,
    pub ewa_cap_bps: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AccrualSnapshot {
    pub elapsed_secs: u64,
    pub gross_accrued: i128,
    pub tax_accrued: i128,
    pub net_accrued: i128,
    pub unlocked_net: i128,
    pub withdrawable_net: i128,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Config,
    PendingAdmin,
    NextStreamId,
    AllowedToken(Address),
    Treasury(Address, Address),
    Stream(u64),
    YieldVault(Address),
    TotalYieldPrincipal(Address),
}
