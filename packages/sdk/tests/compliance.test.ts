import { describe, expect, it } from "vitest";
import { generateComplianceJson, generatePayrollCsv } from "../src/index.js";

describe("ChronoPay compliance exporters", () => {
  it("generates RFC-4180 CSV and JSON audit summary", () => {
    const rows = [
      {
        streamId: 1,
        employerName: "Acme, Inc.",
        jurisdiction: "US-DE",
        employeeName: "Ada Lovelace",
        employeeCountry: "NG",
        employeeAddress: "GEMPLOYEE1",
        status: "Reconciled",
        periodStartIso: "2026-11-01T00:00:00.000Z",
        periodEndIso: "2026-12-01T00:00:00.000Z",
        grossAccruedStroops: "30000000000",
        taxWithheldStroops: "6000000000",
        netPaidStroops: "24000000000",
        currency: "USDC",
      },
    ];

    const csv = generatePayrollCsv(rows);
    expect(csv).toContain("stream_id,employer_name,jurisdiction");
    expect(csv).toContain('"Acme, Inc."');

    const report = generateComplianceJson(rows);
    expect(report.summary.totalStreams).toBe(1);
    expect(report.summary.totalGrossStroops).toBe("30000000000");
    expect(report.summary.totalTaxWithheldStroops).toBe("6000000000");
    expect(report.summary.totalNetPaidStroops).toBe("24000000000");
  });
});
