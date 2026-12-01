export interface StreamSpec {
  ratePerSecond: bigint;
  startTime: number;
  endTime: number;
  withholdingBps: number;
  ewaCapBps: number;
  totalAllocation: bigint;
  netWithdrawn: bigint;
}

export interface AccrualResult {
  elapsedSecs: number;
  grossAccrued: bigint;
  taxAccrued: bigint;
  netAccrued: bigint;
  unlockedNet: bigint;
  withdrawableNet: bigint;
}

export interface ComplianceExportRow {
  streamId: number;
  employerName: string;
  jurisdiction: string;
  employeeName: string;
  employeeCountry: string;
  employeeAddress: string;
  status: string;
  periodStartIso: string;
  periodEndIso: string;
  grossAccruedStroops: string;
  taxWithheldStroops: string;
  netPaidStroops: string;
  currency: string;
}

export interface ComplianceSummary {
  generatedAtIso: string;
  totalStreams: number;
  totalGrossStroops: string;
  totalTaxWithheldStroops: string;
  totalNetPaidStroops: string;
}
