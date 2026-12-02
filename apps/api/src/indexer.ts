import { scValToNative, xdr } from "@stellar/stellar-sdk";
import type { AppConfig } from "./config.js";
import type { PayrollStore } from "./db.js";

export interface IndexerStatus {
  mode: "soroban-rpc" | "sandbox";
  running: boolean;
  lastLedger: number;
  treasuryContractId: string;
  lastPollAt: number | null;
  lastError: string | null;
}

export interface RawSorobanEvent {
  id?: string;
  ledger: number;
  contractId: string;
  topic?: string[];
  value?: unknown;
  txHash?: string;
  ledgerClosedAt?: string;
}

export interface DecodedSorobanEvent {
  ledger: number;
  contractId: string;
  eventType: string;
  topics: string[];
  payload: unknown;
}

function tryDecodeScValBase64(item: unknown): unknown {
  if (typeof item !== "string") return item;
  try {
    return scValToNative(xdr.ScVal.fromXDR(item, "base64"));
  } catch {
    return item;
  }
}

export function normalizeForJson(val: unknown): unknown {
  if (typeof val === "bigint") return val.toString();
  if (val instanceof Uint8Array) return Buffer.from(val).toString("hex");
  if (Array.isArray(val)) return val.map(normalizeForJson);
  if (val && typeof val === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = normalizeForJson(v);
    }
    return out;
  }
  return val;
}

export function decodeSorobanEvent(ev: RawSorobanEvent): DecodedSorobanEvent {
  const decodedTopics = (ev.topic ?? []).map((t) =>
    String(normalizeForJson(tryDecodeScValBase64(t))),
  );
  const decodedValue = normalizeForJson(tryDecodeScValBase64(ev.value));
  return {
    ledger: ev.ledger,
    contractId: ev.contractId,
    eventType: decodedTopics.join(":") || "contract_event",
    topics: decodedTopics,
    payload: decodedValue,
  };
}

export function projectDecodedEvent(
  store: PayrollStore,
  decoded: DecodedSorobanEvent,
  meta: { txHash?: string; ledgerClosedAt?: string } = {},
): void {
  const p =
    decoded.payload && typeof decoded.payload === "object"
      ? (decoded.payload as Record<string, unknown>)
      : {};
  const ts = meta.ledgerClosedAt
    ? Math.floor(new Date(meta.ledgerClosedAt).getTime() / 1000) ||
      Math.floor(Date.now() / 1000)
    : Math.floor(Date.now() / 1000);
  const txHash = meta.txHash ?? "";
  const [ns, kind, topicId] = decoded.topics;

  if (ns === "emp") {
    const employerId = Number(topicId ?? p.employer_id ?? 0);
    if (kind === "new" && employerId > 0) {
      store.projectEmployerRegistered({
        employerId,
        owner: String(p.owner ?? ""),
        name: String(p.name ?? ""),
        jurisdiction: String(p.jurisdiction ?? "GLOBAL"),
        timestamp: ts,
      });
    } else if (kind === "upd" && employerId > 0) {
      store.projectEmployerUpdated({
        employerId,
        name: String(p.name ?? ""),
        jurisdiction: String(p.jurisdiction ?? "GLOBAL"),
      });
    } else if (kind === "status" && employerId > 0) {
      store.projectEmployerStatus({
        employerId,
        active: Boolean(p.active),
      });
    }
    return;
  }

  if (ns !== "pay") return;

  if (kind === "fund") {
    store.projectTreasuryFunded({
      employer: String(topicId ?? p.employer ?? ""),
      newDeposited: String(p.new_deposited ?? p.newDeposited ?? "0"),
      timestamp: ts,
    });
  } else if (kind === "surplus") {
    store.projectSurplusWithdrawn({
      employer: String(topicId ?? p.employer ?? ""),
      remainingDeposited: String(
        p.remaining_deposited ?? p.remainingDeposited ?? "0",
      ),
      timestamp: ts,
    });
  } else if (kind === "tax") {
    store.projectTaxRemitted({
      employer: String(topicId ?? p.employer ?? ""),
      amount: String(p.amount ?? "0"),
      remainingTaxWithheld: String(
        p.remaining_tax_withheld ?? p.remainingTaxWithheld ?? "0",
      ),
      timestamp: ts,
    });
  } else if (kind === "stream") {
    const streamId = Number(topicId ?? p.stream_id ?? p.streamId ?? 0);
    if (streamId > 0) {
      store.projectStreamCreated({
        streamId,
        employer: String(p.employer ?? ""),
        employee: String(p.employee ?? ""),
        ratePerSecond: String(p.rate_per_second ?? p.ratePerSecond ?? "0"),
        startTime: Number(p.start_time ?? p.startTime ?? ts),
        endTime: Number(p.end_time ?? p.endTime ?? ts + 30 * 86_400),
        totalAllocation: String(p.total_allocation ?? p.totalAllocation ?? "0"),
        timestamp: ts,
      });
    }
  } else if (kind === "draw") {
    const streamId = Number(topicId ?? p.stream_id ?? p.streamId ?? 0);
    if (streamId > 0) {
      store.projectWageWithdrawn({
        streamId,
        employee: String(p.employee ?? ""),
        requestedNet: String(p.requested_net ?? p.draw ?? "0"),
        payout: String(p.payout ?? "0"),
        fee: String(p.fee ?? "0"),
        totalNetWithdrawn: String(
          p.total_net_withdrawn ?? p.totalNetWithdrawn ?? p.payout ?? "0",
        ),
        txHash: txHash || String(p.txHash ?? ""),
        timestamp: ts,
      });
    }
  } else if (kind === "reconcile") {
    const streamId = Number(topicId ?? p.stream_id ?? p.streamId ?? 0);
    if (streamId > 0) {
      store.projectStreamReconciled({
        streamId,
        employee: String(p.employee ?? ""),
        finalNetPaid: String(p.final_net_paid ?? p.finalNetPaid ?? "0"),
        taxWithheld: String(p.tax_withheld ?? p.taxWithheld ?? "0"),
        txHash,
        timestamp: ts,
      });
    }
  } else if (kind === "cancel") {
    const streamId = Number(topicId ?? p.stream_id ?? p.streamId ?? 0);
    if (streamId > 0) {
      store.projectStreamCancelled({
        streamId,
        employee: String(p.employee ?? ""),
        finalNetPaid: String(p.final_net_paid ?? p.finalNetPaid ?? "0"),
        taxWithheld: String(p.tax_withheld ?? p.taxWithheld ?? "0"),
        txHash,
        timestamp: ts,
      });
    }
  }
}

export class SorobanIndexer {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private lastPollAt: number | null = null;
  private lastError: string | null = null;

  constructor(
    private readonly store: PayrollStore,
    private readonly config: AppConfig,
  ) {}

  private getContractIds(): string[] {
    return [
      this.config.payrollTreasuryContractId,
      this.config.employerRegistryContractId,
    ].filter(Boolean);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    if (this.getContractIds().length === 0) return;
    this.timer = setInterval(() => {
      void this.pollOnce();
    }, this.config.indexerPollMs);
    void this.pollOnce();
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  getStatus(): IndexerStatus {
    const cursor = Number(this.store.getIndexerCursor("last_ledger") ?? "0");
    return {
      mode: this.config.payrollTreasuryContractId ? "soroban-rpc" : "sandbox",
      running: this.running,
      lastLedger: cursor,
      treasuryContractId:
        this.config.payrollTreasuryContractId || "sandbox-local-treasury",
      lastPollAt: this.lastPollAt,
      lastError: this.lastError,
    };
  }

  recordLocalEvent(eventType: string, payload: unknown): void {
    const current = Number(this.store.getIndexerCursor("last_ledger") ?? "1000");
    const nextLedger = current + 1;
    this.store.setIndexerCursor("last_ledger", String(nextLedger));
    this.store.insertChainEvent({
      ledger: nextLedger,
      contractId:
        this.config.payrollTreasuryContractId || "CA_SANDBOX_PAYROLL_TREASURY",
      eventType,
      payload,
    });
  }

  private async fetchLatestLedger(): Promise<number> {
    const res = await fetch(this.config.sorobanRpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getLatestLedger",
      }),
    });
    if (!res.ok) throw new Error(`Soroban RPC HTTP ${res.status}`);
    const json = (await res.json()) as {
      result?: { sequence?: number };
      error?: { message?: string };
    };
    if (json.error) throw new Error(json.error.message ?? "getLatestLedger error");
    return Number(json.result?.sequence ?? 1);
  }

  ingestEvents(events: RawSorobanEvent[]): number {
    let insertedCount = 0;
    this.store.transaction(() => {
      for (let i = 0; i < events.length; i++) {
        const rawEv = events[i];
        const decoded = decodeSorobanEvent(rawEv);
        const eventId =
          rawEv.id ??
          `${rawEv.ledger}:${rawEv.contractId}:${decoded.eventType}:${i}`;
        const { inserted } = this.store.insertChainEvent({
          eventId,
          ledger: decoded.ledger,
          contractId: decoded.contractId,
          eventType: decoded.eventType,
          payload: decoded.payload,
        });
        if (inserted) {
          insertedCount++;
          projectDecodedEvent(this.store, decoded, {
            txHash: rawEv.txHash,
            ledgerClosedAt: rawEv.ledgerClosedAt,
          });
        }
      }
    });
    return insertedCount;
  }

  async pollOnce(): Promise<number> {
    const contractIds = this.getContractIds();
    if (contractIds.length === 0) return 0;
    this.lastPollAt = Math.floor(Date.now() / 1000);
    let lastLedger = Number(this.store.getIndexerCursor("last_ledger") ?? "0");

    try {
      if (lastLedger <= 0) {
        const latest = await this.fetchLatestLedger();
        lastLedger = Math.max(1, latest - 1000);
      }

      let cursor: string | undefined;
      let totalInserted = 0;
      let latestLedger = lastLedger;

      for (let page = 0; page < 20; page++) {
        const pagination: { limit: number; cursor?: string } = { limit: 100 };
        if (cursor) pagination.cursor = cursor;

        const params = cursor
          ? {
              filters: [{ type: "contract", contractIds }],
              pagination,
            }
          : {
              startLedger: lastLedger + 1,
              filters: [{ type: "contract", contractIds }],
              pagination,
            };

        const res = await fetch(this.config.sorobanRpcUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "getEvents",
            params,
          }),
        });
        if (!res.ok) throw new Error(`Soroban RPC HTTP ${res.status}`);
        const json = (await res.json()) as {
          result?: {
            events?: RawSorobanEvent[];
            latestLedger?: number;
            cursor?: string;
          };
          error?: { message?: string };
        };
        if (json.error) {
          const msg = json.error.message ?? "Soroban RPC error";
          if (msg.toLowerCase().includes("startledger") || msg.toLowerCase().includes("ledger")) {
            const latest = await this.fetchLatestLedger();
            this.store.setIndexerCursor("last_ledger", String(Math.max(1, latest - 100)));
            this.lastError = null;
            return totalInserted;
          }
          throw new Error(msg);
        }

        const events = json.result?.events ?? [];
        if (events.length > 0) {
          totalInserted += this.ingestEvents(events);
        }
        if (json.result?.latestLedger && json.result.latestLedger > latestLedger) {
          latestLedger = json.result.latestLedger;
        }
        cursor = json.result?.cursor;
        if (!cursor || events.length < 100) {
          break;
        }
      }

      if (latestLedger > lastLedger) {
        this.store.setIndexerCursor("last_ledger", String(latestLedger));
      }
      this.lastError = null;
      return totalInserted;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      return 0;
    }
  }
}
