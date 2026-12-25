use soroban_sdk::{contracttype, Address, String};

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum KybStatus {
    Pending = 0,
    Verified = 1,
    Rejected = 2,
    Suspended = 3,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Employer {
    pub id: u64,
    pub owner: Address,
    pub name: String,
    pub jurisdiction: String,
    pub metadata_uri: String,
    pub kyb_status: KybStatus,
    pub kyb_hash: String,
    pub active: bool,
    pub created_at: u64,
    pub updated_at: u64,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Admin,
    PendingAdmin,
    Verifier,
    RequireKyb,
    NextId,
    Employer(u64),
    OwnerToId(Address),
}
