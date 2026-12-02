import { nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it } from "vitest";
import { decodeSorobanEvent } from "../src/indexer.js";
import { buildServer, type BuiltServer } from "../src/server.js";

describe("ChronoPay API & XDR Indexer", () => {
  let srv: BuiltServer | null = null;

  afterEach(async () => {
    if (srv) {
      await srv.app.close();
      srv = null;
    }
  });

  it("supports stream creation, EWA withdrawal cap enforcement, reconciliation, and CSV/JSON compliance exports", async () => {
    srv = await buildServer({ dbPath: ":memory:" });
    const { app } = srv;

    // 1. Seeded streams exist and have positive withdrawable EWA
    const listRes = await app.inject({ method: "GET", url: "/api/streams" });
    expect(listRes.statusCode).toBe(200);
    const { streams } = listRes.json();
    expect(streams.length).toBe(3);
    expect(BigInt(streams[0].accrual.withdrawableNet)).toBeGreaterThan(0n);

    // 2. Exceeding EWA withdrawable cap is rejected with 400
    const targetId = streams[0].id;
    const tooMuch = (BigInt(streams[0].accrual.withdrawableNet) + 1_000_000n).toString();
    const badDraw = await app.inject({
      method: "POST",
      url: `/api/streams/${targetId}/withdraw`,
      payload: { requestedNetStroops: tooMuch },
    });
    expect(badDraw.statusCode).toBe(400);

    // 3. Valid EWA withdrawal succeeds
    const okDraw = await app.inject({
      method: "POST",
      url: `/api/streams/${targetId}/withdraw`,
      payload: { requestedNetStroops: "50000000" }, // $5 USDC
    });
    expect(okDraw.statusCode).toBe(200);
    expect(okDraw.json().withdrawal.requested_net).toBe("50000000");

    // 4. Reconcile stream at period end (forceEnd for test)
    const recRes = await app.inject({
      method: "POST",
      url: `/api/streams/${targetId}/reconcile`,
      payload: { forceEnd: true },
    });
    expect(recRes.statusCode).toBe(200);
    expect(recRes.json().stream.status).toBe("Reconciled");

    // 5. Compliance CSV & JSON exports
    const csvRes = await app.inject({
      method: "GET",
      url: "/api/compliance/export?format=csv",
    });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.headers["content-type"]).toContain("text/csv");
    expect(csvRes.body).toContain("stream_id,employer_name,jurisdiction");

    const jsonRes = await app.inject({
      method: "GET",
      url: "/api/compliance/export?format=json",
    });
    expect(jsonRes.statusCode).toBe(200);
    expect(jsonRes.json().summary.totalStreams).toBe(3);
  });

  it("decodes Soroban XDR ScVal contract events", () => {
    const t1 = xdr.ScVal.scvSymbol("pay").toXDR("base64");
    const t2 = xdr.ScVal.scvSymbol("draw").toXDR("base64");
    const t3 = nativeToScVal(1n, { type: "u64" }).toXDR("base64");
    const val = xdr.ScVal.scvMap([
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol("payout"),
        val: nativeToScVal(50_000_000n, { type: "i128" }),
      }),
    ]).toXDR("base64");

    const decoded = decodeSorobanEvent({
      ledger: 6021000,
      contractId: "CBKJ6MTSSLPUWK5LGJDEJOYSA7U5U4HJLCEEZAXI323VTXDZLSC3HUP5",
      topic: [t1, t2, t3],
      value: val,
    });
    expect(decoded.eventType).toBe("pay:draw:1");
    expect(decoded.payload).toEqual({ payout: "50000000" });
  });

  it("projects indexed Soroban events into core tables and deduplicates by event_id", async () => {
    srv = await buildServer({
      dbPath: ":memory:",
      payrollTreasuryContractId: "CBKJ6MTSSLPUWK5LGJDEJOYSA7U5U4HJLCEEZAXI323VTXDZLSC3HUP5",
      employerRegistryContractId: "CBUL4IENEPPYGJNYXAH52BEM2V7FPTTTZSVB6URPBEI7JVQIOYBV4PDQ",
    });

    const mapVal = (entries: Array<[string, xdr.ScVal]>) =>
      xdr.ScVal.scvMap(
        entries.map(
          ([k, v]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val: v }),
        ),
      ).toXDR("base64");

    const sym = (s: string) => xdr.ScVal.scvSymbol(s).toXDR("base64");
    const str = (s: string) => nativeToScVal(s, { type: "string" }).toXDR("base64");
    const u64 = (n: bigint) => nativeToScVal(n, { type: "u64" }).toXDR("base64");
    const employerAddr = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
    const employeeAddr = "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB6T5";

    const events = [
      {
        id: "ev-emp-new-1",
        ledger: 100,
        contractId: "CBUL4IENEPPYGJNYXAH52BEM2V7FPTTTZSVB6URPBEI7JVQIOYBV4PDQ",
        topic: [sym("emp"), sym("new"), u64(1n)],
        value: mapVal([
          ["owner", nativeToScVal(employerAddr, { type: "string" })],
          ["name", nativeToScVal("OnChain Corp", { type: "string" })],
          ["jurisdiction", nativeToScVal("US-NY", { type: "string" })],
        ]),
      },
      {
        id: "ev-pay-fund-1",
        ledger: 101,
        contractId: "CBKJ6MTSSLPUWK5LGJDEJOYSA7U5U4HJLCEEZAXI323VTXDZLSC3HUP5",
        topic: [sym("pay"), sym("fund"), str(employerAddr)],
        value: mapVal([
          ["amount", nativeToScVal(5_000_000_000n, { type: "i128" })],
          ["new_deposited", nativeToScVal(5_000_000_000n, { type: "i128" })],
        ]),
      },
      {
        id: "ev-pay-stream-1",
        ledger: 102,
        contractId: "CBKJ6MTSSLPUWK5LGJDEJOYSA7U5U4HJLCEEZAXI323VTXDZLSC3HUP5",
        topic: [sym("pay"), sym("stream"), u64(1n)],
        value: mapVal([
          ["employer", nativeToScVal(employerAddr, { type: "string" })],
          ["employee", nativeToScVal(employeeAddr, { type: "string" })],
          ["rate_per_second", nativeToScVal(1_000n, { type: "i128" })],
          ["start_time", nativeToScVal(1_700_000_000n, { type: "u64" })],
          ["end_time", nativeToScVal(1_700_001_000n, { type: "u64" })],
          ["total_allocation", nativeToScVal(1_000_000n, { type: "i128" })],
        ]),
      },
      {
        id: "ev-pay-draw-1",
        ledger: 103,
        contractId: "CBKJ6MTSSLPUWK5LGJDEJOYSA7U5U4HJLCEEZAXI323VTXDZLSC3HUP5",
        txHash: "abc123",
        topic: [sym("pay"), sym("draw"), u64(1n)],
        value: mapVal([
          ["employee", nativeToScVal(employeeAddr, { type: "string" })],
          ["requested_net", nativeToScVal(200_000n, { type: "i128" })],
          ["payout", nativeToScVal(199_000n, { type: "i128" })],
          ["fee", nativeToScVal(1_000n, { type: "i128" })],
          ["total_net_withdrawn", nativeToScVal(200_000n, { type: "i128" })],
        ]),
      },
      {
        id: "ev-pay-reconcile-1",
        ledger: 104,
        contractId: "CBKJ6MTSSLPUWK5LGJDEJOYSA7U5U4HJLCEEZAXI323VTXDZLSC3HUP5",
        txHash: "def456",
        topic: [sym("pay"), sym("reconcile"), u64(1n)],
        value: mapVal([
          ["employee", nativeToScVal(employeeAddr, { type: "string" })],
          ["final_net_paid", nativeToScVal(600_000n, { type: "i128" })],
          ["tax_withheld", nativeToScVal(200_000n, { type: "i128" })],
        ]),
      },
      {
        id: "ev-pay-surplus-1",
        ledger: 105,
        contractId: "CBKJ6MTSSLPUWK5LGJDEJOYSA7U5U4HJLCEEZAXI323VTXDZLSC3HUP5",
        topic: [sym("pay"), sym("surplus"), str(employerAddr)],
        value: mapVal([
          ["amount", nativeToScVal(1_000_000_000n, { type: "i128" })],
          ["remaining_deposited", nativeToScVal(3_999_200_000n, { type: "i128" })],
        ]),
      },
      {
        id: "ev-pay-tax-1",
        ledger: 106,
        contractId: "CBKJ6MTSSLPUWK5LGJDEJOYSA7U5U4HJLCEEZAXI323VTXDZLSC3HUP5",
        topic: [sym("pay"), sym("tax"), str(employerAddr)],
        value: mapVal([
          ["amount", nativeToScVal(200_000n, { type: "i128" })],
          ["remaining_tax_withheld", nativeToScVal(0n, { type: "i128" })],
        ]),
      },
    ];

    const insertedFirst = srv.indexer.ingestEvents(events);
    expect(insertedFirst).toBe(7);

    // Re-ingesting identical events must be deduplicated
    const insertedDup = srv.indexer.ingestEvents(events);
    expect(insertedDup).toBe(0);

    const emp = srv.store.getEmployerByOwner(employerAddr)!;
    expect(emp.name).toBe("OnChain Corp");
    expect(emp.reserved).toBe("0");
    expect(emp.tax_withheld).toBe("0");
    expect(emp.deposited).toBe("3999000000");

    const stream = srv.store.getStream(1)!;
    expect(stream.status).toBe("Reconciled");
    expect(stream.net_withdrawn).toBe("800000");

    expect(srv.store.listWithdrawals().length).toBe(1);
    expect(srv.store.listReconciliations().length).toBe(1);
  });
});
