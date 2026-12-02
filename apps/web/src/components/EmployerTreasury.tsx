import { formatTokenAmount, STROOPS_PER_USDC } from "@chronopay/sdk";
import { Building2, CheckSquare, Plus, RefreshCw, XCircle } from "lucide-react";
import { useState } from "react";
import { api, type DashboardStats, type Employer, type PayrollStream } from "../lib/api.ts";
import { signSorobanTransaction, type ConnectedWallet } from "../lib/wallet.ts";

interface EmployerTreasuryProps {
  stats: DashboardStats | null;
  employers: Employer[];
  streams: PayrollStream[];
  wallet: ConnectedWallet | null;
  mode: "soroban-rpc" | "sandbox";
  tokenSymbol: string;
  onChanged: () => Promise<void>;
}

function toStroops(val: string): string {
  return String(Math.round(Number(val) * Number(STROOPS_PER_USDC)));
}

export function EmployerTreasury({
  stats,
  employers,
  streams,
  wallet,
  mode,
  tokenSymbol,
  onChanged,
}: EmployerTreasuryProps) {
  const [selectedEmpId, setSelectedEmpId] = useState<number | null>(null);
  const employer =
    employers.find((e) => e.id === selectedEmpId) ??
    (wallet ? employers.find((e) => e.owner === wallet.address) : undefined) ??
    employers[0];

  const [showRegister, setShowRegister] = useState(employers.length === 0);
  const [regName, setRegName] = useState("");
  const [regJurisdiction, setRegJurisdiction] = useState("US-DE");

  const [fundAmount, setFundAmount] = useState("5000");
  const [surplusAmount, setSurplusAmount] = useState("100");
  const [taxAmount, setTaxAmount] = useState("50");
  const [taxRecipient, setTaxRecipient] = useState("");

  const [empName, setEmpName] = useState("");
  const [country, setCountry] = useState("BR");
  const [empAddr, setEmpAddr] = useState("GEMPLOYEE4CHRONOPAYNEWXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX");
  const [monthlyUsdc, setMonthlyUsdc] = useState("3000");
  const [periodDays, setPeriodDays] = useState("30");
  const [taxPct, setTaxPct] = useState("15");
  const [ewaCapPct, setEwaCapPct] = useState("80");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const requireFreighterAddress = (): string => {
    if (!wallet || wallet.source !== "freighter") {
      throw new Error("Connect your Freighter wallet to sign live Soroban transactions.");
    }
    return wallet.address;
  };

  const signAndSubmit = async (
    prepareFn: () => Promise<{ xdr: string; networkPassphrase: string }>,
  ) => {
    const { xdr, networkPassphrase } = await prepareFn();
    const signedXdr = await signSorobanTransaction(xdr, networkPassphrase);
    return api.submitTx(signedXdr);
  };

  const handleRegisterEmployer = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      if (mode === "soroban-rpc") {
        const owner = requireFreighterAddress();
        const res = await signAndSubmit(() =>
          api.prepareRegisterEmployer({
            owner,
            name: regName,
            jurisdiction: regJurisdiction,
            metadataUri: "",
          }),
        );
        setMsg(`Employer registered on-chain (${res.status}): ${res.hash.slice(0, 16)}...`);
      } else {
        const owner = wallet?.address ?? `GEMPLOYER${Date.now()}XXXXXXXXXXXXXXXXXXXXXXXXXXXX`;
        const res = await api.registerEmployer({
          owner,
          name: regName,
          jurisdiction: regJurisdiction,
        });
        setSelectedEmpId(res.employer.id);
        setMsg(`Registered employer ${res.employer.name}`);
      }
      setRegName("");
      setShowRegister(false);
      await onChanged();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Failed to register employer");
    } finally {
      setBusy(false);
    }
  };

  const handleFund = async () => {
    if (!employer && mode === "sandbox") return;
    setBusy(true);
    setMsg(null);
    try {
      const stroops = toStroops(fundAmount);
      if (mode === "soroban-rpc") {
        const addr = requireFreighterAddress();
        const res = await signAndSubmit(() =>
          api.prepareFund({ employer: addr, amountStroops: stroops }),
        );
        setMsg(`Treasury funded on-chain (${res.status}): ${res.hash.slice(0, 16)}...`);
      } else if (employer) {
        await api.fundEmployer(employer.id, stroops);
        setMsg(`Funded ${fundAmount} ${tokenSymbol} to ${employer.name}.`);
      }
      await onChanged();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Failed to fund treasury");
    } finally {
      setBusy(false);
    }
  };

  const handleWithdrawSurplus = async () => {
    if (!employer && mode === "sandbox") return;
    setBusy(true);
    setMsg(null);
    try {
      const stroops = toStroops(surplusAmount);
      if (mode === "soroban-rpc") {
        const addr = requireFreighterAddress();
        const res = await signAndSubmit(() =>
          api.prepareWithdrawSurplus({ employer: addr, amountStroops: stroops }),
        );
        setMsg(`Surplus withdrawn on-chain (${res.status}): ${res.hash.slice(0, 16)}...`);
      } else if (employer) {
        await api.withdrawSurplus(employer.id, stroops);
        setMsg(`Withdrew ${surplusAmount} ${tokenSymbol} surplus.`);
      }
      await onChanged();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Failed to withdraw surplus");
    } finally {
      setBusy(false);
    }
  };

  const handleRemitTax = async () => {
    if (!employer && mode === "sandbox") return;
    setBusy(true);
    setMsg(null);
    try {
      const stroops = toStroops(taxAmount);
      const recipient = taxRecipient.trim() || employer?.owner || "";
      if (mode === "soroban-rpc") {
        const addr = requireFreighterAddress();
        const res = await signAndSubmit(() =>
          api.prepareRemitTax({ employer: addr, recipient, amountStroops: stroops }),
        );
        setMsg(`Tax remitted on-chain (${res.status}): ${res.hash.slice(0, 16)}...`);
      } else if (employer) {
        await api.remitTax(employer.id, { recipient, amountStroops: stroops });
        setMsg(`Remitted ${taxAmount} ${tokenSymbol} withheld tax.`);
      }
      await onChanged();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Failed to remit tax");
    } finally {
      setBusy(false);
    }
  };

  const handleCreateStream = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      if (mode === "soroban-rpc") {
        const addr = requireFreighterAddress();
        const res = await signAndSubmit(() =>
          api.prepareCreateStream({
            employer: addr,
            employee: empAddr,
            monthlyUsdc: Number(monthlyUsdc),
            periodDays: Number(periodDays),
            withholdingBps: Math.round(Number(taxPct) * 100),
            ewaCapBps: Math.round(Number(ewaCapPct) * 100),
          }),
        );
        setMsg(`Stream created on-chain (${res.status}): ${res.hash.slice(0, 16)}...`);
      } else if (employer) {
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
        setMsg("Continuous payroll stream created & funds reserved.");
      }
      setEmpName("");
      await onChanged();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Failed to create stream");
    } finally {
      setBusy(false);
    }
  };

  const handleReconcile = async (id: number) => {
    setBusy(true);
    setMsg(null);
    try {
      if (mode === "soroban-rpc") {
        const caller = requireFreighterAddress();
        const res = await signAndSubmit(() =>
          api.prepareReconcile({ caller, streamId: id }),
        );
        setMsg(`Stream #${id} reconciled on-chain (${res.status}).`);
      } else {
        await api.reconcileStream(id, true);
      }
      await onChanged();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Failed to reconcile stream");
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async (id: number) => {
    setBusy(true);
    setMsg(null);
    try {
      if (mode === "soroban-rpc") {
        const addr = requireFreighterAddress();
        const res = await signAndSubmit(() =>
          api.prepareCancel({ employer: addr, streamId: id }),
        );
        setMsg(`Stream #${id} cancelled on-chain (${res.status}).`);
      } else {
        await api.cancelStream(id);
      }
      await onChanged();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Failed to cancel stream");
    } finally {
      setBusy(false);
    }
  };

  const nowSec = Math.floor(Date.now() / 1000);

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/60 p-4">
        <div className="flex items-center gap-3">
          <Building2 className="h-4 w-4 text-cyan-400" />
          <select
            value={employer?.id ?? ""}
            onChange={(e) => setSelectedEmpId(Number(e.target.value))}
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-white"
          >
            {employers.length === 0 ? (
              <option value="">No registered employers yet</option>
            ) : (
              employers.map((emp) => (
                <option key={emp.id} value={emp.id}>
                  #{emp.id} {emp.name} ({emp.jurisdiction})
                </option>
              ))
            )}
          </select>
        </div>
        <button
          type="button"
          onClick={() => setShowRegister((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-cyan-300 hover:bg-slate-700"
        >
          <Plus className="h-3.5 w-3.5" />
          {showRegister ? "Hide Registration" : "Register Employer"}
        </button>
      </div>

      {showRegister && (
        <form
          onSubmit={handleRegisterEmployer}
          className="grid gap-3 rounded-xl border border-cyan-500/30 bg-slate-900/60 p-5 sm:grid-cols-4"
        >
          <input
            required
            placeholder="Company Name"
            value={regName}
            onChange={(e) => setRegName(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white sm:col-span-2"
          />
          <input
            required
            placeholder="Jurisdiction (e.g. US-DE)"
            value={regJurisdiction}
            onChange={(e) => setRegJurisdiction(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
          />
          <button
            type="submit"
            disabled={busy}
            className="rounded-lg bg-cyan-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
          >
            Register
          </button>
        </form>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
          <div className="text-xs text-slate-400">Treasury Deposited</div>
          <div className="mt-1 text-2xl font-semibold text-white">
            {stats ? formatTokenAmount(stats.totalDepositedStroops, tokenSymbol, 2) : "0.00"}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
          <div className="text-xs text-slate-400">Reserved for Active Streams</div>
          <div className="mt-1 text-2xl font-semibold text-amber-300">
            {stats ? formatTokenAmount(stats.totalReservedStroops, tokenSymbol, 2) : "0.00"}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
          <div className="text-xs text-slate-400">Free Unallocated Surplus</div>
          <div className="mt-1 text-2xl font-semibold text-emerald-400">
            {stats ? formatTokenAmount(stats.totalSurplusStroops, tokenSymbol, 2) : "0.00"}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
          <div className="text-xs text-slate-400">Tax Withheld (Escrowed)</div>
          <div className="mt-1 text-2xl font-semibold text-cyan-300">
            {stats ? formatTokenAmount(stats.totalTaxWithheldStroops, tokenSymbol, 2) : "0.00"}
          </div>
        </div>
      </div>

      <div className="grid gap-4 rounded-xl border border-slate-800 bg-slate-900/60 p-5 lg:grid-cols-3">
        <div className="flex items-center gap-2">
          <input
            type="number"
            min="1"
            value={fundAmount}
            onChange={(e) => setFundAmount(e.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
          />
          <button
            type="button"
            onClick={handleFund}
            disabled={busy}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-slate-800 px-3 py-2 text-xs font-medium text-cyan-300 ring-1 ring-slate-700 hover:bg-slate-700"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Fund ({tokenSymbol})
          </button>
        </div>

        <div className="flex items-center gap-2">
          <input
            type="number"
            min="1"
            value={surplusAmount}
            onChange={(e) => setSurplusAmount(e.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
          />
          <button
            type="button"
            onClick={handleWithdrawSurplus}
            disabled={busy}
            className="shrink-0 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20"
          >
            Withdraw Surplus
          </button>
        </div>

        <div className="flex items-center gap-2">
          <input
            placeholder="Tax Authority G..."
            value={taxRecipient}
            onChange={(e) => setTaxRecipient(e.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white"
          />
          <input
            type="number"
            min="1"
            value={taxAmount}
            onChange={(e) => setTaxAmount(e.target.value)}
            className="w-24 rounded-lg border border-slate-700 bg-slate-950 px-2 py-2 text-sm text-white"
          />
          <button
            type="button"
            onClick={handleRemitTax}
            disabled={busy}
            className="shrink-0 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-300 hover:bg-amber-500/20"
          >
            Remit Tax
          </button>
        </div>
      </div>

      <div className="grid gap-8 lg:grid-cols-3">
        <form
          onSubmit={handleCreateStream}
          className="space-y-4 rounded-xl border border-slate-800 bg-slate-900/60 p-6 lg:col-span-1"
        >
          <h2 className="text-base font-semibold text-white">New Payroll Stream</h2>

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
              <label className="block text-xs text-slate-300">
                Monthly Salary ({tokenSymbol})
              </label>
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
          {streams.map((s) => {
            const canReconcile = mode === "sandbox" || nowSec >= s.end_time;
            return (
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
                    Allocation: {formatTokenAmount(s.total_allocation, tokenSymbol, 2)} · Withdrawn:{" "}
                    {formatTokenAmount(s.net_withdrawn, tokenSymbol, 2)} · Tax:{" "}
                    {s.withholding_bps / 100}%
                  </div>
                </div>
                {s.status === "Active" && (
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => handleReconcile(s.id)}
                      disabled={busy || !canReconcile}
                      title={
                        canReconcile
                          ? "Reconcile period"
                          : "Period has not ended yet"
                      }
                      className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-xs text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-40"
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
            );
          })}
        </div>
      </div>
    </div>
  );
}
