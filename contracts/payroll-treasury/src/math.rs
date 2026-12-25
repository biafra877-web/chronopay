use crate::types::{AccrualSnapshot, Stream};

const BPS_DENOMINATOR: i128 = 10_000;

/// Computes deterministic per-second payroll accrual, tax withholding,
/// mid-period EWA draw cap, and currently withdrawable net wages.
pub fn compute_accrual(stream: &Stream, now: u64) -> AccrualSnapshot {
    if now <= stream.start_time {
        return AccrualSnapshot {
            elapsed_secs: 0,
            gross_accrued: 0,
            tax_accrued: 0,
            net_accrued: 0,
            unlocked_net: 0,
            withdrawable_net: 0,
        };
    }

    let effective_time = if now < stream.end_time {
        now
    } else {
        stream.end_time
    };
    let elapsed_secs = effective_time.saturating_sub(stream.start_time);
    let raw_gross = (elapsed_secs as i128).saturating_mul(stream.rate_per_second);
    let gross_accrued = if raw_gross < stream.total_allocation {
        raw_gross
    } else {
        stream.total_allocation
    };

    let tax_accrued =
        gross_accrued.saturating_mul(stream.withholding_bps as i128) / BPS_DENOMINATOR;
    let net_accrued = gross_accrued.saturating_sub(tax_accrued);

    // Mid-period draws are capped by ewa_cap_bps; once period ends, 100% of net_accrued unlocks.
    let unlocked_net = if now < stream.end_time {
        net_accrued.saturating_mul(stream.ewa_cap_bps as i128) / BPS_DENOMINATOR
    } else {
        net_accrued
    };

    let withdrawable_net = if unlocked_net > stream.net_withdrawn {
        unlocked_net.saturating_sub(stream.net_withdrawn)
    } else {
        0
    };

    AccrualSnapshot {
        elapsed_secs,
        gross_accrued,
        tax_accrued,
        net_accrued,
        unlocked_net,
        withdrawable_net,
    }
}
