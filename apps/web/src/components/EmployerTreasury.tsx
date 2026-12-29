import { formatTokenAmount, STROOPS_PER_USDC } from "@chronopay/sdk";
import { Building2, CheckSquare, Edit3, PauseCircle, PlayCircle, Plus, RefreshCw, XCircle } from "lucide-react";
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
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error("Enter a valid positive amount greater than 0.");
  }
  return String(Math.round(n * Number(STROOPS_PER_USDC)));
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

  const [showEditEmployer, setShowEditEmployer] = useState(false);
  const [editName, setEditName] = useState("");
  const [editJurisdiction, setEditJurisdiction] = useState("");
  const [showAllStreams, setShowAllStreams] = useState(false);

  const [fundAmount, setFundAmount] = useState("5000");
  const [surplusAmount, setSurplusAmount] = useState("100");
  const [taxAmount, setTaxAmount] = useState("50");
  const [taxRecipient, setTaxRecipient] = useState("");
  const [yieldAmount, setYieldAmount] = useState("1000");

  const [empName, setEmpName] = useState("");
  const [country, setCountry] = useState("BR");
  const [empAddr, setEmpAddr] = useState("GEMPLOYEE4CHRONOPAYNEWXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX");
  const [monthlyUsdc, setMonthlyUsdc] = useState("3000");
  const [periodDays, setPeriodDays] = useState("30");
  const [taxPct, setTaxPct] = useState("15");
  const [ewaCapPct, setEwaCapPct] = useState("80");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; type: "success" | "error" } | null>(null);

  const requireFreighterAddress = (): string => {
    if (!wallet || wallet.source === "demo") {
      throw new Error("Connect a Stellar wallet (Freighter, xBull, Lobstr, or Albedo) to sign live Soroban transactions.");
    }
    return wallet.address;
  };

  const signAndSubmit = async (
    prepareFn: () => Promise<{ xdr: string; networkPassphrase: string }>,
  ) => {
    const { xdr, networkPassphrase } = await prepareFn();
    const signedXdr = await signSorobanTransaction(
      xdr,
      networkPassphrase,
      wallet?.address,
      wallet?.source,
    );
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
        setMsg({
          text: `Employer registered on-chain (${res.status}): ${res.hash.slice(0, 16)}...`,
          type: "success",
        });
      } else {
        const owner = wallet?.address ?? `GEMPLOYER${Date.now()}XXXXXXXXXXXXXXXXXXXXXXXXXXXX`;
        const res = await api.registerEmployer({
          owner,
          name: regName,
          jurisdiction: regJurisdiction,
        });
        setSelectedEmpId(res.employer.id);
        setMsg({ text: `Registered employer ${res.employer.name}`, type: "success" });
      }
      setRegName("");
      setShowRegister(false);
      await onChanged();
    } catch (err) {
      setMsg({
        text: err instanceof Error ? err.message : "Failed to register employer",
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateEmployer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!employer) return;
    setBusy(true);
    setMsg(null);
    try {
      const owner = requireFreighterAddress();
      const chainId = employer.chain_employer_id ?? employer.id;
      const res = await signAndSubmit(() =>
        api.prepareUpdateEmployer({
          owner,
          employerId: chainId,
          name: editName,
          jurisdiction: editJurisdiction,
          metadataUri: "",
        }),
      );
      setShowEditEmployer(false);
      setMsg({
        text: `Employer updated on-chain (${res.status}): ${res.hash.slice(0, 16)}...`,
        type: "success",
      });
      await onChanged();
    } catch (err) {
      setMsg({
        text: err instanceof Error ? err.message : "Failed to update employer",
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleToggleEmployerStatus = async () => {
    if (!employer) return;
    setBusy(true);
    setMsg(null);
    try {
      const caller = requireFreighterAddress();
      const chainId = employer.chain_employer_id ?? employer.id;
      const nextActive = employer.active !== 1;
      const res = await signAndSubmit(() =>
        api.prepareSetEmployerStatus({
          caller,
          employerId: chainId,
          active: nextActive,
        }),
      );
      setMsg({
        text: `Employer ${nextActive ? "resumed" : "paused"} on-chain (${res.status}).`,
        type: "success",
      });
      await onChanged();
    } catch (err) {
      setMsg({
        text: err instanceof Error ? err.message : "Failed to change employer status",
        type: "error",
      });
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
        setMsg({
          text: `Treasury funded on-chain (${res.status}): ${res.hash.slice(0, 16)}...`,
          type: "success",
        });
      } else if (employer) {
        await api.fundEmployer(employer.id, stroops);
        setMsg({
          text: `Funded ${fundAmount} ${tokenSymbol} to ${employer.name}.`,
          type: "success",
        });
      }
      await onChanged();
    } catch (err) {
      setMsg({
        text: err instanceof Error ? err.message : "Failed to fund treasury",
        type: "error",
      });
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
        setMsg({
          text: `Surplus withdrawn on-chain (${res.status}): ${res.hash.slice(0, 16)}...`,
          type: "success",
        });
      } else if (employer) {
        await api.withdrawSurplus(employer.id, stroops);
        setMsg({
          text: `Withdrew ${surplusAmount} ${tokenSymbol} surplus.`,
          type: "success",
        });
      }
      await onChanged();
    } catch (err) {
      setMsg({
        text: err instanceof Error ? err.message : "Failed to withdraw surplus",
        type: "error",
      });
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
      const recipient =
        taxRecipient.trim() || employer?.owner || wallet?.address || "";
      if (!recipient) {
        throw new Error("Enter a tax authority Stellar address.");
      }
      if (mode === "soroban-rpc") {
        const addr = requireFreighterAddress();
        const res = await signAndSubmit(() =>
          api.prepareRemitTax({ employer: addr, recipient, amountStroops: stroops }),
        );
        setMsg({
          text: `Tax remitted on-chain (${res.status}): ${res.hash.slice(0, 16)}...`,
          type: "success",
        });
      } else if (employer) {
        await api.remitTax(employer.id, { recipient, amountStroops: stroops });
        setMsg({
          text: `Remitted ${taxAmount} ${tokenSymbol} withheld tax.`,
          type: "success",
        });
      }
      await onChanged();
    } catch (err) {
      setMsg({
        text: err instanceof Error ? err.message : "Failed to remit tax",
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDeployYield = async () => {
    if (!employer && mode === "sandbox") return;
    setBusy(true);
    setMsg(null);
    try {
      const stroops = toStroops(yieldAmount);
      if (mode === "soroban-rpc") {
        const addr = requireFreighterAddress();
        const res = await signAndSubmit(() =>
          api.prepareDeployYield({ employer: addr, amountStroops: stroops }),
        );
        setMsg({
          text: `Deployed ${yieldAmount} ${tokenSymbol} to yield vault (${res.status}): ${res.hash.slice(0, 16)}...`,
          type: "success",
        });
      } else if (employer) {
        await api.deployYield(employer.id, stroops);
        setMsg({
          text: `Deployed ${yieldAmount} ${tokenSymbol} into yield-bearing vault.`,
          type: "success",
        });
      }
      await onChanged();
    } catch (err) {
      setMsg({
        text: err instanceof Error ? err.message : "Failed to deploy to yield vault",
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRecallYield = async () => {
    if (!employer && mode === "sandbox") return;
    setBusy(true);
    setMsg(null);
    try {
      const stroops = toStroops(yieldAmount);
      if (mode === "soroban-rpc") {
        const addr = requireFreighterAddress();
        const res = await signAndSubmit(() =>
          api.prepareRecallYield({ employer: addr, amountStroops: stroops }),
        );
        setMsg({
          text: `Recalled ${yieldAmount} ${tokenSymbol} from yield vault (${res.status}): ${res.hash.slice(0, 16)}...`,
          type: "success",
        });
      } else if (employer) {
        await api.recallYield(employer.id, stroops);
        setMsg({
          text: `Recalled ${yieldAmount} ${tokenSymbol} back to liquid treasury.`,
          type: "success",
        });
      }
      await onChanged();
    } catch (err) {
      setMsg({
        text: err instanceof Error ? err.message : "Failed to recall from yield vault",
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleHarvestYield = async () => {
    if (!employer && mode === "sandbox") return;
    setBusy(true);
    setMsg(null);
    try {
      if (mode === "soroban-rpc") {
        const addr = requireFreighterAddress();
        const res = await signAndSubmit(() =>
          api.prepareHarvestYield({ employer: addr, recipient: addr }),
        );
        setMsg({
          text: `Harvested treasury yield (${res.status}): ${res.hash.slice(0, 16)}...`,
          type: "success",
        });
      } else if (employer) {
        const res = await api.harvestYield(employer.id);
        setMsg({
          text: `Harvested ${formatTokenAmount(res.harvested, tokenSymbol, 4)} yield to employer treasury.`,
          type: "success",
        });
      }
      await onChanged();
    } catch (err) {
      setMsg({
        text: err instanceof Error ? err.message : "Failed to harvest yield",
        type: "error",
      });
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
            employeeName: empName.trim() || undefined,
            employeeCountry: country.trim() || undefined,
            monthlyUsdc: Number(monthlyUsdc),
            periodDays: Number(periodDays),
            withholdingBps: Math.round(Number(taxPct) * 100),
            ewaCapBps: Math.round(Number(ewaCapPct) * 100),
          }),
        );
        setMsg({
          text: `Stream created on-chain (${res.status}): ${res.hash.slice(0, 16)}...`,
          type: "success",
        });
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
        setMsg({
          text: "Continuous payroll stream created & funds reserved.",
          type: "success",
        });
      }
      setEmpName("");
      await onChanged();
    } catch (err) {
      setMsg({
        text: err instanceof Error ? err.message : "Failed to create stream",
        type: "error",
      });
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
        setMsg({
          text: `Stream #${id} reconciled on-chain (${res.status}).`,
          type: "success",
        });
      } else {
        await api.reconcileStream(id, true);
        setMsg({ text: `Stream #${id} reconciled.`, type: "success" });
      }
      await onChanged();
    } catch (err) {
      setMsg({
        text: err instanceof Error ? err.message : "Failed to reconcile stream",
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleBatchReconcile = async (streamIds: number[]) => {
    if (streamIds.length === 0) return;
    setBusy(true);
    setMsg(null);
    try {
      if (mode === "soroban-rpc") {
        const caller = requireFreighterAddress();
        const res = await signAndSubmit(() =>
          api.prepareReconcileStreamsBatch({ caller, streamIds }),
        );
        setMsg({
          text: `Batch reconciled ${streamIds.length} streams on-chain (${res.status}): ${res.hash.slice(0, 16)}...`,
          type: "success",
        });
      } else {
        const res = await api.batchReconcileStreams(streamIds, true);
        setMsg({
          text: `Batch reconciled ${res.reconciledIds.length} streams.`,
          type: "success",
        });
      }
      await onChanged();
    } catch (err) {
      setMsg({
        text: err instanceof Error ? err.message : "Batch reconcile failed",
        type: "error",
      });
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
        setMsg({
          text: `Stream #${id} cancelled on-chain (${res.status}).`,
          type: "success",
        });
      } else {
        await api.cancelStream(id);
        setMsg({ text: `Stream #${id} cancelled.`, type: "success" });
      }
      await onChanged();
    } catch (err) {
      setMsg({
        text: err instanceof Error ? err.message : "Failed to cancel stream",
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const nowSec = Math.floor(Date.now() / 1000);
  const walletEmployer = wallet
    ? employers.find((e) => e.owner === wallet.address)
    : undefined;
  const kpiDeposited = employer
    ? employer.deposited
    : (stats?.totalDepositedStroops ?? "0");
  const kpiReserved = employer
    ? employer.reserved
    : (stats?.totalReservedStroops ?? "0");
  const kpiTaxWithheld = employer
    ? employer.tax_withheld
    : (stats?.totalTaxWithheldStroops ?? "0");
  const kpiSurplus = employer
    ? (
        BigInt(employer.deposited) -
        BigInt(employer.reserved) -
        BigInt(employer.tax_withheld)
      ).toString()
    : (stats?.totalSurplusStroops ?? "0");
  const displayedStreams =
    employer && !showAllStreams
      ? streams.filter(
          (s) => s.employer_id === employer.id || s.employer_address === employer.owner,
        )
      : streams;

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/60 p-4">
        <div className="flex items-center gap-3">
          <Building2 className="h-4 w-4 text-cyan-400" />
          <select
            aria-label="Active employer"
            value={employer?.id ?? ""}
            onChange={(e) => setSelectedEmpId(Number(e.target.value))}
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-white"
          >
            {employers.length === 0 ? (
              <option value="">No registered employers yet</option>
            ) : (
              employers.map((emp) => (
                <option key={emp.id} value={emp.id}>
                  #{emp.chain_employer_id ?? emp.id} {emp.name} ({emp.jurisdiction})
                  {emp.active === 0 ? " [Paused]" : ""}
                </option>
              ))
            )}
          </select>
          {employer && (
            <span
              className={`rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ${
                (employer.kyb_status ?? "Verified") === "Verified"
                  ? "bg-emerald-500/10 text-emerald-300 ring-emerald-500/30"
                  : "bg-amber-500/10 text-amber-300 ring-amber-500/30"
              }`}
            >
              KYB: {employer.kyb_status ?? "Verified"}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {mode === "soroban-rpc" && employer && (
            <>
              <button
                type="button"
                onClick={() => {
                  setEditName(employer.name);
                  setEditJurisdiction(employer.jurisdiction);
                  setShowEditEmployer((v) => !v);
                }}
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
              >
                <Edit3 className="h-3.5 w-3.5" />
                Edit
              </button>
              <button
                type="button"
                onClick={handleToggleEmployerStatus}
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-amber-300 hover:bg-slate-700"
              >
                {employer.active === 1 ? (
                  <>
                    <PauseCircle className="h-3.5 w-3.5" />
                    Pause
                  </>
                ) : (
                  <>
                    <PlayCircle className="h-3.5 w-3.5" />
                    Resume
                  </>
                )}
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => setShowRegister((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-cyan-300 hover:bg-slate-700"
          >
            <Plus className="h-3.5 w-3.5" />
            {showRegister ? "Hide Registration" : "Register Employer"}
          </button>
        </div>
      </div>

      {mode === "soroban-rpc" && wallet && wallet.source !== "demo" && (!walletEmployer || walletEmployer.active === 0) && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
          {!walletEmployer
            ? "Your connected wallet is not yet registered in the Employer Registry. Register your employer profile above before funding or creating streams."
            : "Your employer profile is currently paused in the Employer Registry. Resume it above before funding or creating streams."}
        </div>
      )}

      {msg && (
        <div
          className={`rounded-xl border px-4 py-3 text-xs ${
            msg.type === "error"
              ? "border-rose-500/30 bg-rose-500/10 text-rose-300"
              : "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
          }`}
        >
          {msg.text}
        </div>
      )}

      {showEditEmployer && employer && (
        <form
          onSubmit={handleUpdateEmployer}
          className="grid gap-3 rounded-xl border border-slate-700 bg-slate-900/60 p-5 sm:grid-cols-4"
        >
          <input
            required
            placeholder="Company Name"
            value={editName}
            onChange={(e) => setEditName(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white sm:col-span-2"
          />
          <input
            required
            placeholder="Jurisdiction"
            value={editJurisdiction}
            onChange={(e) => setEditJurisdiction(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
          />
          <button
            type="submit"
            disabled={busy}
            className="rounded-lg bg-slate-100 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-white disabled:opacity-50"
          >
            Save Changes
          </button>
        </form>
      )}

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
            {formatTokenAmount(kpiDeposited, tokenSymbol, 2)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
          <div className="text-xs text-slate-400">Reserved for Active Streams</div>
          <div className="mt-1 text-2xl font-semibold text-amber-300">
            {formatTokenAmount(kpiReserved, tokenSymbol, 2)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
          <div className="text-xs text-slate-400">Free Unallocated Surplus</div>
          <div className="mt-1 text-2xl font-semibold text-emerald-400">
            {formatTokenAmount(kpiSurplus, tokenSymbol, 2)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
          <div className="text-xs text-slate-400">Tax Withheld (Escrowed)</div>
          <div className="mt-1 text-2xl font-semibold text-cyan-300">
            {formatTokenAmount(kpiTaxWithheld, tokenSymbol, 2)}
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

      {employer && (
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h3 className="text-sm font-semibold text-white">
                Yield-Bearing Treasury (Blend / Vault Adapter)
              </h3>
              <p className="text-xs text-slate-400">
                Deploy idle reserved {tokenSymbol} to earn yield; payouts auto-recall liquidity just-in-time.
              </p>
            </div>
            <div className="flex flex-wrap gap-6 text-xs">
              <div>
                <div className="text-slate-400">Liquid Balance</div>
                <div className="font-mono font-semibold text-white">
                  {formatTokenAmount(
                    (
                      BigInt(employer.deposited) -
                      BigInt(employer.yield_principal ?? "0")
                    ).toString(),
                    tokenSymbol,
                    2,
                  )}
                </div>
              </div>
              <div>
                <div className="text-slate-400">Deployed in Yield</div>
                <div className="font-mono font-semibold text-cyan-300">
                  {formatTokenAmount(employer.yield_principal ?? "0", tokenSymbol, 2)}
                </div>
              </div>
              <div>
                <div className="text-slate-400">Harvested Yield</div>
                <div className="font-mono font-semibold text-emerald-300">
                  {formatTokenAmount(employer.yield_earned ?? "0", tokenSymbol, 4)}
                </div>
              </div>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <input
              type="number"
              min="1"
              value={yieldAmount}
              onChange={(e) => setYieldAmount(e.target.value)}
              className="w-40 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
            <button
              type="button"
              onClick={handleDeployYield}
              disabled={busy}
              className="rounded-lg bg-cyan-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
            >
              Deploy to Yield
            </button>
            <button
              type="button"
              onClick={handleRecallYield}
              disabled={busy || BigInt(employer.yield_principal ?? "0") <= 0n}
              className="rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-40"
            >
              Recall from Yield
            </button>
            <button
              type="button"
              onClick={handleHarvestYield}
              disabled={busy || BigInt(employer.yield_principal ?? "0") <= 0n}
              className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-40"
            >
              Harvest Yield
            </button>
          </div>
        </div>
      )}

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
        </form>

        <div className="space-y-3 lg:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-white">Payroll Streams</h2>
            <div className="flex items-center gap-2">
              {(() => {
                const batchIds = displayedStreams
                  .filter(
                    (s) =>
                      s.status === "Active" &&
                      (mode === "sandbox" || nowSec >= s.end_time),
                  )
                  .map((s) => s.id);
                if (batchIds.length < 2) return null;
                return (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleBatchReconcile(batchIds)}
                    className="rounded border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-40"
                  >
                    Batch Reconcile ({batchIds.length})
                  </button>
                );
              })()}
              {employer && (
                <button
                  type="button"
                  onClick={() => setShowAllStreams((v) => !v)}
                  className="rounded border border-slate-700 px-2.5 py-1 text-xs text-cyan-300 hover:bg-slate-800"
                >
                  {showAllStreams ? "Selected Employer Only" : "Show All Employers"}
                </button>
              )}
            </div>
          </div>
          {displayedStreams.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 p-6 text-center text-xs text-slate-400">
              No payroll streams for this employer yet.
            </div>
          ) : (
            displayedStreams.map((s) => {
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
          })
          )}
        </div>
      </div>
    </div>
  );
}
