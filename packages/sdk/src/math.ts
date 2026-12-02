import type { AccrualResult, StreamSpec } from "./types.js";

const BPS_DENOMINATOR = 10_000n;
export const STROOPS_PER_USDC = 10_000_000n;

/**
 * Converts a monthly USDC amount (e.g. 3000) over `periodDays` (default 30)
 * into integer stroops per second (7 decimals).
 */
export function monthlySalaryToRatePerSecond(
  monthlyUsdc: number,
  periodDays = 30,
): bigint {
  const totalStroops = BigInt(Math.round(monthlyUsdc * Number(STROOPS_PER_USDC)));
  const totalSeconds = BigInt(periodDays * 86_400);
  const rate = totalStroops / totalSeconds;
  return rate > 0n ? rate : 1n;
}

/**
 * Exact BigInt mirror of `contracts/payroll-treasury/src/math.rs::compute_accrual`.
 */
export function calculateAccrual(stream: StreamSpec, nowSec: number): AccrualResult {
  if (nowSec <= stream.startTime) {
    return {
      elapsedSecs: 0,
      grossAccrued: 0n,
      taxAccrued: 0n,
      netAccrued: 0n,
      unlockedNet: 0n,
      withdrawableNet: 0n,
    };
  }

  const effectiveTime = nowSec < stream.endTime ? nowSec : stream.endTime;
  const elapsedSecs = effectiveTime - stream.startTime;
  const rawGross = BigInt(elapsedSecs) * stream.ratePerSecond;
  const grossAccrued =
    rawGross < stream.totalAllocation ? rawGross : stream.totalAllocation;

  const taxAccrued = (grossAccrued * BigInt(stream.withholdingBps)) / BPS_DENOMINATOR;
  const netAccrued = grossAccrued - taxAccrued;

  const unlockedNet =
    nowSec < stream.endTime
      ? (netAccrued * BigInt(stream.ewaCapBps)) / BPS_DENOMINATOR
      : netAccrued;

  const withdrawableNet =
    unlockedNet > stream.netWithdrawn ? unlockedNet - stream.netWithdrawn : 0n;

  return {
    elapsedSecs,
    grossAccrued,
    taxAccrued,
    netAccrued,
    unlockedNet,
    withdrawableNet,
  };
}

export function formatTokenAmount(
  stroops: string | number | bigint,
  symbol = "USDC",
  decimals = 4,
): string {
  const n = Number(stroops) / Number(STROOPS_PER_USDC);
  const upper = symbol.toUpperCase();
  if (upper === "USDC" || upper === "USD") {
    return `$${n.toFixed(decimals)}`;
  }
  return `${n.toFixed(decimals)} ${upper}`;
}

export function formatUsdc(stroops: string | number | bigint, decimals = 4): string {
  return formatTokenAmount(stroops, "USDC", decimals);
}
