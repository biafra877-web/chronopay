import type { ComplianceExportRow, ComplianceSummary } from "./types.js";

function csvCell(val: string | number): string {
  const s = String(val);
  if (s.includes(",") || s.includes('"') || s.includes("\n")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function generatePayrollCsv(rows: ComplianceExportRow[]): string {
  const header = [
    "stream_id",
    "employer_name",
    "jurisdiction",
    "employee_name",
    "employee_country",
    "employee_address",
    "status",
    "period_start",
    "period_end",
    "gross_accrued_stroops",
    "tax_withheld_stroops",
    "net_paid_stroops",
    "currency",
  ].join(",");

  const lines = rows.map((r) =>
    [
      r.streamId,
      r.employerName,
      r.jurisdiction,
      r.employeeName,
      r.employeeCountry,
      r.employeeAddress,
      r.status,
      r.periodStartIso,
      r.periodEndIso,
      r.grossAccruedStroops,
      r.taxWithheldStroops,
      r.netPaidStroops,
      r.currency,
    ]
      .map(csvCell)
      .join(","),
  );

  return [header, ...lines].join("\n");
}

export function generateComplianceJson(rows: ComplianceExportRow[]): {
  summary: ComplianceSummary;
  records: ComplianceExportRow[];
} {
  let gross = 0n;
  let tax = 0n;
  let net = 0n;

  for (const r of rows) {
    gross += BigInt(r.grossAccruedStroops);
    tax += BigInt(r.taxWithheldStroops);
    net += BigInt(r.netPaidStroops);
  }

  return {
    summary: {
      generatedAtIso: new Date().toISOString(),
      totalStreams: rows.length,
      totalGrossStroops: gross.toString(),
      totalTaxWithheldStroops: tax.toString(),
      totalNetPaidStroops: net.toString(),
    },
    records: rows,
  };
}
