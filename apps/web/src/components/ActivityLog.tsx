import { formatTokenAmount } from "@chronopay/sdk";
import { ArrowDownToLine } from "lucide-react";
import type { ChainEvent, Withdrawal } from "../lib/api.ts";

interface ActivityLogProps {
  withdrawals: Withdrawal[];
  events: ChainEvent[];
  tokenSymbol: string;
}

export function ActivityLog({
  withdrawals,
  events,
  tokenSymbol,
}: ActivityLogProps) {
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="rounded-xl border border-slate-800 bg-slate-900/60">
        <div className="border-b border-slate-800 px-5 py-3.5">
          <h3 className="text-sm font-semibold text-white">EWA Withdrawal Ledger</h3>
        </div>
        <div className="divide-y divide-slate-800/80">
          {withdrawals.length === 0 ? (
            <div className="p-6 text-xs text-slate-400">No EWA withdrawals yet.</div>
          ) : (
            withdrawals.map((w) => (
              <div key={w.id} className="px-5 py-3.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-cyan-300">
                    <ArrowDownToLine className="h-3.5 w-3.5" />
                    Stream #{w.stream_id}
                  </span>
                  <span className="font-semibold text-white">
                    {formatTokenAmount(w.payout, tokenSymbol, 4)}
                  </span>
                </div>
                <div className="mt-1 font-mono text-[11px] text-slate-400">
                  tx: {w.tx_hash.slice(0, 24)}... ({w.mode})
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      <div className="rounded-xl border border-slate-800 bg-slate-900/60">
        <div className="border-b border-slate-800 px-5 py-3.5">
          <h3 className="text-sm font-semibold text-white">Indexed Soroban Events</h3>
        </div>
        <div className="max-h-96 divide-y divide-slate-800/80 overflow-y-auto">
          {events.length === 0 ? (
            <div className="p-6 text-xs text-slate-400">No indexed events yet.</div>
          ) : (
            events.map((ev) => (
              <div key={ev.id} className="px-5 py-3 text-xs">
                <div className="flex items-center justify-between">
                  <code className="rounded bg-slate-800 px-2 py-0.5 text-cyan-300">
                    {ev.event_type}
                  </code>
                  <span className="text-slate-500">Ledger #{ev.ledger}</span>
                </div>
                <pre className="mt-1.5 overflow-x-auto text-[11px] text-slate-400">
                  {ev.payload_json}
                </pre>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
