import { useCallback, useEffect, useState } from "react";
import { Building2, Clock, FileSpreadsheet, Layers, Wallet } from "lucide-react";
import { ActivityLog } from "./components/ActivityLog.tsx";
import { ComplianceView } from "./components/ComplianceView.tsx";
import { EmployeePortal } from "./components/EmployeePortal.tsx";
import { EmployerTreasury } from "./components/EmployerTreasury.tsx";
import {
  api,
  getAuthToken,
  setAuthToken,
  type ChainEvent,
  type DashboardStats,
  type Employer,
  type PayrollStream,
  type Reconciliation,
  type Withdrawal,
} from "./lib/api.ts";
import {
  connectDemoWallet,
  connectStellarWallet,
  getWalletProviders,
  shortAddress,
  signAuthMessage,
  type ConnectedWallet,
  type WalletProvider,
} from "./lib/wallet.ts";

type Tab = "employee" | "employer" | "compliance" | "activity";

export default function App() {
  const [tab, setTab] = useState<Tab>("employee");
  const [wallet, setWallet] = useState<ConnectedWallet | null>(null);
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [employers, setEmployers] = useState<Employer[]>([]);
  const [streams, setStreams] = useState<PayrollStream[]>([]);
  const [withdrawals, setWithdrawals] = useState<Withdrawal[]>([]);
  const [reconciliations, setReconciliations] = useState<Reconciliation[]>([]);
  const [events, setEvents] = useState<ChainEvent[]>([]);
  const [error, setError] = useState<string | null>(null);

  const refreshAll = useCallback(async () => {
    try {
      const [s, e, st, w, r, ev] = await Promise.all([
        api.getStats(),
        api.getEmployers(),
        api.getStreams(),
        api.getWithdrawals(),
        api.getReconciliations(),
        api.getEvents(),
      ]);
      setStats(s);
      setEmployers(e.employers);
      setStreams(st.streams);
      setWithdrawals(w.withdrawals);
      setReconciliations(r.reconciliations);
      setEvents(ev.events);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reach ChronoPay API");
    }
  }, []);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  const [authedAddress, setAuthedAddress] = useState<string | null>(() =>
    getAuthToken() ? "cached" : null,
  );

  const [selectedProvider, setSelectedProvider] =
    useState<Exclude<WalletProvider, "demo">>("freighter");

  const authenticateWallet = async (address: string, provider: WalletProvider) => {
    if (provider !== "freighter") return;
    const ch = await api.authChallenge(address);
    const sig = await signAuthMessage(ch.message, address);
    const ver = await api.authVerify({
      address,
      nonce: ch.nonce,
      signatureBase64: sig,
    });
    setAuthToken(ver.token);
    setAuthedAddress(ver.address);
  };

  const handleConnect = async () => {
    try {
      setError(null);
      const connected = await connectStellarWallet(
        stats?.networkPassphrase,
        selectedProvider,
      );
      setWallet(connected);
      if (stats?.authRequired) {
        await authenticateWallet(connected.address, connected.source);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to connect ${selectedProvider} wallet`);
    }
  };

  const handleDisconnect = () => {
    setWallet(null);
    setAuthToken(null);
    setAuthedAddress(null);
  };

  const mode = stats?.indexer.mode ?? "sandbox";
  const tokenSymbol = stats?.tokenSymbol ?? "USDC";

  const nav: { id: Tab; label: string; icon: typeof Clock }[] = [
    { id: "employee", label: "Employee EWA Portal", icon: Clock },
    { id: "employer", label: "Employer Treasury", icon: Building2 },
    { id: "compliance", label: "Reconciliation & Compliance", icon: FileSpreadsheet },
    { id: "activity", label: "On-Chain Activity", icon: Layers },
  ];

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800/80 bg-slate-950/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-cyan-500/15 text-cyan-400 ring-1 ring-cyan-500/30">
              <Clock className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-lg font-semibold tracking-tight">ChronoPay</span>
                <span className="rounded-full bg-cyan-500/10 px-2 py-0.5 text-xs font-medium text-cyan-300 ring-1 ring-cyan-500/20">
                  Stellar / Soroban
                </span>
              </div>
              <p className="text-xs text-slate-400">
                Earned Wage Access (EWA) &amp; Continuous Global Payroll Streaming
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {stats && (
              <span className="hidden rounded-md border border-slate-800 bg-slate-900 px-2.5 py-1 text-xs text-slate-300 sm:inline-flex">
                Mode:{" "}
                <strong
                  className={`ml-1 ${mode === "soroban-rpc" ? "text-emerald-400" : "text-cyan-400"}`}
                >
                  {mode === "soroban-rpc" ? "Soroban Live" : "Sandbox"}
                </strong>
              </span>
            )}
            {wallet ? (
              <div className="inline-flex items-center gap-2">
                <span className="inline-flex items-center gap-2 rounded-lg bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-100 ring-1 ring-slate-700">
                  <Wallet className="h-4 w-4 text-cyan-400" />
                  {shortAddress(wallet.address)} ({wallet.source})
                </span>
                {stats?.authRequired && wallet.source !== "demo" && !authedAddress && (
                  <button
                    onClick={() => void authenticateWallet(wallet.address, wallet.source).catch((e) => setError(e instanceof Error ? e.message : "Auth failed"))}
                    className="rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-2 text-xs font-medium text-cyan-300 hover:bg-cyan-500/20"
                  >
                    Sign In
                  </button>
                )}
                <button
                  onClick={handleDisconnect}
                  className="rounded-lg border border-slate-700 px-2.5 py-2 text-xs text-slate-300 hover:bg-slate-800"
                >
                  Disconnect
                </button>
              </div>
            ) : (
              <div className="inline-flex items-center gap-2">
                <select
                  aria-label="Wallet provider"
                  value={selectedProvider}
                  onChange={(e) =>
                    setSelectedProvider(e.target.value as Exclude<WalletProvider, "demo">)
                  }
                  className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-xs text-slate-200"
                >
                  {getWalletProviders().map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
                <button
                  onClick={handleConnect}
                  className="inline-flex items-center gap-2 rounded-lg bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-100 ring-1 ring-slate-700 transition hover:bg-slate-700"
                >
                  <Wallet className="h-4 w-4 text-cyan-400" />
                  Connect Wallet
                </button>
                {mode === "sandbox" && (
                  <button
                    onClick={() => setWallet(connectDemoWallet())}
                    className="rounded-lg border border-slate-700 px-2.5 py-2 text-xs text-slate-300 hover:bg-slate-800"
                  >
                    Demo Wallet
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        <nav className="mx-auto flex max-w-7xl gap-1 overflow-x-auto px-6">
          {nav.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              className={`inline-flex items-center gap-2 whitespace-nowrap border-b-2 px-4 py-2.5 text-sm font-medium transition ${
                tab === id
                  ? "border-cyan-400 text-cyan-400"
                  : "border-transparent text-slate-400 hover:text-slate-200"
              }`}
            >
              <Icon className="h-4 w-4" />
              {label}
            </button>
          ))}
        </nav>
      </header>

      <main className="mx-auto max-w-7xl px-6 py-8">
        {error && (
          <div className="mb-6 rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-300">
            API connection notice: {error}
          </div>
        )}

        {tab === "employee" && (
          <EmployeePortal
            streams={streams}
            wallet={wallet}
            mode={mode}
            tokenSymbol={tokenSymbol}
            onWithdrawn={refreshAll}
          />
        )}

        {tab === "employer" && (
          <EmployerTreasury
            stats={stats}
            employers={employers}
            streams={streams}
            wallet={wallet}
            mode={mode}
            tokenSymbol={tokenSymbol}
            onChanged={refreshAll}
          />
        )}

        {tab === "compliance" && (
          <ComplianceView reconciliations={reconciliations} tokenSymbol={tokenSymbol} />
        )}

        {tab === "activity" && (
          <ActivityLog
            withdrawals={withdrawals}
            events={events}
            tokenSymbol={tokenSymbol}
          />
        )}
      </main>
    </div>
  );
}
