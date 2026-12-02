use soroban_sdk::{contracttype, Address, String};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Employer {
    pub id: u64,
    pub owner: Address,
    pub name: String,
    pub jurisdiction: String,
    pub metadata_uri: String,
    pub active: bool,
    pub created_at: u64,
    pub updated_at: u64,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Admin,
    NextId,
    Employer(u64),
    OwnerToId(Address),
}
