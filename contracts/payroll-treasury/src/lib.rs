#![no_std]

mod errors;
mod events;
mod math;
mod types;

#[cfg(test)]
mod test;

pub use errors::PayrollError;
pub use math::compute_accrual;
pub use types::{AccrualSnapshot, Config, DataKey, EmployerTreasury, Stream, StreamStatus};

use soroban_sdk::{contract, contractimpl, token, Address, BytesN, Env, IntoVal, Symbol};

const MAX_PROTOCOL_FEE_BPS: u32 = 500; // 5.00%
const MAX_BPS: u32 = 10_000;
const INSTANCE_LIFETIME_THRESHOLD: u32 = 17_280;
const INSTANCE_BUMP_AMOUNT: u32 = 518_400;
const PERSISTENT_LIFETIME_THRESHOLD: u32 = 518_400;
const PERSISTENT_BUMP_AMOUNT: u32 = 3_110_400;

#[contract]
pub struct PayrollTreasuryContract;

#[contractimpl]
impl PayrollTreasuryContract {
    pub fn initialize(
        env: Env,
        admin: Address,
        default_token: Address,
        fee_collector: Address,
        fee_bps: u32,
        employer_registry: Option<Address>,
    ) -> Result<(), PayrollError> {
        if env.storage().instance().has(&DataKey::Config) {
            return Err(PayrollError::AlreadyInitialized);
        }
        if fee_bps > MAX_PROTOCOL_FEE_BPS {
            return Err(PayrollError::InvalidFeeBps);
        }
        admin.require_auth();

        let config = Config {
            admin,
            default_token: default_token.clone(),
            fee_collector,
            fee_bps,
            employer_registry,
            paused: false,
        };
        env.storage().instance().set(&DataKey::Config, &config);
        env.storage().instance().set(&DataKey::NextStreamId, &1u64);

        let token_key = DataKey::AllowedToken(default_token.clone());
        env.storage().persistent().set(&token_key, &true);
        extend_persistent(&env, &token_key);
        extend_instance(&env);

        events::emit_token_allowlist_updated(&env, &default_token, true);
        Ok(())
    }

    pub fn update_config(
        env: Env,
        fee_collector: Address,
        fee_bps: u32,
        employer_registry: Option<Address>,
    ) -> Result<Config, PayrollError> {
        let mut config = read_config(&env)?;
        config.admin.require_auth();
        if fee_bps > MAX_PROTOCOL_FEE_BPS {
            return Err(PayrollError::InvalidFeeBps);
        }

        config.fee_collector = fee_collector.clone();
        config.fee_bps = fee_bps;
        config.employer_registry = employer_registry;
        env.storage().instance().set(&DataKey::Config, &config);
        extend_instance(&env);

        events::emit_config_updated(&env, &fee_collector, fee_bps);
        Ok(config)
    }

    pub fn propose_admin(env: Env, new_admin: Address) -> Result<(), PayrollError> {
        let config = read_config(&env)?;
        config.admin.require_auth();
        env.storage()
            .instance()
            .set(&DataKey::PendingAdmin, &new_admin);
        extend_instance(&env);
        Ok(())
    }

    pub fn accept_admin(env: Env) -> Result<(), PayrollError> {
        let mut config = read_config(&env)?;
        let pending: Address = env
            .storage()
            .instance()
            .get(&DataKey::PendingAdmin)
            .ok_or(PayrollError::Unauthorized)?;
        pending.require_auth();
        config.admin = pending;
        env.storage().instance().set(&DataKey::Config, &config);
        env.storage().instance().remove(&DataKey::PendingAdmin);
        extend_instance(&env);
        Ok(())
    }

    pub fn set_token_allowed(env: Env, token: Address, allowed: bool) -> Result<(), PayrollError> {
        let config = read_config(&env)?;
        config.admin.require_auth();

        let key = DataKey::AllowedToken(token.clone());
        env.storage().persistent().set(&key, &allowed);
        extend_persistent(&env, &key);
        extend_instance(&env);

        events::emit_token_allowlist_updated(&env, &token, allowed);
        Ok(())
    }

    pub fn is_token_allowed(env: Env, token: Address) -> bool {
        env.storage()
            .persistent()
            .get(&DataKey::AllowedToken(token))
            .unwrap_or(false)
    }

    pub fn set_paused(env: Env, paused: bool) -> Result<(), PayrollError> {
        let mut config = read_config(&env)?;
        config.admin.require_auth();

        config.paused = paused;
        env.storage().instance().set(&DataKey::Config, &config);
        extend_instance(&env);

        events::emit_pause_changed(&env, paused);
        Ok(())
    }

    pub fn upgrade(env: Env, new_wasm_hash: BytesN<32>) -> Result<(), PayrollError> {
        let config = read_config(&env)?;
        config.admin.require_auth();
        env.deployer()
            .update_current_contract(soroban_sdk::ContractExecutable::Wasm(new_wasm_hash.clone()));
        events::emit_contract_upgraded(&env, &new_wasm_hash);
        Ok(())
    }

    pub fn fund_treasury(
        env: Env,
        employer: Address,
        token: Address,
        amount: i128,
    ) -> Result<EmployerTreasury, PayrollError> {
        let config = read_config(&env)?;
        ensure_not_paused(&config)?;
        ensure_token_allowed(&env, &token)?;
        ensure_employer_active(&env, &config, &employer)?;
        if amount <= 0 {
            return Err(PayrollError::InvalidAmount);
        }
        employer.require_auth();

        let token_client = token::Client::new(&env, &token);
        token_client.transfer(&employer, &env.current_contract_address(), &amount);

        let key = DataKey::Treasury(employer.clone(), token.clone());
        let mut treasury = read_treasury(&env, &key);
        treasury.deposited = treasury
            .deposited
            .checked_add(amount)
            .ok_or(PayrollError::ArithmeticOverflow)?;

        env.storage().persistent().set(&key, &treasury);
        extend_persistent(&env, &key);
        extend_instance(&env);

        events::emit_treasury_funded(&env, &employer, &token, amount, treasury.deposited);
        Ok(treasury)
    }

    pub fn withdraw_surplus(
        env: Env,
        employer: Address,
        token: Address,
        amount: i128,
    ) -> Result<EmployerTreasury, PayrollError> {
        read_config(&env)?;
        if amount <= 0 {
            return Err(PayrollError::InvalidAmount);
        }
        employer.require_auth();

        let key = DataKey::Treasury(employer.clone(), token.clone());
        let mut treasury = read_treasury(&env, &key);
        let free = free_surplus(&treasury)?;
        if amount > free {
            return Err(PayrollError::InsufficientSurplus);
        }

        let token_client = token::Client::new(&env, &token);
        token_client.transfer(&env.current_contract_address(), &employer, &amount);

        treasury.deposited = treasury
            .deposited
            .checked_sub(amount)
            .ok_or(PayrollError::ArithmeticOverflow)?;
        env.storage().persistent().set(&key, &treasury);
        extend_persistent(&env, &key);
        extend_instance(&env);

        events::emit_surplus_withdrawn(&env, &employer, &token, amount, treasury.deposited);
        Ok(treasury)
    }

    pub fn remit_tax(
        env: Env,
        employer: Address,
        token: Address,
        recipient: Address,
        amount: i128,
    ) -> Result<EmployerTreasury, PayrollError> {
        read_config(&env)?;
        if amount <= 0 {
            return Err(PayrollError::InvalidAmount);
        }
        employer.require_auth();

        let key = DataKey::Treasury(employer.clone(), token.clone());
        let mut treasury = read_treasury(&env, &key);
        if amount > treasury.tax_withheld {
            return Err(PayrollError::InsufficientTaxWithheld);
        }

        let token_client = token::Client::new(&env, &token);
        token_client.transfer(&env.current_contract_address(), &recipient, &amount);

        treasury.deposited = treasury
            .deposited
            .checked_sub(amount)
            .ok_or(PayrollError::ArithmeticOverflow)?;
        treasury.tax_withheld = treasury
            .tax_withheld
            .checked_sub(amount)
            .ok_or(PayrollError::ArithmeticOverflow)?;
        env.storage().persistent().set(&key, &treasury);
        extend_persistent(&env, &key);
        extend_instance(&env);

        events::emit_tax_remitted(
            &env,
            &employer,
            &token,
            &recipient,
            amount,
            treasury.tax_withheld,
        );
        Ok(treasury)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn create_stream(
        env: Env,
        employer: Address,
        employee: Address,
        token: Address,
        rate_per_second: i128,
        start_time: u64,
        end_time: u64,
        withholding_bps: u32,
        ewa_cap_bps: u32,
    ) -> Result<u64, PayrollError> {
        let config = read_config(&env)?;
        ensure_not_paused(&config)?;
        ensure_token_allowed(&env, &token)?;
        ensure_employer_active(&env, &config, &employer)?;
        employer.require_auth();

        if rate_per_second <= 0 || end_time <= start_time {
            return Err(PayrollError::InvalidSchedule);
        }
        if withholding_bps >= MAX_BPS || ewa_cap_bps == 0 || ewa_cap_bps > MAX_BPS {
            return Err(PayrollError::InvalidBps);
        }

        let duration = (end_time - start_time) as i128;
        let total_allocation = rate_per_second
            .checked_mul(duration)
            .ok_or(PayrollError::ArithmeticOverflow)?;

        let t_key = DataKey::Treasury(employer.clone(), token.clone());
        let mut treasury = read_treasury(&env, &t_key);
        let free = free_surplus(&treasury)?;
        if total_allocation > free {
            return Err(PayrollError::InsufficientSurplus);
        }

        treasury.reserved = treasury
            .reserved
            .checked_add(total_allocation)
            .ok_or(PayrollError::ArithmeticOverflow)?;
        env.storage().persistent().set(&t_key, &treasury);
        extend_persistent(&env, &t_key);

        let stream_id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextStreamId)
            .unwrap_or(1);

        let stream = Stream {
            id: stream_id,
            employer: employer.clone(),
            employee: employee.clone(),
            token: token.clone(),
            rate_per_second,
            start_time,
            end_time,
            withholding_bps,
            ewa_cap_bps,
            total_allocation,
            net_withdrawn: 0,
            tax_accounted: 0,
            status: StreamStatus::Active,
        };

        let s_key = DataKey::Stream(stream_id);
        env.storage().persistent().set(&s_key, &stream);
        extend_persistent(&env, &s_key);

        let next_id = stream_id
            .checked_add(1)
            .ok_or(PayrollError::ArithmeticOverflow)?;
        env.storage()
            .instance()
            .set(&DataKey::NextStreamId, &next_id);
        extend_instance(&env);

        events::emit_stream_created(
            &env,
            stream_id,
            &employer,
            &employee,
            &token,
            rate_per_second,
            start_time,
            end_time,
            withholding_bps,
            ewa_cap_bps,
            total_allocation,
        );
        Ok(stream_id)
    }

    pub fn get_accrual(env: Env, stream_id: u64) -> Result<AccrualSnapshot, PayrollError> {
        let stream = Self::get_stream(env.clone(), stream_id)?;
        Ok(compute_accrual(&stream, env.ledger().timestamp()))
    }

    pub fn withdraw_earned(
        env: Env,
        stream_id: u64,
        requested_net: i128,
    ) -> Result<i128, PayrollError> {
        let config = read_config(&env)?;
        ensure_not_paused(&config)?;
        let s_key = DataKey::Stream(stream_id);
        let mut stream: Stream = env
            .storage()
            .persistent()
            .get(&s_key)
            .ok_or(PayrollError::StreamNotFound)?;

        if stream.status != StreamStatus::Active {
            return Err(PayrollError::StreamNotActive);
        }
        stream.employee.require_auth();

        let snap = compute_accrual(&stream, env.ledger().timestamp());
        if snap.withdrawable_net <= 0 {
            return Err(PayrollError::NothingToWithdraw);
        }

        let draw = if requested_net <= 0 {
            snap.withdrawable_net
        } else {
            requested_net
        };

        if draw > snap.withdrawable_net {
            return Err(PayrollError::ExceedsWithdrawable);
        }

        let fee = draw
            .checked_mul(config.fee_bps as i128)
            .ok_or(PayrollError::ArithmeticOverflow)?
            / (MAX_BPS as i128);
        let payout = draw
            .checked_sub(fee)
            .ok_or(PayrollError::ArithmeticOverflow)?;

        let token_client = token::Client::new(&env, &stream.token);
        let contract_addr = env.current_contract_address();
        if payout > 0 {
            token_client.transfer(&contract_addr, &stream.employee, &payout);
        }
        if fee > 0 {
            token_client.transfer(&contract_addr, &config.fee_collector, &fee);
        }

        stream.net_withdrawn = stream
            .net_withdrawn
            .checked_add(draw)
            .ok_or(PayrollError::ArithmeticOverflow)?;
        env.storage().persistent().set(&s_key, &stream);
        extend_persistent(&env, &s_key);

        let t_key = DataKey::Treasury(stream.employer.clone(), stream.token.clone());
        let mut treasury = read_treasury(&env, &t_key);
        treasury.deposited = treasury
            .deposited
            .checked_sub(draw)
            .ok_or(PayrollError::ArithmeticOverflow)?;
        treasury.reserved = treasury
            .reserved
            .checked_sub(draw)
            .ok_or(PayrollError::ArithmeticOverflow)?;
        env.storage().persistent().set(&t_key, &treasury);
        extend_persistent(&env, &t_key);
        extend_instance(&env);

        events::emit_wage_withdrawn(
            &env,
            stream_id,
            &stream.employee,
            &stream.token,
            draw,
            payout,
            fee,
            stream.net_withdrawn,
        );
        Ok(payout)
    }

    pub fn reconcile_stream(env: Env, stream_id: u64) -> Result<i128, PayrollError> {
        read_config(&env)?;
        let s_key = DataKey::Stream(stream_id);
        let mut stream: Stream = env
            .storage()
            .persistent()
            .get(&s_key)
            .ok_or(PayrollError::StreamNotFound)?;

        if stream.status != StreamStatus::Active {
            return Err(PayrollError::StreamNotActive);
        }
        let now = env.ledger().timestamp();
        if now < stream.end_time {
            return Err(PayrollError::PeriodNotEnded);
        }

        let snap = compute_accrual(&stream, now);
        let remaining_net = if snap.net_accrued > stream.net_withdrawn {
            snap.net_accrued - stream.net_withdrawn
        } else {
            0
        };

        if remaining_net > 0 {
            let token_client = token::Client::new(&env, &stream.token);
            token_client.transfer(
                &env.current_contract_address(),
                &stream.employee,
                &remaining_net,
            );
        }

        let remaining_reserved = stream
            .total_allocation
            .checked_sub(stream.net_withdrawn)
            .ok_or(PayrollError::ArithmeticOverflow)?;
        let t_key = DataKey::Treasury(stream.employer.clone(), stream.token.clone());
        let mut treasury = read_treasury(&env, &t_key);
        treasury.deposited = treasury
            .deposited
            .checked_sub(remaining_net)
            .ok_or(PayrollError::ArithmeticOverflow)?;
        treasury.reserved = treasury
            .reserved
            .checked_sub(remaining_reserved)
            .ok_or(PayrollError::ArithmeticOverflow)?;
        treasury.tax_withheld = treasury
            .tax_withheld
            .checked_add(snap.tax_accrued)
            .ok_or(PayrollError::ArithmeticOverflow)?;
        env.storage().persistent().set(&t_key, &treasury);
        extend_persistent(&env, &t_key);

        stream.net_withdrawn = stream
            .net_withdrawn
            .checked_add(remaining_net)
            .ok_or(PayrollError::ArithmeticOverflow)?;
        stream.tax_accounted = snap.tax_accrued;
        stream.status = StreamStatus::Reconciled;
        env.storage().persistent().set(&s_key, &stream);
        extend_persistent(&env, &s_key);
        extend_instance(&env);

        events::emit_stream_reconciled(
            &env,
            stream_id,
            &stream.employee,
            &stream.token,
            remaining_net,
            snap.tax_accrued,
        );
        Ok(remaining_net)
    }

    pub fn cancel_stream(env: Env, stream_id: u64) -> Result<i128, PayrollError> {
        read_config(&env)?;
        let s_key = DataKey::Stream(stream_id);
        let mut stream: Stream = env
            .storage()
            .persistent()
            .get(&s_key)
            .ok_or(PayrollError::StreamNotFound)?;

        if stream.status != StreamStatus::Active {
            return Err(PayrollError::StreamNotActive);
        }
        stream.employer.require_auth();

        let now = env.ledger().timestamp();
        let snap = compute_accrual(&stream, now);
        let final_net = if snap.net_accrued > stream.net_withdrawn {
            snap.net_accrued - stream.net_withdrawn
        } else {
            0
        };

        if final_net > 0 {
            let token_client = token::Client::new(&env, &stream.token);
            token_client.transfer(
                &env.current_contract_address(),
                &stream.employee,
                &final_net,
            );
        }

        let remaining_reserved = stream
            .total_allocation
            .checked_sub(stream.net_withdrawn)
            .ok_or(PayrollError::ArithmeticOverflow)?;
        let released_surplus = remaining_reserved
            .checked_sub(final_net)
            .and_then(|v| v.checked_sub(snap.tax_accrued))
            .ok_or(PayrollError::ArithmeticOverflow)?;

        let t_key = DataKey::Treasury(stream.employer.clone(), stream.token.clone());
        let mut treasury = read_treasury(&env, &t_key);
        treasury.deposited = treasury
            .deposited
            .checked_sub(final_net)
            .ok_or(PayrollError::ArithmeticOverflow)?;
        treasury.reserved = treasury
            .reserved
            .checked_sub(remaining_reserved)
            .ok_or(PayrollError::ArithmeticOverflow)?;
        treasury.tax_withheld = treasury
            .tax_withheld
            .checked_add(snap.tax_accrued)
            .ok_or(PayrollError::ArithmeticOverflow)?;
        env.storage().persistent().set(&t_key, &treasury);
        extend_persistent(&env, &t_key);

        stream.net_withdrawn = stream
            .net_withdrawn
            .checked_add(final_net)
            .ok_or(PayrollError::ArithmeticOverflow)?;
        stream.tax_accounted = snap.tax_accrued;
        stream.status = StreamStatus::Cancelled;
        env.storage().persistent().set(&s_key, &stream);
        extend_persistent(&env, &s_key);
        extend_instance(&env);

        events::emit_stream_cancelled(
            &env,
            stream_id,
            &stream.employee,
            &stream.token,
            final_net,
            snap.tax_accrued,
            released_surplus,
        );
        Ok(final_net)
    }

    pub fn get_stream(env: Env, stream_id: u64) -> Result<Stream, PayrollError> {
        let key = DataKey::Stream(stream_id);
        env.storage()
            .persistent()
            .get(&key)
            .ok_or(PayrollError::StreamNotFound)
    }

    pub fn get_treasury(env: Env, employer: Address, token: Address) -> EmployerTreasury {
        read_treasury(&env, &DataKey::Treasury(employer, token))
    }

    pub fn get_config(env: Env) -> Result<Config, PayrollError> {
        read_config(&env)
    }

    pub fn stream_count(env: Env) -> u64 {
        let next_id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextStreamId)
            .unwrap_or(1);
        next_id.saturating_sub(1)
    }
}

fn read_config(env: &Env) -> Result<Config, PayrollError> {
    env.storage()
        .instance()
        .get(&DataKey::Config)
        .ok_or(PayrollError::NotInitialized)
}

fn free_surplus(treasury: &EmployerTreasury) -> Result<i128, PayrollError> {
    treasury
        .deposited
        .checked_sub(treasury.reserved)
        .and_then(|v| v.checked_sub(treasury.tax_withheld))
        .ok_or(PayrollError::ArithmeticOverflow)
}

fn ensure_not_paused(config: &Config) -> Result<(), PayrollError> {
    if config.paused {
        return Err(PayrollError::ContractPaused);
    }
    Ok(())
}

fn ensure_token_allowed(env: &Env, token: &Address) -> Result<(), PayrollError> {
    let allowed: bool = env
        .storage()
        .persistent()
        .get(&DataKey::AllowedToken(token.clone()))
        .unwrap_or(false);
    if !allowed {
        return Err(PayrollError::TokenNotAllowed);
    }
    Ok(())
}

fn ensure_employer_active(
    env: &Env,
    config: &Config,
    employer: &Address,
) -> Result<(), PayrollError> {
    if let Some(ref registry) = config.employer_registry {
        let active = env.invoke_contract::<bool>(
            registry,
            &Symbol::new(env, "is_owner_active"),
            (employer.clone(),).into_val(env),
        );
        if !active {
            return Err(PayrollError::EmployerNotActive);
        }
    }
    Ok(())
}

fn read_treasury(env: &Env, key: &DataKey) -> EmployerTreasury {
    env.storage()
        .persistent()
        .get(key)
        .unwrap_or(EmployerTreasury {
            deposited: 0,
            reserved: 0,
            tax_withheld: 0,
        })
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
