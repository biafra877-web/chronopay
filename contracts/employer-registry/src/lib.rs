#![no_std]

mod errors;
mod events;
mod types;

#[cfg(test)]
mod test;

pub use errors::EmployerError;
pub use types::{DataKey, Employer, KybStatus};

use soroban_sdk::{contract, contractimpl, Address, BytesN, Env, String};

const INSTANCE_LIFETIME_THRESHOLD: u32 = 17_280;
const INSTANCE_BUMP_AMOUNT: u32 = 518_400;
const PERSISTENT_LIFETIME_THRESHOLD: u32 = 518_400;
const PERSISTENT_BUMP_AMOUNT: u32 = 3_110_400;

#[contract]
pub struct EmployerRegistryContract;

#[contractimpl]
impl EmployerRegistryContract {
    pub fn initialize(env: Env, admin: Address, require_kyb: bool) -> Result<(), EmployerError> {
        if env.storage().instance().has(&DataKey::Admin) {
            return Err(EmployerError::AlreadyInitialized);
        }
        admin.require_auth();
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::Verifier, &admin);
        env.storage()
            .instance()
            .set(&DataKey::RequireKyb, &require_kyb);
        env.storage().instance().set(&DataKey::NextId, &1u64);
        extend_instance(&env);
        Ok(())
    }

    pub fn set_verifier(env: Env, verifier: Address) -> Result<(), EmployerError> {
        let admin = read_admin(&env)?;
        admin.require_auth();
        env.storage().instance().set(&DataKey::Verifier, &verifier);
        extend_instance(&env);
        Ok(())
    }

    pub fn set_require_kyb(env: Env, require_kyb: bool) -> Result<(), EmployerError> {
        let admin = read_admin(&env)?;
        admin.require_auth();
        env.storage()
            .instance()
            .set(&DataKey::RequireKyb, &require_kyb);
        extend_instance(&env);
        Ok(())
    }

    pub fn propose_admin(env: Env, new_admin: Address) -> Result<(), EmployerError> {
        let admin = read_admin(&env)?;
        admin.require_auth();
        env.storage()
            .instance()
            .set(&DataKey::PendingAdmin, &new_admin);
        extend_instance(&env);
        Ok(())
    }

    pub fn accept_admin(env: Env) -> Result<(), EmployerError> {
        let pending: Address = env
            .storage()
            .instance()
            .get(&DataKey::PendingAdmin)
            .ok_or(EmployerError::Unauthorized)?;
        pending.require_auth();
        env.storage().instance().set(&DataKey::Admin, &pending);
        env.storage().instance().remove(&DataKey::PendingAdmin);
        extend_instance(&env);
        Ok(())
    }

    pub fn upgrade(env: Env, new_wasm_hash: BytesN<32>) -> Result<(), EmployerError> {
        let admin = read_admin(&env)?;
        admin.require_auth();
        env.deployer()
            .update_current_contract(soroban_sdk::ContractExecutable::Wasm(new_wasm_hash.clone()));
        events::emit_contract_upgraded(&env, &new_wasm_hash);
        Ok(())
    }

    pub fn register_employer(
        env: Env,
        owner: Address,
        name: String,
        jurisdiction: String,
        metadata_uri: String,
    ) -> Result<u64, EmployerError> {
        ensure_initialized(&env)?;
        owner.require_auth();

        let owner_key = DataKey::OwnerToId(owner.clone());
        if env.storage().persistent().has(&owner_key) {
            return Err(EmployerError::AlreadyRegistered);
        }

        let id: u64 = env.storage().instance().get(&DataKey::NextId).unwrap_or(1);
        let now = env.ledger().timestamp();
        let require_kyb = is_kyb_required(&env);
        let (kyb_status, active) = if require_kyb {
            (KybStatus::Pending, false)
        } else {
            (KybStatus::Verified, true)
        };

        let employer = Employer {
            id,
            owner: owner.clone(),
            name: name.clone(),
            jurisdiction: jurisdiction.clone(),
            metadata_uri,
            kyb_status,
            kyb_hash: String::from_str(&env, ""),
            active,
            created_at: now,
            updated_at: now,
        };

        let key = DataKey::Employer(id);
        env.storage().persistent().set(&key, &employer);
        extend_persistent(&env, &key);

        env.storage().persistent().set(&owner_key, &id);
        extend_persistent(&env, &owner_key);

        env.storage().instance().set(&DataKey::NextId, &(id + 1));
        extend_instance(&env);

        events::emit_employer_registered(&env, id, &owner, &name, &jurisdiction);
        Ok(id)
    }

    pub fn verify_employer(
        env: Env,
        caller: Address,
        employer_id: u64,
        kyb_status: KybStatus,
        kyb_hash: String,
    ) -> Result<(), EmployerError> {
        let admin = read_admin(&env)?;
        let verifier: Address = env
            .storage()
            .instance()
            .get(&DataKey::Verifier)
            .unwrap_or_else(|| admin.clone());

        if caller != admin && caller != verifier {
            return Err(EmployerError::Unauthorized);
        }
        caller.require_auth();

        let key = DataKey::Employer(employer_id);
        let mut emp: Employer = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(EmployerError::EmployerNotFound)?;

        emp.kyb_status = kyb_status;
        emp.kyb_hash = kyb_hash.clone();
        emp.active = kyb_status == KybStatus::Verified;
        emp.updated_at = env.ledger().timestamp();

        env.storage().persistent().set(&key, &emp);
        extend_persistent(&env, &key);
        extend_instance(&env);

        events::emit_employer_kyb(&env, employer_id, kyb_status, &kyb_hash);
        events::emit_employer_status(&env, employer_id, emp.active);
        Ok(())
    }

    pub fn update_employer(
        env: Env,
        employer_id: u64,
        name: String,
        jurisdiction: String,
        metadata_uri: String,
    ) -> Result<(), EmployerError> {
        ensure_initialized(&env)?;
        let key = DataKey::Employer(employer_id);
        let mut emp: Employer = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(EmployerError::EmployerNotFound)?;

        emp.owner.require_auth();
        emp.name = name.clone();
        emp.jurisdiction = jurisdiction.clone();
        emp.metadata_uri = metadata_uri;
        emp.updated_at = env.ledger().timestamp();

        env.storage().persistent().set(&key, &emp);
        extend_persistent(&env, &key);
        extend_instance(&env);

        events::emit_employer_updated(&env, employer_id, &name, &jurisdiction);
        Ok(())
    }

    pub fn set_employer_status(
        env: Env,
        caller: Address,
        employer_id: u64,
        active: bool,
    ) -> Result<(), EmployerError> {
        let admin = read_admin(&env)?;

        let key = DataKey::Employer(employer_id);
        let mut emp: Employer = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(EmployerError::EmployerNotFound)?;

        if caller != emp.owner && caller != admin {
            return Err(EmployerError::Unauthorized);
        }
        caller.require_auth();

        if active && is_kyb_required(&env) && emp.kyb_status != KybStatus::Verified {
            return Err(EmployerError::KybNotVerified);
        }

        emp.active = active;
        emp.updated_at = env.ledger().timestamp();

        env.storage().persistent().set(&key, &emp);
        extend_persistent(&env, &key);
        extend_instance(&env);

        events::emit_employer_status(&env, employer_id, active);
        Ok(())
    }

    pub fn get_employer(env: Env, employer_id: u64) -> Result<Employer, EmployerError> {
        let key = DataKey::Employer(employer_id);
        env.storage()
            .persistent()
            .get(&key)
            .ok_or(EmployerError::EmployerNotFound)
    }

    pub fn get_employer_by_owner(env: Env, owner: Address) -> Result<Employer, EmployerError> {
        let owner_key = DataKey::OwnerToId(owner);
        let employer_id: u64 = env
            .storage()
            .persistent()
            .get(&owner_key)
            .ok_or(EmployerError::EmployerNotFound)?;
        Self::get_employer(env, employer_id)
    }

    pub fn is_active(env: Env, employer_id: u64) -> bool {
        let key = DataKey::Employer(employer_id);
        let require_kyb = is_kyb_required(&env);
        env.storage()
            .persistent()
            .get::<_, Employer>(&key)
            .map(|e| e.active && (!require_kyb || e.kyb_status == KybStatus::Verified))
            .unwrap_or(false)
    }

    pub fn is_owner_active(env: Env, owner: Address) -> bool {
        let owner_key = DataKey::OwnerToId(owner);
        let Some(employer_id) = env.storage().persistent().get::<_, u64>(&owner_key) else {
            return false;
        };
        Self::is_active(env, employer_id)
    }

    pub fn employer_count(env: Env) -> u64 {
        let next_id: u64 = env.storage().instance().get(&DataKey::NextId).unwrap_or(1);
        next_id.saturating_sub(1)
    }
}

fn read_admin(env: &Env) -> Result<Address, EmployerError> {
    env.storage()
        .instance()
        .get(&DataKey::Admin)
        .ok_or(EmployerError::NotInitialized)
}

fn ensure_initialized(env: &Env) -> Result<(), EmployerError> {
    if !env.storage().instance().has(&DataKey::Admin) {
        return Err(EmployerError::NotInitialized);
    }
    Ok(())
}

fn is_kyb_required(env: &Env) -> bool {
    env.storage()
        .instance()
        .get(&DataKey::RequireKyb)
        .unwrap_or(true)
}

fn extend_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_LIFETIME_THRESHOLD, INSTANCE_BUMP_AMOUNT);
}

fn extend_persistent(env: &Env, key: &DataKey) {
    env.storage().persistent().extend_ttl(
        key,
        PERSISTENT_LIFETIME_THRESHOLD,
        PERSISTENT_BUMP_AMOUNT,
    );
}
