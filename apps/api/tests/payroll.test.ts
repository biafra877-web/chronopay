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
});
