#![no_std]

mod errors;
mod events;
mod math;
mod types;

#[cfg(test)]
mod test;

pub use errors::PayrollError;
pub use math::compute_accrual;
pub use types::{
    AccrualSnapshot, Config, DataKey, EmployerTreasury, Stream, StreamSpec, StreamStatus,
    YieldSummary,
};

use soroban_sdk::{contract, contractimpl, token, Address, BytesN, Env, IntoVal, Symbol, Vec};

const MAX_PROTOCOL_FEE_BPS: u32 = 500; // 5.00%
const MAX_BPS: u32 = 10_000;
const MAX_BATCH_SIZE: u32 = 50;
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

        ensure_liquid(&env, &employer, &token, &mut treasury, amount)?;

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

        ensure_liquid(&env, &employer, &token, &mut treasury, amount)?;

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

    pub fn create_streams_batch(
        env: Env,
        employer: Address,
        token: Address,
        specs: Vec<StreamSpec>,
    ) -> Result<Vec<u64>, PayrollError> {
        let len = specs.len();
        if len == 0 {
            return Err(PayrollError::EmptyBatch);
        }
        if len > MAX_BATCH_SIZE {
            return Err(PayrollError::BatchTooLarge);
        }

        let config = read_config(&env)?;
        ensure_not_paused(&config)?;
        ensure_token_allowed(&env, &token)?;
        ensure_employer_active(&env, &config, &employer)?;
        employer.require_auth();

        let mut batch_allocation: i128 = 0;
        for spec in specs.iter() {
            if spec.rate_per_second <= 0 || spec.end_time <= spec.start_time {
                return Err(PayrollError::InvalidSchedule);
            }
            if spec.withholding_bps >= MAX_BPS
                || spec.ewa_cap_bps == 0
                || spec.ewa_cap_bps > MAX_BPS
            {
                return Err(PayrollError::InvalidBps);
            }
            let duration = (spec.end_time - spec.start_time) as i128;
            let alloc = spec
                .rate_per_second
                .checked_mul(duration)
                .ok_or(PayrollError::ArithmeticOverflow)?;
            batch_allocation = batch_allocation
                .checked_add(alloc)
                .ok_or(PayrollError::ArithmeticOverflow)?;
        }

        let t_key = DataKey::Treasury(employer.clone(), token.clone());
        let mut treasury = read_treasury(&env, &t_key);
        let free = free_surplus(&treasury)?;
        if batch_allocation > free {
            return Err(PayrollError::InsufficientSurplus);
        }

        treasury.reserved = treasury
            .reserved
            .checked_add(batch_allocation)
            .ok_or(PayrollError::ArithmeticOverflow)?;
        env.storage().persistent().set(&t_key, &treasury);
        extend_persistent(&env, &t_key);

        let mut stream_id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextStreamId)
            .unwrap_or(1);
        let mut created_ids: Vec<u64> = Vec::new(&env);

        for spec in specs.iter() {
            let duration = (spec.end_time - spec.start_time) as i128;
            let total_allocation = spec
                .rate_per_second
                .checked_mul(duration)
                .ok_or(PayrollError::ArithmeticOverflow)?;
            let stream = Stream {
                id: stream_id,
                employer: employer.clone(),
                employee: spec.employee.clone(),
                token: token.clone(),
                rate_per_second: spec.rate_per_second,
                start_time: spec.start_time,
                end_time: spec.end_time,
                withholding_bps: spec.withholding_bps,
                ewa_cap_bps: spec.ewa_cap_bps,
                total_allocation,
                net_withdrawn: 0,
                tax_accounted: 0,
                status: StreamStatus::Active,
            };
            let s_key = DataKey::Stream(stream_id);
            env.storage().persistent().set(&s_key, &stream);
            extend_persistent(&env, &s_key);

            events::emit_stream_created(
                &env,
                stream_id,
                &employer,
                &spec.employee,
                &token,
                spec.rate_per_second,
                spec.start_time,
                spec.end_time,
                spec.withholding_bps,
                spec.ewa_cap_bps,
                total_allocation,
            );

            created_ids.push_back(stream_id);
            stream_id = stream_id
                .checked_add(1)
                .ok_or(PayrollError::ArithmeticOverflow)?;
        }

        env.storage()
            .instance()
            .set(&DataKey::NextStreamId, &stream_id);
        extend_instance(&env);

        Ok(created_ids)
    }

    pub fn reconcile_streams_batch(
        env: Env,
        stream_ids: Vec<u64>,
    ) -> Result<i128, PayrollError> {
        let len = stream_ids.len();
        if len == 0 {
            return Err(PayrollError::EmptyBatch);
        }
        if len > MAX_BATCH_SIZE {
            return Err(PayrollError::BatchTooLarge);
        }
        let mut total_paid: i128 = 0;
        for sid in stream_ids.iter() {
            let paid = Self::reconcile_stream(env.clone(), sid)?;
            total_paid = total_paid
                .checked_add(paid)
                .ok_or(PayrollError::ArithmeticOverflow)?;
        }
        Ok(total_paid)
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

        let t_key = DataKey::Treasury(stream.employer.clone(), stream.token.clone());
        let mut treasury = read_treasury(&env, &t_key);
        ensure_liquid(&env, &stream.employer, &stream.token, &mut treasury, draw)?;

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

        let t_key = DataKey::Treasury(stream.employer.clone(), stream.token.clone());
        let mut treasury = read_treasury(&env, &t_key);
        if remaining_net > 0 {
            ensure_liquid(
                &env,
                &stream.employer,
                &stream.token,
                &mut treasury,
                remaining_net,
            )?;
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

        let t_key = DataKey::Treasury(stream.employer.clone(), stream.token.clone());
        let mut treasury = read_treasury(&env, &t_key);
        if final_net > 0 {
            ensure_liquid(
                &env,
                &stream.employer,
                &stream.token,
                &mut treasury,
                final_net,
            )?;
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

    pub fn set_yield_vault(
        env: Env,
        token: Address,
        vault: Option<Address>,
    ) -> Result<(), PayrollError> {
        let config = read_config(&env)?;
        config.admin.require_auth();

        if read_total_yield_principal(&env, &token) > 0 {
            return Err(PayrollError::YieldVaultInUse);
        }

        let key = DataKey::YieldVault(token.clone());
        match &vault {
            Some(v) => {
                env.storage().persistent().set(&key, v);
                extend_persistent(&env, &key);
            }
            None => {
                env.storage().persistent().remove(&key);
            }
        }
        extend_instance(&env);
        events::emit_yield_vault_updated(&env, &token, &vault);
        Ok(())
    }

    pub fn get_yield_vault(env: Env, token: Address) -> Option<Address> {
        read_yield_vault(&env, &token)
    }

    pub fn deploy_to_yield(
        env: Env,
        employer: Address,
        token: Address,
        amount: i128,
    ) -> Result<EmployerTreasury, PayrollError> {
        let config = read_config(&env)?;
        ensure_not_paused(&config)?;
        ensure_token_allowed(&env, &token)?;
        ensure_employer_active(&env, &config, &employer)?;
        employer.require_auth();

        if amount <= 0 {
            return Err(PayrollError::InvalidAmount);
        }
        let vault = read_yield_vault(&env, &token).ok_or(PayrollError::YieldVaultNotConfigured)?;

        let t_key = DataKey::Treasury(employer.clone(), token.clone());
        let mut treasury = read_treasury(&env, &t_key);
        let liquid = treasury
            .deposited
            .checked_sub(treasury.yield_principal)
            .ok_or(PayrollError::ArithmeticOverflow)?;
        if amount > liquid {
            return Err(PayrollError::InsufficientLiquidBalance);
        }

        vault_deposit(&env, &vault, &token, amount);

        treasury.yield_principal = treasury
            .yield_principal
            .checked_add(amount)
            .ok_or(PayrollError::ArithmeticOverflow)?;
        env.storage().persistent().set(&t_key, &treasury);
        extend_persistent(&env, &t_key);

        let total_principal = read_total_yield_principal(&env, &token)
            .checked_add(amount)
            .ok_or(PayrollError::ArithmeticOverflow)?;
        write_total_yield_principal(&env, &token, total_principal);
        extend_instance(&env);

        events::emit_yield_deposited(&env, &employer, &token, amount, treasury.yield_principal);
        Ok(treasury)
    }

    pub fn recall_from_yield(
        env: Env,
        employer: Address,
        token: Address,
        amount: i128,
    ) -> Result<EmployerTreasury, PayrollError> {
        read_config(&env)?;
        employer.require_auth();

        if amount <= 0 {
            return Err(PayrollError::InvalidAmount);
        }
        let vault = read_yield_vault(&env, &token).ok_or(PayrollError::YieldVaultNotConfigured)?;

        let t_key = DataKey::Treasury(employer.clone(), token.clone());
        let mut treasury = read_treasury(&env, &t_key);
        if amount > treasury.yield_principal {
            return Err(PayrollError::InsufficientYieldPrincipal);
        }

        vault_withdraw(&env, &vault, &token, amount);

        treasury.yield_principal = treasury
            .yield_principal
            .checked_sub(amount)
            .ok_or(PayrollError::ArithmeticOverflow)?;
        env.storage().persistent().set(&t_key, &treasury);
        extend_persistent(&env, &t_key);

        let total_principal = read_total_yield_principal(&env, &token)
            .checked_sub(amount)
            .ok_or(PayrollError::ArithmeticOverflow)?;
        write_total_yield_principal(&env, &token, total_principal);
        extend_instance(&env);

        events::emit_yield_recalled(&env, &employer, &token, amount, treasury.yield_principal);
        Ok(treasury)
    }

    pub fn harvest_yield(
        env: Env,
        employer: Address,
        token: Address,
        recipient: Address,
    ) -> Result<i128, PayrollError> {
        read_config(&env)?;
        employer.require_auth();

        let vault = read_yield_vault(&env, &token).ok_or(PayrollError::YieldVaultNotConfigured)?;
        let t_key = DataKey::Treasury(employer.clone(), token.clone());
        let treasury = read_treasury(&env, &t_key);
        let total_principal = read_total_yield_principal(&env, &token);

        if total_principal <= 0 || treasury.yield_principal <= 0 {
            return Ok(0);
        }

        let vault_bal = vault_balance(&env, &vault, &token);
        if vault_bal <= total_principal {
            return Ok(0);
        }

        let total_yield = vault_bal
            .checked_sub(total_principal)
            .ok_or(PayrollError::ArithmeticOverflow)?;
        let employer_yield = total_yield
            .checked_mul(treasury.yield_principal)
            .ok_or(PayrollError::ArithmeticOverflow)?
            / total_principal;

        if employer_yield > 0 {
            vault_withdraw(&env, &vault, &token, employer_yield);
            let token_client = token::Client::new(&env, &token);
            token_client.transfer(&env.current_contract_address(), &recipient, &employer_yield);
            events::emit_yield_harvested(&env, &employer, &token, &recipient, employer_yield);
        }
        extend_instance(&env);
        Ok(employer_yield)
    }

    pub fn get_yield_summary(env: Env, employer: Address, token: Address) -> YieldSummary {
        let vault = read_yield_vault(&env, &token);
        let treasury = read_treasury(&env, &DataKey::Treasury(employer, token.clone()));
        let total_principal = read_total_yield_principal(&env, &token);

        let estimated_yield = match &vault {
            Some(v) if total_principal > 0 && treasury.yield_principal > 0 => {
                let vault_bal = vault_balance(&env, v, &token);
                if vault_bal > total_principal {
                    (vault_bal - total_principal)
                        .saturating_mul(treasury.yield_principal)
                        / total_principal
                } else {
                    0
                }
            }
            _ => 0,
        };

        YieldSummary {
            vault,
            principal: treasury.yield_principal,
            estimated_yield,
            total_vault_principal: total_principal,
        }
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
            yield_principal: 0,
        })
}

fn read_yield_vault(env: &Env, token: &Address) -> Option<Address> {
    env.storage()
        .persistent()
        .get(&DataKey::YieldVault(token.clone()))
}

fn read_total_yield_principal(env: &Env, token: &Address) -> i128 {
    env.storage()
        .persistent()
        .get(&DataKey::TotalYieldPrincipal(token.clone()))
        .unwrap_or(0)
}

fn write_total_yield_principal(env: &Env, token: &Address, value: i128) {
    let key = DataKey::TotalYieldPrincipal(token.clone());
    env.storage().persistent().set(&key, &value);
    extend_persistent(env, &key);
}

fn vault_deposit(env: &Env, vault: &Address, token: &Address, amount: i128) {
    let contract_addr = env.current_contract_address();
    let expiration_ledger = env.ledger().sequence().saturating_add(100);
    let token_client = token::Client::new(env, token);
    token_client.approve(&contract_addr, vault, &amount, &expiration_ledger);
    env.invoke_contract::<i128>(
        vault,
        &Symbol::new(env, "deposit"),
        (contract_addr, token.clone(), amount).into_val(env),
    );
}

fn vault_withdraw(env: &Env, vault: &Address, token: &Address, amount: i128) {
    let contract_addr = env.current_contract_address();
    env.invoke_contract::<i128>(
        vault,
        &Symbol::new(env, "withdraw"),
        (contract_addr, token.clone(), amount).into_val(env),
    );
}

fn vault_balance(env: &Env, vault: &Address, token: &Address) -> i128 {
    let contract_addr = env.current_contract_address();
    env.invoke_contract::<i128>(
        vault,
        &Symbol::new(env, "balance"),
        (contract_addr, token.clone()).into_val(env),
    )
}

fn ensure_liquid(
    env: &Env,
    employer: &Address,
    token: &Address,
    treasury: &mut EmployerTreasury,
    needed: i128,
) -> Result<(), PayrollError> {
    let liquid = treasury
        .deposited
        .checked_sub(treasury.yield_principal)
        .ok_or(PayrollError::ArithmeticOverflow)?;
    if needed <= liquid {
        return Ok(());
    }

    let shortfall = needed
        .checked_sub(liquid)
        .ok_or(PayrollError::ArithmeticOverflow)?;
    if shortfall > treasury.yield_principal {
        return Err(PayrollError::InsufficientYieldPrincipal);
    }

    let vault = read_yield_vault(env, token).ok_or(PayrollError::YieldVaultNotConfigured)?;
    vault_withdraw(env, &vault, token, shortfall);

    treasury.yield_principal = treasury
        .yield_principal
        .checked_sub(shortfall)
        .ok_or(PayrollError::ArithmeticOverflow)?;
    let total_principal = read_total_yield_principal(env, token)
        .checked_sub(shortfall)
        .ok_or(PayrollError::ArithmeticOverflow)?;
    write_total_yield_principal(env, token, total_principal);

    events::emit_yield_recalled(env, employer, token, shortfall, treasury.yield_principal);
    Ok(())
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
