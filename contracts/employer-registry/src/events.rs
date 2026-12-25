use soroban_sdk::{contractevent, Address, BytesN, Env, String};

use crate::types::KybStatus;

#[contractevent(topics = ["emp", "new"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EmployerRegistered {
    #[topic]
    pub employer_id: u64,
    pub owner: Address,
    pub name: String,
    pub jurisdiction: String,
}

#[contractevent(topics = ["emp", "upd"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EmployerUpdated {
    #[topic]
    pub employer_id: u64,
    pub name: String,
    pub jurisdiction: String,
}

#[contractevent(topics = ["emp", "status"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EmployerStatusChanged {
    #[topic]
    pub employer_id: u64,
    pub active: bool,
}

#[contractevent(topics = ["emp", "kyb"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EmployerKybUpdated {
    #[topic]
    pub employer_id: u64,
    pub kyb_status: KybStatus,
    pub kyb_hash: String,
}

#[contractevent(topics = ["emp", "upgrade"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ContractUpgraded {
    pub wasm_hash: BytesN<32>,
}

pub fn emit_employer_registered(
    env: &Env,
    employer_id: u64,
    owner: &Address,
    name: &String,
    jurisdiction: &String,
) {
    EmployerRegistered {
        employer_id,
        owner: owner.clone(),
        name: name.clone(),
        jurisdiction: jurisdiction.clone(),
    }
    .publish(env);
}

pub fn emit_employer_updated(env: &Env, employer_id: u64, name: &String, jurisdiction: &String) {
    EmployerUpdated {
        employer_id,
        name: name.clone(),
        jurisdiction: jurisdiction.clone(),
    }
    .publish(env);
}

pub fn emit_employer_status(env: &Env, employer_id: u64, active: bool) {
    EmployerStatusChanged {
        employer_id,
        active,
    }
    .publish(env);
}

pub fn emit_employer_kyb(env: &Env, employer_id: u64, kyb_status: KybStatus, kyb_hash: &String) {
    EmployerKybUpdated {
        employer_id,
        kyb_status,
        kyb_hash: kyb_hash.clone(),
    }
    .publish(env);
}

pub fn emit_contract_upgraded(env: &Env, wasm_hash: &BytesN<32>) {
    ContractUpgraded {
        wasm_hash: wasm_hash.clone(),
    }
    .publish(env);
}
