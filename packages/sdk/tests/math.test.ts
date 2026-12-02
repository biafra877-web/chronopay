import { describe, expect, it } from "vitest";
import {
  calculateAccrual,
  formatTokenAmount,
  formatUsdc,
  monthlySalaryToRatePerSecond,
} from "../src/index.js";

describe("ChronoPay accrual math", () => {
  it("matches Soroban payroll-treasury integer accrual, withholding, and EWA cap", () => {
    const start = 1_700_000_000;
    const end = start + 1_000;
    const stream = {
      ratePerSecond: 1_000n,
      startTime: start,
      endTime: end,
      withholdingBps: 2_000, // 20%
      ewaCapBps: 8_000, // 80%
      totalAllocation: 1_000_000n,
      netWithdrawn: 0n,
    };

    // Before start
    expect(calculateAccrual(stream, start - 10).withdrawableNet).toBe(0n);

    // Mid-period at 500s: gross=500_000, tax=100_000, net=400_000, unlocked(80%)=320_000
    const mid = calculateAccrual(stream, start + 500);
    expect(mid.grossAccrued).toBe(500_000n);
    expect(mid.taxAccrued).toBe(100_000n);
    expect(mid.netAccrued).toBe(400_000n);
    expect(mid.unlockedNet).toBe(320_000n);
    expect(mid.withdrawableNet).toBe(320_000n);

    // After end: 100% of net unlocks
    const ended = calculateAccrual({ ...stream, netWithdrawn: 300_000n }, end + 5);
    expect(ended.netAccrued).toBe(800_000n);
    expect(ended.unlockedNet).toBe(800_000n);
    expect(ended.withdrawableNet).toBe(500_000n);
  });

  it("converts monthly salary to rate per second and formats USDC / XLM", () => {
    const rate = monthlySalaryToRatePerSecond(3000, 30);
    expect(rate).toBeGreaterThan(0n);
    expect(formatUsdc(10_000_000n, 2)).toBe("$1.00");
    expect(formatTokenAmount(10_000_000n, "USDC", 2)).toBe("$1.00");
    expect(formatTokenAmount(25_000_000n, "XLM", 2)).toBe("2.50 XLM");
  });
});
