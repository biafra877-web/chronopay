import { calculateAccrual, formatTokenAmount, STROOPS_PER_USDC } from "@chronopay/sdk";
import { ArrowDownToLine, CheckCircle2, Globe2, Zap } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type PayrollStream } from "../lib/api.ts";
import { signSorobanTransaction, type ConnectedWallet } from "../lib/wallet.ts";

interface EmployeePortalProps {
  streams: PayrollStream[];
  wallet: ConnectedWallet | null;
  mode: "soroban-rpc" | "sandbox";
  tokenSymbol: string;
  onWithdrawn: () => Promise<void>;
}

export function EmployeePortal({
  streams,
  wallet,
  mode,
  tokenSymbol,
  onWithdrawn,
}: EmployeePortalProps) {
  const [onlyMine, setOnlyMine] = useState(true);
  const myStreams = wallet
    ? streams.filter((s) => s.employee_address === wallet.address)
    : [];
  const visibleStreams =
    wallet && onlyMine && myStreams.length > 0 ? myStreams : streams;
  const activeStreams = visibleStreams.filter((s) => s.status === "Active");
  const [selectedId, setSelectedId] = useState<number>(
    activeStreams[0]?.id ?? visibleStreams[0]?.id ?? 1,
  );
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const [customUsdc, setCustomUsdc] = useState("");
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<{ text: string; type: "success" | "error" } | null>(null);
  const [anchorDomain, setAnchorDomain] = useState("testanchor.stellar.org");
  const [anchorInfo, setAnchorInfo] = useState<{
    transferServerSep24?: string;
    webAuthEndpoint?: string;
  } | null>(null);
  const [anchorJwt, setAnchorJwt] = useState("");
  const [anchorStatus, setAnchorStatus] = useState<string | null>(null);

  useEffect(() => {
    const timer = setInterval(() => {
      setNowSec(Math.floor(Date.now() / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const stream =
    visibleStreams.find((s) => s.id === selectedId) ??
    activeStreams[0] ??
    visibleStreams[0];

  if (!stream) {
    return (
      <div className="rounded-xl border border-dashed border-slate-800 p-10 text-center text-sm text-slate-400">
        No payroll streams available yet. Create one in the Employer Treasury tab.
      </div>
    );
  }

  const live = calculateAccrual(
    {
      ratePerSecond: BigInt(stream.rate_per_second),
      startTime: stream.start_time,
      endTime: stream.end_time,
      withholdingBps: stream.withholding_bps,
      ewaCapBps: stream.ewa_cap_bps,
      totalAllocation: BigInt(stream.total_allocation),
      netWithdrawn: BigInt(stream.net_withdrawn),
    },
    nowSec,
  );

  const handleWithdraw = async (useMax: boolean) => {
    setBusy(true);
    setReceipt(null);
    try {
      let requested: string | undefined;
      if (!useMax) {
        const num = Number(customUsdc);
        if (!Number.isFinite(num) || num <= 0) {
          throw new Error("Enter a valid withdrawal amount greater than 0.");
        }
        requested = String(Math.round(num * Number(STROOPS_PER_USDC)));
      }
      if (mode === "soroban-rpc") {
        if (!wallet || wallet.source === "demo") {
          throw new Error("Connect a Stellar wallet (Freighter, xBull, Lobstr, or Albedo) to sign live Soroban withdrawals.");
        }
        const { xdr, networkPassphrase } = await api.prepareWithdraw({
          employee: wallet.address,
          streamId: stream.id,
          requestedNetStroops: requested,
        });
        const signedXdr = await signSorobanTransaction(xdr, networkPassphrase, wallet.address, wallet.source);
        const res = await api.submitTx(signedXdr);
        setCustomUsdc("");
        setReceipt({
          text: `Soroban withdrawal ${res.status} | tx: ${res.hash.slice(0, 18)}...`,
          type: "success",
        });
      } else {
        const res = await api.withdrawEarned(stream.id, requested);
        setCustomUsdc("");
        setReceipt({
          text: `Settled ${formatTokenAmount(res.withdrawal.payout, tokenSymbol, 4)} to ${stream.employee_name} (fee: ${formatTokenAmount(res.withdrawal.fee, tokenSymbol, 4)}) | tx: ${res.withdrawal.tx_hash.slice(0, 18)}...`,
          type: "success",
        });
      }
      await onWithdrawn();
    } catch (e) {
      setReceipt({
        text: e instanceof Error ? e.message : "Withdrawal failed",
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-8 lg:grid-cols-3">
      <div className="space-y-3 lg:col-span-1">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-400">
            Global Remote Workers
          </h2>
          {wallet && (
            <button
              onClick={() => setOnlyMine((v) => !v)}
              className="rounded border border-slate-700 px-2 py-0.5 text-[11px] text-cyan-300 hover:bg-slate-800"
            >
              {onlyMine ? "My Streams" : "All Streams"}
            </button>
          )}
        </div>
        {visibleStreams.map((s) => (
          <button
            key={s.id}
            onClick={() => {
              setSelectedId(s.id);
              setReceipt(null);
            }}
            className={`w-full rounded-xl border p-4 text-left transition ${
              s.id === stream.id
                ? "border-cyan-500/60 bg-cyan-500/10"
                : "border-slate-800 bg-slate-900/60 hover:border-slate-700"
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="font-semibold text-white">{s.employee_name}</span>
              <span className="inline-flex items-center gap-1 rounded bg-slate-800 px-2 py-0.5 text-xs text-slate-300">
                <Globe2 className="h-3 w-3 text-cyan-400" />
                {s.employee_country}
              </span>
            </div>
            <div className="mt-1 flex items-center justify-between text-xs text-slate-400">
              <span>{s.status}</span>
              <span>EWA Cap {s.ewa_cap_bps / 100}%</span>
            </div>
          </button>
        ))}
      </div>

      <div className="space-y-6 rounded-xl border border-slate-800 bg-slate-900/60 p-6 lg:col-span-2">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-4">
          <div>
            <h2 className="text-lg font-semibold text-white">
              {stream.employee_name} ({stream.employee_country})
            </h2>
            <p className="font-mono text-xs text-slate-400">{stream.employee_address}</p>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-cyan-500/15 px-3 py-1 text-xs font-medium text-cyan-300">
            <Zap className="h-3.5 w-3.5" />
            Streaming {formatTokenAmount(BigInt(stream.rate_per_second) * 3600n, tokenSymbol, 4)} / hr
          </span>
        </div>

        <div className="rounded-xl border border-cyan-500/30 bg-slate-950 p-6">
          <div className="text-xs font-medium uppercase tracking-wider text-cyan-400">
            Available Earned Wages Right Now (EWA Cap {stream.ewa_cap_bps / 100}%)
          </div>
          <div className="mt-2 font-mono text-4xl font-bold tracking-tight text-white">
            {formatTokenAmount(live.withdrawableNet, tokenSymbol, 5)}
            <span className="ml-2 text-base font-normal text-slate-400">{tokenSymbol}</span>
          </div>
          <p className="mt-1 text-xs text-slate-400">
            Updates live every second · 0% payday loan interest · ~5s Stellar settlement
          </p>
        </div>

        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3.5">
            <div className="text-xs text-slate-400">Gross Accrued</div>
            <div className="mt-1 font-semibold text-white">
              {formatTokenAmount(live.grossAccrued, tokenSymbol, 2)}
            </div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3.5">
            <div className="text-xs text-slate-400">
              Tax Withheld ({stream.withholding_bps / 100}%)
            </div>
            <div className="mt-1 font-semibold text-amber-300">
              {formatTokenAmount(live.taxAccrued, tokenSymbol, 2)}
            </div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3.5">
            <div className="text-xs text-slate-400">Net Accrued</div>
            <div className="mt-1 font-semibold text-emerald-300">
              {formatTokenAmount(live.netAccrued, tokenSymbol, 2)}
            </div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3.5">
            <div className="text-xs text-slate-400">Already Withdrawn</div>
            <div className="mt-1 font-semibold text-slate-200">
              {formatTokenAmount(stream.net_withdrawn, tokenSymbol, 2)}
            </div>
          </div>
        </div>

        {stream.status === "Active" && (
          <div className="flex flex-col gap-3 sm:flex-row">
            <input
              type="number"
              step="0.01"
              min="0.01"
              placeholder={`Custom ${tokenSymbol} amount (optional)`}
              value={customUsdc}
              onChange={(e) => setCustomUsdc(e.target.value)}
              className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white"
            />
            {customUsdc.trim() && (
              <button
                onClick={() => handleWithdraw(false)}
                disabled={busy}
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-slate-800 px-4 py-2.5 text-sm font-semibold text-white ring-1 ring-slate-700 hover:bg-slate-700 disabled:opacity-50"
              >
                Withdraw Custom
              </button>
            )}
            <button
              onClick={() => handleWithdraw(true)}
              disabled={busy || live.withdrawableNet <= 0n}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-cyan-500 px-5 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-cyan-400 disabled:opacity-40"
            >
              <ArrowDownToLine className="h-4 w-4" />
              Withdraw Max Available
            </button>
          </div>
        )}

        {receipt && (
          <div
            className={`flex items-start gap-2 rounded-lg border p-3 text-xs ${
              receipt.type === "error"
                ? "border-rose-500/30 bg-rose-500/10 text-rose-300"
                : "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
            }`}
          >
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="break-all">{receipt.text}</span>
          </div>
        )}
      </div>

      <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/50 p-5">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-white">
              SEP-24 Anchor Fiat Off-Ramp
            </h3>
            <p className="text-xs text-slate-400">
              Discover a Stellar anchor&apos;s `stellar.toml` and launch an interactive fiat cash-out.
            </p>
          </div>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            type="text"
            value={anchorDomain}
            onChange={(e) => setAnchorDomain(e.target.value)}
            placeholder="testanchor.stellar.org"
            className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
          />
          <button
            type="button"
            onClick={async () => {
              try {
                setAnchorStatus(null);
                const info = await api.discoverAnchorToml(anchorDomain);
                setAnchorInfo(info);
                setAnchorStatus(
                  info.transferServerSep24
                    ? `Discovered SEP-24 server: ${info.transferServerSep24}`
                    : "Anchor found, but no TRANSFER_SERVER_SEP0024 advertised.",
                );
              } catch (err) {
                setAnchorStatus(err instanceof Error ? err.message : "Anchor discovery failed");
              }
            }}
            className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700"
          >
            Discover Anchor
          </button>
        </div>
        {anchorInfo?.transferServerSep24 && (
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              type="text"
              value={anchorJwt}
              onChange={(e) => setAnchorJwt(e.target.value)}
              placeholder="Anchor SEP-10 JWT (Bearer token)"
              className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
            />
            <button
              type="button"
              disabled={!anchorJwt.trim()}
              onClick={async () => {
                try {
                  const res = await api.initiateSep24Withdraw({
                    anchorDomain,
                    assetCode: tokenSymbol,
                    account: wallet?.address ?? stream.employee_address,
                    jwtToken: anchorJwt.trim(),
                  });
                  setAnchorStatus(`Interactive off-ramp ready (id: ${res.id}): ${res.url}`);
                  window.open(res.url, "_blank", "noopener,noreferrer");
                } catch (err) {
                  setAnchorStatus(err instanceof Error ? err.message : "SEP-24 withdraw failed");
                }
              }}
              className="rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-40"
            >
              Launch Off-Ramp
            </button>
          </div>
        )}
        {anchorStatus && (
          <p className="break-all text-xs text-slate-300">{anchorStatus}</p>
        )}
      </div>
    </div>
  );
}
