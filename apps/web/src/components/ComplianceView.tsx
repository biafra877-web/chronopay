import { formatTokenAmount } from "@chronopay/sdk";
import { Download, FileJson, FileSpreadsheet } from "lucide-react";
import { useState } from "react";
import { api, type Reconciliation } from "../lib/api.ts";

interface ComplianceViewProps {
  reconciliations: Reconciliation[];
  tokenSymbol: string;
}

export function ComplianceView({
  reconciliations,
  tokenSymbol,
}: ComplianceViewProps) {
  const [previewJson, setPreviewJson] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleLoadJson = async () => {
    try {
      setError(null);
      const data = await api.getComplianceJson();
      setPreviewJson(JSON.stringify(data, null, 2));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load compliance report");
    }
  };

  const handleDownload = async (format: "csv" | "json") => {
    try {
      setError(null);
      await api.downloadComplianceFile(format);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to download ${format.toUpperCase()} export`);
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-4 rounded-xl border border-slate-800 bg-slate-900/60 p-6 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-base font-semibold text-white">
            Automated Tax Withholding &amp; Compliance Exports
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Generate audit-ready payroll ledgers across jurisdictions for accounting and tax filing.
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => void handleDownload("csv")}
            className="inline-flex items-center gap-2 rounded-lg bg-cyan-500 px-4 py-2.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
          >
            <FileSpreadsheet className="h-4 w-4" />
            Download CSV Ledger
          </button>
          <button
            type="button"
            onClick={() => void handleLoadJson()}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800 px-4 py-2.5 text-xs font-semibold text-white hover:bg-slate-700"
          >
            <FileJson className="h-4 w-4 text-cyan-400" />
            Preview JSON Audit Report
          </button>
          <button
            type="button"
            onClick={() => void handleDownload("json")}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2.5 text-xs text-slate-300 hover:bg-slate-800"
          >
            <Download className="h-4 w-4" />
            JSON
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-300">
          {error}
        </div>
      )}

      {previewJson && (
        <pre className="max-h-80 overflow-auto rounded-xl border border-slate-800 bg-slate-950 p-4 text-xs text-emerald-300">
          {previewJson}
        </pre>
      )}

      <div className="rounded-xl border border-slate-800 bg-slate-900/60">
        <div className="border-b border-slate-800 px-5 py-3.5">
          <h3 className="text-sm font-semibold text-white">
            End-of-Period Reconciliations &amp; Cancellations
          </h3>
        </div>
        <div className="divide-y divide-slate-800/80">
          {reconciliations.length === 0 ? (
            <div className="p-6 text-xs text-slate-400">
              No streams reconciled yet. Reconcile a stream in Employer Treasury to record final tax &amp; payout settlements.
            </div>
          ) : (
            reconciliations.map((r) => (
              <div
                key={r.id}
                className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5 text-xs"
              >
                <div>
                  <span className="font-semibold text-white">Stream #{r.stream_id}</span>
                  <span className="ml-2 rounded bg-slate-800 px-2 py-0.5 text-cyan-300">
                    {r.status}
                  </span>
                </div>
                <div className="text-slate-300">
                  Final Net Paid:{" "}
                  <strong>{formatTokenAmount(r.final_net_paid, tokenSymbol, 2)}</strong> · Tax
                  Withheld:{" "}
                  <strong className="text-amber-300">
                    {formatTokenAmount(r.tax_withheld, tokenSymbol, 2)}
                  </strong>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
