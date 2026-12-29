import { Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";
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

  it("enforces tax solvency in sandbox surplus/remit-tax and freezes cancelled stream compliance accrual", async () => {
    srv = await buildServer({ dbPath: ":memory:" });
    const { app } = srv;

    const listRes = await app.inject({ method: "GET", url: "/api/streams" });
    const { streams } = listRes.json();
    const targetId = streams[0].id;

    // Cancel stream mid-period
    const cancelRes = await app.inject({
      method: "POST",
      url: `/api/streams/${targetId}/cancel`,
      payload: {},
    });
    expect(cancelRes.statusCode).toBe(200);
    const cancelled = cancelRes.json().stream;
    expect(cancelled.status).toBe("Cancelled");
    expect(cancelled.cancelled_at).toBeGreaterThan(0);

    // Compliance export should freeze gross accrual <= total_allocation and match cancelled_at
    const compRes = await app.inject({
      method: "GET",
      url: "/api/compliance/export?format=json",
    });
    expect(compRes.statusCode).toBe(200);
    const rec = compRes.json().records.find((r: { streamId: number }) => r.streamId === targetId);
    expect(BigInt(rec.grossAccruedStroops)).toBeLessThan(BigInt(cancelled.total_allocation));

    // Trying to withdraw more than deposited - reserved - tax_withheld must fail
    const empRes = await app.inject({ method: "GET", url: "/api/employers" });
    const emp = empRes.json().employers[0];
    const free = BigInt(emp.deposited) - BigInt(emp.reserved) - BigInt(emp.tax_withheld);
    const badSurplus = await app.inject({
      method: "POST",
      url: `/api/employers/${emp.id}/withdraw-surplus`,
      payload: { amountStroops: (free + 1n).toString() },
    });
    expect(badSurplus.statusCode).toBe(400);

    // Remitting tax reduces deposited & tax_withheld
    const remitRes = await app.inject({
      method: "POST",
      url: `/api/employers/${emp.id}/remit-tax`,
      payload: {
        recipient: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
        amountStroops: emp.tax_withheld,
      },
    });
    expect(remitRes.statusCode).toBe(200);
    expect(remitRes.json().employer.tax_withheld).toBe("0");
  });

  it("enforces wallet challenge-response auth when authRequired is true and validates /api/tx/*", async () => {
    srv = await buildServer({
      dbPath: ":memory:",
      authRequired: true,
      payrollTreasuryContractId: "CBKJ6MTSSLPUWK5LGJDEJOYSA7U5U4HJLCEEZAXI323VTXDZLSC3HUP5",
      seedDemo: true,
    });
    const { app } = srv;

    // Unauthenticated mutation is rejected with 401
    const unauth = await app.inject({
      method: "POST",
      url: "/api/employers/1/fund",
      payload: { amountStroops: "10000000" },
    });
    expect(unauth.statusCode).toBe(401);

    // Challenge + Ed25519 sign + verify
    const kp = Keypair.random();
    const chRes = await app.inject({
      method: "POST",
      url: "/api/auth/challenge",
      payload: { address: kp.publicKey() },
    });
    expect(chRes.statusCode).toBe(200);
    const { nonce, message } = chRes.json();
    const sig = Buffer.from(kp.sign(Buffer.from(message, "utf8"))).toString("base64");

    const verRes = await app.inject({
      method: "POST",
      url: "/api/auth/verify",
      payload: { address: kp.publicKey(), nonce, signatureBase64: sig },
    });
    expect(verRes.statusCode).toBe(200);
    const { token } = verRes.json();
    expect(token).toContain("chronopay.");

    // Authenticated owner can register their own employer, but cannot fund someone else's
    const regOk = await app.inject({
      method: "POST",
      url: "/api/employers",
      headers: { authorization: `Bearer ${token}` },
      payload: { owner: kp.publicKey(), name: "Authed Co", jurisdiction: "US" },
    });
    expect(regOk.statusCode).toBe(201);

    const fundForbidden = await app.inject({
      method: "POST",
      url: "/api/employers/1/fund",
      headers: { authorization: `Bearer ${token}` },
      payload: { amountStroops: "10000000" },
    });
    expect(fundForbidden.statusCode).toBe(403);

    // Unauthenticated compliance export & tx prepare must be rejected with 401
    const unauthCompliance = await app.inject({
      method: "GET",
      url: "/api/compliance/export?format=json",
    });
    expect(unauthCompliance.statusCode).toBe(401);

    const unauthPrepare = await app.inject({
      method: "POST",
      url: "/api/tx/prepare-withdraw",
      payload: { employee: kp.publicKey(), streamId: 1 },
    });
    expect(unauthPrepare.statusCode).toBe(401);

    // Zod validation on /api/tx/prepare-withdraw & /api/tx/submit (with auth)
    const badPrepare = await app.inject({
      method: "POST",
      url: "/api/tx/prepare-withdraw",
      headers: { authorization: `Bearer ${token}` },
      payload: { employee: "x", streamId: -1 },
    });
    expect(badPrepare.statusCode).toBe(400);

    const badSubmit = await app.inject({
      method: "POST",
      url: "/api/tx/submit",
      headers: { authorization: `Bearer ${token}` },
      payload: {},
    });
    expect(badSubmit.statusCode).toBe(400);
  });

  it("blocks sandbox mutations in live-only mode and preserves chain_employer_id, stream bps, and metadata", async () => {
    srv = await buildServer({
      dbPath: ":memory:",
      payrollTreasuryContractId: "CBKJ6MTSSLPUWK5LGJDEJOYSA7U5U4HJLCEEZAXI323VTXDZLSC3HUP5",
      employerRegistryContractId: "CBUL4IENEPPYGJNYXAH52BEM2V7FPTTTZSVB6URPBEI7JVQIOYBV4PDQ",
      seedDemo: false,
    });
    const { app, store, indexer } = srv;

    // 1. Sandbox mutations are disabled in live-only mode
    const blocked = await app.inject({
      method: "POST",
      url: "/api/employers",
      payload: {
        owner: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
        name: "Blocked",
        jurisdiction: "US",
      },
    });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error).toBe("sandbox_mutations_disabled_in_live_mode");

    // 2. pay:fund indexed BEFORE emp:new preserves chain_employer_id for emp:upd / emp:status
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

    store.savePendingStreamMetadata({
      employerAddress: employerAddr,
      employeeAddress: employeeAddr,
      employeeName: "Ada Lovelace",
      employeeCountry: "GB",
      withholdingBps: 2200,
      ewaCapBps: 7000,
    });

    indexer.ingestEvents([
      {
        id: "ev-fund-first",
        ledger: 200,
        contractId: "CBKJ6MTSSLPUWK5LGJDEJOYSA7U5U4HJLCEEZAXI323VTXDZLSC3HUP5",
        topic: [sym("pay"), sym("fund"), str(employerAddr)],
        value: mapVal([
          ["amount", nativeToScVal(9_000_000_000n, { type: "i128" })],
          ["new_deposited", nativeToScVal(9_000_000_000n, { type: "i128" })],
        ]),
      },
      {
        id: "ev-emp-new-second",
        ledger: 201,
        contractId: "CBUL4IENEPPYGJNYXAH52BEM2V7FPTTTZSVB6URPBEI7JVQIOYBV4PDQ",
        topic: [sym("emp"), sym("new"), u64(42n)],
        value: mapVal([
          ["owner", nativeToScVal(employerAddr, { type: "string" })],
          ["name", nativeToScVal("Analytical Engines Ltd", { type: "string" })],
          ["jurisdiction", nativeToScVal("UK", { type: "string" })],
        ]),
      },
      {
        id: "ev-emp-upd-42",
        ledger: 202,
        contractId: "CBUL4IENEPPYGJNYXAH52BEM2V7FPTTTZSVB6URPBEI7JVQIOYBV4PDQ",
        topic: [sym("emp"), sym("upd"), u64(42n)],
        value: mapVal([
          ["name", nativeToScVal("Analytical Engines PLC", { type: "string" })],
          ["jurisdiction", nativeToScVal("UK-LON", { type: "string" })],
        ]),
      },
      {
        id: "ev-emp-status-42",
        ledger: 203,
        contractId: "CBUL4IENEPPYGJNYXAH52BEM2V7FPTTTZSVB6URPBEI7JVQIOYBV4PDQ",
        topic: [sym("emp"), sym("status"), u64(42n)],
        value: mapVal([["active", nativeToScVal(false, { type: "bool" })]]),
      },
      {
        id: "ev-stream-with-bps",
        ledger: 204,
        contractId: "CBKJ6MTSSLPUWK5LGJDEJOYSA7U5U4HJLCEEZAXI323VTXDZLSC3HUP5",
        topic: [sym("pay"), sym("stream"), u64(7n)],
        value: mapVal([
          ["employer", nativeToScVal(employerAddr, { type: "string" })],
          ["employee", nativeToScVal(employeeAddr, { type: "string" })],
          ["rate_per_second", nativeToScVal(1_000n, { type: "i128" })],
          ["start_time", nativeToScVal(1_700_000_000n, { type: "u64" })],
          ["end_time", nativeToScVal(1_700_001_000n, { type: "u64" })],
          ["withholding_bps", nativeToScVal(2500, { type: "u32" })],
          ["ewa_cap_bps", nativeToScVal(6500, { type: "u32" })],
          ["total_allocation", nativeToScVal(1_000_000n, { type: "i128" })],
        ]),
      },
    ]);

    const emp = store.getEmployerByChainId(42)!;
    expect(emp).toBeDefined();
    expect(emp.name).toBe("Analytical Engines PLC");
    expect(emp.jurisdiction).toBe("UK-LON");
    expect(emp.active).toBe(0);
    expect(emp.deposited).toBe("9000000000");

    const stream = store.getStream(7)!;
    expect(stream.employee_name).toBe("Ada Lovelace");
    expect(stream.employee_country).toBe("GB");
    expect(stream.withholding_bps).toBe(2500);
    expect(stream.ewa_cap_bps).toBe(6500);

    // 3. Concurrent pollOnce() calls coalesce cleanly
    const [p1, p2] = await Promise.all([indexer.pollOnce(), indexer.pollOnce()]);
    expect(p1).toBe(0);
    expect(p2).toBe(0);
  });

  it("supports SEP-10 web auth, health/ready/metrics probes, and rate limiting", async () => {
    const { Networks, TransactionBuilder } = await import("@stellar/stellar-sdk");
    srv = await buildServer({
      dbPath: ":memory:",
      seedDemo: true,
      authRequired: true,
      rateLimitMax: 10,
      rateLimitWindowMs: 60_000,
    });
    const { app } = srv;

    // 1. Health, readiness, and Prometheus metrics
    const health = await app.inject({ method: "GET", url: "/healthz" });
    expect(health.statusCode).toBe(200);
    expect(health.json().schemaVersion).toBeGreaterThanOrEqual(2);

    const ready = await app.inject({ method: "GET", url: "/readyz" });
    expect(ready.statusCode).toBe(200);
    expect(ready.json().ready).toBe(true);

    const metrics = await app.inject({ method: "GET", url: "/metrics" });
    expect(metrics.statusCode).toBe(200);
    expect(metrics.body).toContain("chronopay_employers_total");

    // 2. SEP-10 challenge + sign + verify -> usable session token
    const clientKp = Keypair.random();
    const sep10Get = await app.inject({
      method: "GET",
      url: `/api/auth/sep10?account=${clientKp.publicKey()}`,
    });
    expect(sep10Get.statusCode).toBe(200);
    const { transaction } = sep10Get.json();

    const tx = TransactionBuilder.fromXDR(transaction, Networks.TESTNET);
    tx.sign(clientKp);

    const sep10Post = await app.inject({
      method: "POST",
      url: "/api/auth/sep10",
      payload: { transaction: tx.toXDR() },
    });
    expect(sep10Post.statusCode).toBe(200);
    const { token, address } = sep10Post.json();
    expect(address).toBe(clientKp.publicKey());
    expect(token).toContain("chronopay.");

    // Token works on authenticated route
    const comp = await app.inject({
      method: "GET",
      url: "/api/compliance/export?format=json",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(comp.statusCode).toBe(200);

    // 3. Rate limiter triggers 429 after rateLimitMax non-health requests
    let got429 = false;
    for (let i = 0; i < 12; i++) {
      const r = await app.inject({ method: "GET", url: "/api/employers" });
      if (r.statusCode === 429) {
        got429 = true;
        break;
      }
    }
    expect(got429).toBe(true);
  });

  it("supports sandbox yield deploy, auto-recall on EWA draw, recall, harvest, and XDR yield event projection", async () => {
    srv = await buildServer({ dbPath: ":memory:" });
    const { app, store, indexer } = srv;

    const empRes = await app.inject({ method: "GET", url: "/api/employers" });
    const emp = empRes.json().employers[0];
    const deposited = BigInt(emp.deposited);

    // 1. Deploy 90% of treasury to yield
    const deployAmt = (deposited * 9n) / 10n;
    const depRes = await app.inject({
      method: "POST",
      url: `/api/employers/${emp.id}/yield/deploy`,
      payload: { amountStroops: deployAmt.toString() },
    });
    expect(depRes.statusCode).toBe(200);
    expect(depRes.json().employer.yield_principal).toBe(deployAmt.toString());

    // 2. Harvest simulated yield
    const harvRes = await app.inject({
      method: "POST",
      url: `/api/employers/${emp.id}/yield/harvest`,
      payload: {},
    });
    expect(harvRes.statusCode).toBe(200);
    expect(BigInt(harvRes.json().harvested)).toBeGreaterThan(0n);

    // 3. Recall 10% of deployed yield
    const recallAmt = deployAmt / 10n;
    const recRes = await app.inject({
      method: "POST",
      url: `/api/employers/${emp.id}/yield/recall`,
      payload: { amountStroops: recallAmt.toString() },
    });
    expect(recRes.statusCode).toBe(200);
    expect(recRes.json().employer.yield_principal).toBe((deployAmt - recallAmt).toString());

    // 4. EWA withdrawal exceeding liquid balance auto-recalls from yield_principal
    const streamsRes = await app.inject({ method: "GET", url: "/api/streams" });
    const stream = streamsRes.json().streams[0];
    const beforeEmp = store.getEmployer(emp.id)!;
    const liquidBefore = BigInt(beforeEmp.deposited) - BigInt(beforeEmp.yield_principal);
    const drawAmt = BigInt(stream.accrual.withdrawableNet);
    if (drawAmt > liquidBefore) {
      const wRes = await app.inject({
        method: "POST",
        url: `/api/streams/${stream.id}/withdraw`,
        payload: { requestedNetStroops: drawAmt.toString() },
      });
      expect(wRes.statusCode).toBe(200);
      const afterEmp = store.getEmployer(emp.id)!;
      expect(BigInt(afterEmp.yield_principal)).toBeLessThan(BigInt(beforeEmp.yield_principal));
    }

    // 5. Project pay:ydep, pay:yrec, pay:yharv XDR events
    const sym = (s: string) => xdr.ScVal.scvSymbol(s).toXDR("base64");
    const mapVal = (entries: Array<[string, xdr.ScVal]>) =>
      xdr.ScVal.scvMap(
        entries.map(
          ([k, v]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val: v }),
        ),
      ).toXDR("base64");
    const str = (s: string) => nativeToScVal(s, { type: "string" }).toXDR("base64");
    const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" }).toXDR("base64");

    const inserted = indexer.ingestEvents([
      {
        id: "ev-ydep-1",
        ledger: 201,
        contractId: "C_YIELD_TEST",
        topic: [sym("pay"), sym("ydep"), str(emp.owner)],
        value: mapVal([
          ["employer", nativeToScVal(emp.owner, { type: "string" })],
          ["amount", nativeToScVal(500_000n, { type: "i128" })],
          ["yield_principal", nativeToScVal(500_000n, { type: "i128" })],
        ]),
      },
      {
        id: "ev-yharv-1",
        ledger: 202,
        contractId: "C_YIELD_TEST",
        topic: [sym("pay"), sym("yharv"), str(emp.owner)],
        value: mapVal([
          ["employer", nativeToScVal(emp.owner, { type: "string" })],
          ["amount", nativeToScVal(25_000n, { type: "i128" })],
        ]),
      },
    ]);
    expect(inserted).toBe(2);
    const updatedEmp = store.getEmployer(emp.id)!;
    expect(updatedEmp.yield_principal).toBe("500000");
    expect(BigInt(updatedEmp.yield_earned)).toBeGreaterThanOrEqual(25_000n);
    void i128;

    // 6. Anchor SEP-10/SEP-24 proxy route input validation
    const badInfo = await app.inject({ method: "GET", url: "/api/anchors/sep24/info" });
    expect(badInfo.statusCode).toBe(400);

    const badChallenge = await app.inject({
      method: "POST",
      url: "/api/anchors/sep10/challenge",
      payload: { anchorDomain: "x" },
    });
    expect(badChallenge.statusCode).toBe(400);

    const badTx = await app.inject({
      method: "GET",
      url: "/api/anchors/sep24/transaction?domain=testanchor.stellar.org&id=123",
    });
    expect(badTx.statusCode).toBe(400);
  });

  it("enforces SSRF protection on anchor routes and supports batch reconciliation", async () => {
    srv = await buildServer({ dbPath: ":memory:" });
    const { app } = srv;

    // 1. SSRF payloads rejected with 400
    for (const domain of ["127.0.0.1", "169.254.169.254", "localhost", "http://evil.local"]) {
      const tomlRes = await app.inject({
        method: "GET",
        url: `/api/anchors/toml?domain=${encodeURIComponent(domain)}`,
      });
      expect(tomlRes.statusCode).toBe(400);

      const infoRes = await app.inject({
        method: "GET",
        url: `/api/anchors/sep24/info?domain=${encodeURIComponent(domain)}`,
      });
      expect(infoRes.statusCode).toBe(400);

      const chRes = await app.inject({
        method: "POST",
        url: "/api/anchors/sep10/challenge",
        payload: { anchorDomain: domain, account: Keypair.random().publicKey() },
      });
      expect(chRes.statusCode).toBe(400);
    }

    // 2. Sandbox batch-reconcile reconciles multiple active streams in one call
    const listRes = await app.inject({ method: "GET", url: "/api/streams" });
    const activeIds = listRes
      .json()
      .streams.filter((s: { status: string }) => s.status === "Active")
      .map((s: { id: number }) => s.id);
    expect(activeIds.length).toBeGreaterThanOrEqual(2);

    const batchRes = await app.inject({
      method: "POST",
      url: "/api/streams/batch-reconcile",
      payload: { streamIds: activeIds, forceEnd: true },
    });
    expect(batchRes.statusCode).toBe(200);
    expect(batchRes.json().reconciledIds).toEqual(activeIds);
    expect(BigInt(batchRes.json().totalFinalNetPaidStroops)).toBeGreaterThan(0n);

    const empRes = await app.inject({ method: "GET", url: "/api/employers" });
    expect(empRes.json().employers[0].reserved).toBe("0");
    expect(BigInt(empRes.json().employers[0].tax_withheld)).toBeGreaterThan(0n);
  });

  it("validates batch Soroban prepare endpoints", async () => {
    srv = await buildServer({
      dbPath: ":memory:",
      payrollTreasuryContractId: "CBKJ6MTSSLPUWK5LGJDEJOYSA7U5U4HJLCEEZAXI323VTXDZLSC3HUP5",
    });
    const { app } = srv;
    const emp = Keypair.random().publicKey();

    const emptyCreate = await app.inject({
      method: "POST",
      url: "/api/tx/prepare-create-streams-batch",
      payload: { employer: emp, streams: [] },
    });
    expect(emptyCreate.statusCode).toBe(400);

    const emptyRec = await app.inject({
      method: "POST",
      url: "/api/tx/prepare-reconcile-streams-batch",
      payload: { caller: emp, streamIds: [] },
    });
    expect(emptyRec.statusCode).toBe(400);
  });
});
