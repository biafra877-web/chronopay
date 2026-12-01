import { formatUsdc, STROOPS_PER_USDC } from "@chronopay/sdk";
import { CheckSquare, Plus, RefreshCw, XCircle } from "lucide-react";
import { useState } from "react";
import { api, type DashboardStats, type Employer, type PayrollStream } from "../lib/api.ts";

interface EmployerTreasuryProps {
  stats: DashboardStats | null;
  employers: Employer[];
  streams: PayrollStream[];
  onChanged: () => Promise<void>;
}

export function EmployerTreasury({
  stats,
  employers,
  streams,
  onChanged,
}: EmployerTreasuryProps) {
  const employer = employers[0];
  const [empName, setEmpName] = useState("");
  const [country, setCountry] = useState("BR");
  const [empAddr, setEmpAddr] = useState("GEMPLOYEE4CHRONOPAYNEWXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX");
  const [monthlyUsdc, setMonthlyUsdc] = useState("3000");
  const [periodDays, setPeriodDays] = useState("30");
  const [taxPct, setTaxPct] = useState("15");
  const [ewaCapPct, setEwaCapPct] = useState("80");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const handleFund = async () => {
    if (!employer) return;
    setBusy(true);
    try {
      const fiveThousandUsdc = (5000n * STROOPS_PER_USDC).toString();
      await api.fundEmployer(employer.id, fiveThousandUsdc);
      await onChanged();
    } finally {
      setBusy(false);
    }
  };

  const handleCreateStream = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!employer) return;
    setBusy(true);
    setMsg(null);
    try {
      await api.createStream({
        employerId: employer.id,
        employeeName: empName,
        employeeCountry: country,
        employeeAddress: empAddr,
        monthlyUsdc: Number(monthlyUsdc),
        periodDays: Number(periodDays),
        withholdingBps: Math.round(Number(taxPct) * 100),
        ewaCapBps: Math.round(Number(ewaCapPct) * 100),
      });
      setEmpName("");
      setMsg("Continuous payroll stream created & funds reserved.");
      await onChanged();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Failed to create stream");
    } finally {
      setBusy(false);
    }
  };

  const handleReconcile = async (id: number) => {
    setBusy(true);
    try {
      await api.reconcileStream(id, true);
      await onChanged();
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async (id: number) => {
    setBusy(true);
    try {
      await api.cancelStream(id);
      await onChanged();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-8">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
          <div className="text-xs text-slate-400">Treasury Deposited</div>
          <div className="mt-1 text-2xl font-semibold text-white">
            {stats ? formatUsdc(stats.totalDepositedStroops, 2) : "$0.00"}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
          <div className="text-xs text-slate-400">Reserved for Active Streams</div>
          <div className="mt-1 text-2xl font-semibold text-amber-300">
            {stats ? formatUsdc(stats.totalReservedStroops, 2) : "$0.00"}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
          <div className="text-xs text-slate-400">Free Unallocated Surplus</div>
          <div className="mt-1 text-2xl font-semibold text-emerald-400">
            {stats ? formatUsdc(stats.totalSurplusStroops, 2) : "$0.00"}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
          <div className="text-xs text-slate-400">Tax Withheld (Accounted)</div>
          <div className="mt-1 text-2xl font-semibold text-cyan-300">
            {stats ? formatUsdc(stats.totalTaxWithheldStroops, 2) : "$0.00"}
          </div>
        </div>
      </div>

      <div className="grid gap-8 lg:grid-cols-3">
        <form
          onSubmit={handleCreateStream}
          className="space-y-4 rounded-xl border border-slate-800 bg-slate-900/60 p-6 lg:col-span-1"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-white">New Payroll Stream</h2>
            <button
              type="button"
              onClick={handleFund}
              disabled={busy}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-cyan-300 hover:bg-slate-700"
            >
              <RefreshCw className="h-3 w-3" />
              +$5,000 Fund
            </button>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div className="col-span-2">
              <label className="block text-xs text-slate-300">Worker Name</label>
              <input
                required
                placeholder="e.g. Sofia Silva"
                value={empName}
                onChange={(e) => setEmpName(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-300">Country</label>
              <input
                required
                value={country}
                onChange={(e) => setCountry(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs text-slate-300">Stellar Wallet Address</label>
            <input
              required
              value={empAddr}
              onChange={(e) => setEmpAddr(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-slate-300">Monthly Salary (USDC)</label>
              <input
                type="number"
                value={monthlyUsdc}
                onChange={(e) => setMonthlyUsdc(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-300">Period (Days)</label>
              <input
                type="number"
                value={periodDays}
                onChange={(e) => setPeriodDays(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-slate-300">Tax Withholding (%)</label>
              <input
                type="number"
                value={taxPct}
                onChange={(e) => setTaxPct(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-300">EWA Draw Cap (%)</label>
              <input
                type="number"
                value={ewaCapPct}
                onChange={(e) => setEwaCapPct(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={busy}
            className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-cyan-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
          >
            <Plus className="h-4 w-4" />
            Create Payroll Stream
          </button>

          {msg && <p className="text-xs text-emerald-300">{msg}</p>}
        </form>

        <div className="space-y-3 lg:col-span-2">
          <h2 className="text-base font-semibold text-white">Payroll Streams</h2>
          {streams.map((s) => (
            <div
              key={s.id}
              className="flex flex-col gap-3 rounded-xl border border-slate-800 bg-slate-900/60 p-5 sm:flex-row sm:items-center sm:justify-between"
            >
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-white">
                    #{s.id} {s.employee_name} ({s.employee_country})
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs ${
                      s.status === "Active"
                        ? "bg-emerald-500/15 text-emerald-300"
                        : "bg-slate-800 text-slate-400"
                    }`}
                  >
                    {s.status}
                  </span>
                </div>
                <div className="mt-1 text-xs text-slate-400">
                  Allocation: {formatUsdc(s.total_allocation, 2)} · Withdrawn:{" "}
                  {formatUsdc(s.net_withdrawn, 2)} · Tax: {s.withholding_bps / 100}%
                </div>
              </div>
              {s.status === "Active" && (
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => handleReconcile(s.id)}
                    disabled={busy}
                    className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-xs text-emerald-300 hover:bg-emerald-500/20"
                  >
                    <CheckSquare className="h-3.5 w-3.5" />
                    Reconcile Period
                  </button>
                  <button
                    onClick={() => handleCancel(s.id)}
                    disabled={busy}
                    className="inline-flex items-center gap-1 rounded-md border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-300 hover:bg-rose-500/20"
                  >
                    <XCircle className="h-3.5 w-3.5" />
                    Cancel
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
