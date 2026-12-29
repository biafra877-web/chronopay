import {
  Account,
  Contract,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import type { AppConfig } from "./config.js";
import type { PayrollStore } from "./db.js";

export interface IndexerStatus {
  mode: "soroban-rpc" | "sandbox";
  running: boolean;
  lastLedger: number;
  treasuryContractId: string;
  lastPollAt: number | null;
  lastError: string | null;
  errorCount: number;
  consecutiveErrors: number;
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
    } else if (kind === "kyb" && employerId > 0) {
      const rawStatus = p.kyb_status ?? p.kybStatus;
      const kybStatus = Array.isArray(rawStatus)
        ? String(rawStatus[0] ?? "Pending")
        : String(rawStatus ?? "Pending");
      store.projectEmployerKyb({
        employerId,
        kybStatus,
        kybHash: String(p.kyb_hash ?? p.kybHash ?? ""),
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
      const rawWithholding = p.withholding_bps ?? p.withholdingBps;
      const rawEwaCap = p.ewa_cap_bps ?? p.ewaCapBps;
      store.projectStreamCreated({
        streamId,
        employer: String(p.employer ?? ""),
        employee: String(p.employee ?? ""),
        ratePerSecond: String(p.rate_per_second ?? p.ratePerSecond ?? "0"),
        startTime: Number(p.start_time ?? p.startTime ?? ts),
        endTime: Number(p.end_time ?? p.endTime ?? ts + 30 * 86_400),
        totalAllocation: String(p.total_allocation ?? p.totalAllocation ?? "0"),
        withholdingBps:
          rawWithholding !== undefined ? Number(rawWithholding) : undefined,
        ewaCapBps: rawEwaCap !== undefined ? Number(rawEwaCap) : undefined,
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
  } else if (kind === "ydep") {
    store.projectYieldDeposited({
      employer: String(topicId ?? p.employer ?? ""),
      yieldPrincipal: String(p.yield_principal ?? p.yieldPrincipal ?? "0"),
      timestamp: ts,
    });
  } else if (kind === "yrec") {
    store.projectYieldRecalled({
      employer: String(topicId ?? p.employer ?? ""),
      yieldPrincipal: String(p.yield_principal ?? p.yieldPrincipal ?? "0"),
      timestamp: ts,
    });
  } else if (kind === "yharv") {
    store.projectYieldHarvested({
      employer: String(topicId ?? p.employer ?? ""),
      amount: String(p.amount ?? "0"),
      timestamp: ts,
    });
  }
}

export class SorobanIndexer {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private lastPollAt: number | null = null;
  private lastError: string | null = null;
  private errorCount = 0;
  private consecutiveErrors = 0;
  private activePoll: Promise<number> | null = null;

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
    void this.bootstrapAndPoll();
  }

  private async bootstrapAndPoll(): Promise<void> {
    const cursor = Number(this.store.getIndexerCursor("last_ledger") ?? "0");
    if (cursor <= 0) {
      await this.hydrateOnChainState();
    }
    await this.pollOnce();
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
      errorCount: this.errorCount,
      consecutiveErrors: this.consecutiveErrors,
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

  private async simulateContractRead(
    server: rpc.Server,
    contractId: string,
    method: string,
    args: xdr.ScVal[] = [],
  ): Promise<unknown> {
    const dummy = new Account(
      "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
      "0",
    );
    const contract = new Contract(contractId);
    const tx = new TransactionBuilder(dummy, {
      fee: "100",
      networkPassphrase: this.config.networkPassphrase,
    })
      .addOperation(contract.call(method, ...args))
      .setTimeout(30)
      .build();

    const sim = await server.simulateTransaction(tx);
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result?.retval) {
      throw new Error(`Simulation failed for ${method}`);
    }
    return normalizeForJson(scValToNative(sim.result.retval));
  }

  async hydrateOnChainState(): Promise<void> {
    const server = new rpc.Server(this.config.sorobanRpcUrl);
    const now = Math.floor(Date.now() / 1000);
    const employersSeen = new Set<string>();

    try {
      if (this.config.employerRegistryContractId) {
        const empCount = Number(
          await this.simulateContractRead(
            server,
            this.config.employerRegistryContractId,
            "employer_count",
          ),
        );
        for (let id = 1; id <= empCount; id++) {
          try {
            const emp = (await this.simulateContractRead(
              server,
              this.config.employerRegistryContractId,
              "get_employer",
              [nativeToScVal(BigInt(id), { type: "u64" })],
            )) as Record<string, unknown>;
            const owner = String(emp.owner ?? "");
            if (owner) {
              employersSeen.add(owner);
              this.store.projectEmployerRegistered({
                employerId: Number(emp.id ?? id),
                owner,
                name: String(emp.name ?? `Employer ${owner.slice(0, 8)}`),
                jurisdiction: String(emp.jurisdiction ?? "GLOBAL"),
                active: Boolean(emp.active ?? true),
                timestamp: Number(emp.created_at ?? now),
              });
            }
          } catch {
            // Skip missing employer record
          }
        }
      }

      if (this.config.payrollTreasuryContractId) {
        const streamCount = Number(
          await this.simulateContractRead(
            server,
            this.config.payrollTreasuryContractId,
            "stream_count",
          ),
        );
        for (let sid = 1; sid <= streamCount; sid++) {
          try {
            const s = (await this.simulateContractRead(
              server,
              this.config.payrollTreasuryContractId,
              "get_stream",
              [nativeToScVal(BigInt(sid), { type: "u64" })],
            )) as Record<string, unknown>;
            const employer = String(s.employer ?? "");
            if (employer) employersSeen.add(employer);
            const rawStatus = s.status;
            const statusStr = Array.isArray(rawStatus)
              ? String(rawStatus[0] ?? "Active")
              : String(rawStatus ?? "Active");
            const status =
              statusStr === "Reconciled" || statusStr === "Cancelled"
                ? statusStr
                : "Active";

            this.store.upsertHydratedStream({
              streamId: Number(s.id ?? sid),
              employer,
              employee: String(s.employee ?? ""),
              ratePerSecond: String(s.rate_per_second ?? "0"),
              startTime: Number(s.start_time ?? now),
              endTime: Number(s.end_time ?? now),
              withholdingBps: Number(s.withholding_bps ?? 1500),
              ewaCapBps: Number(s.ewa_cap_bps ?? 8000),
              totalAllocation: String(s.total_allocation ?? "0"),
              netWithdrawn: String(s.net_withdrawn ?? "0"),
              taxAccounted: String(s.tax_accounted ?? "0"),
              status,
              timestamp: Number(s.start_time ?? now),
            });
          } catch {
            // Skip missing stream record
          }
        }

        if (this.config.tokenContractId) {
          for (const employer of employersSeen) {
            try {
              const t = (await this.simulateContractRead(
                server,
                this.config.payrollTreasuryContractId,
                "get_treasury",
                [
                  nativeToScVal(employer, { type: "address" }),
                  nativeToScVal(this.config.tokenContractId, { type: "address" }),
                ],
              )) as Record<string, unknown>;
              this.store.upsertHydratedTreasury({
                employer,
                deposited: String(t.deposited ?? "0"),
                reserved: String(t.reserved ?? "0"),
                taxWithheld: String(t.tax_withheld ?? "0"),
                yieldPrincipal: String(t.yield_principal ?? "0"),
                timestamp: now,
              });
            } catch {
              // Skip treasury read error
            }
          }
        }
      }
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
    }
  }

  async pollOnce(): Promise<number> {
    if (this.activePoll) return this.activePoll;
    this.activePoll = this.runPollOnce().finally(() => {
      this.activePoll = null;
    });
    return this.activePoll;
  }

  private async runPollOnce(): Promise<number> {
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
      let maxIngestedLedger = lastLedger;
      let finishedPagination = false;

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
          for (const ev of events) {
            if (ev.ledger > maxIngestedLedger) {
              maxIngestedLedger = ev.ledger;
            }
          }
        }
        if (json.result?.latestLedger && json.result.latestLedger > latestLedger) {
          latestLedger = json.result.latestLedger;
        }
        cursor = json.result?.cursor;
        if (!cursor || events.length < 100) {
          finishedPagination = true;
          break;
        }
      }

      const nextCursor = finishedPagination ? latestLedger : maxIngestedLedger;
      if (nextCursor > lastLedger) {
        this.store.setIndexerCursor("last_ledger", String(nextCursor));
      }
      this.lastError = null;
      this.consecutiveErrors = 0;
      return totalInserted;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.errorCount += 1;
      this.consecutiveErrors += 1;
      return 0;
    }
  }
}
