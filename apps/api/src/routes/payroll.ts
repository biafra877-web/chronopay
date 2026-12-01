import crypto from "node:crypto";
import {
  calculateAccrual,
  generateComplianceJson,
  generatePayrollCsv,
  monthlySalaryToRatePerSecond,
  type ComplianceExportRow,
} from "@chronopay/sdk";
import { buildWithdrawEarnedTx, submitSignedTx } from "@chronopay/sdk/soroban";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import type { PayrollStore, StreamRow } from "../db.js";
import type { SorobanIndexer } from "../indexer.js";

const FundSchema = z.object({
  amountStroops: z.string().regex(/^\d+$/),
});

const CreateStreamSchema = z.object({
  employerId: z.number().int().positive().default(1),
  employeeName: z.string().min(2).max(80),
  employeeCountry: z.string().min(2).max(10),
  employeeAddress: z.string().min(4),
  monthlyUsdc: z.number().positive().max(1_000_000),
  periodDays: z.number().int().min(1).max(90).default(30),
  withholdingBps: z.number().int().min(0).max(5000).default(1500),
  ewaCapBps: z.number().int().min(100).max(10000).default(8000),
  startOffsetSecs: z.number().int().default(0),
});

const WithdrawSchema = z.object({
  requestedNetStroops: z.string().regex(/^\d+$/).optional(),
});

function toAccrualJson(stream: StreamRow, nowSec: number) {
  const snap = calculateAccrual(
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
  return {
    elapsedSecs: snap.elapsed_secs ?? snap.elapsedSecs,
    grossAccrued: snap.grossAccrued.toString(),
    taxAccrued: snap.taxAccrued.toString(),
    netAccrued: snap.netAccrued.toString(),
    unlockedNet: snap.unlockedNet.toString(),
    withdrawableNet: snap.withdrawableNet.toString(),
  } as Record<string, unknown>;
}

function serializeAccrual(stream: StreamRow, nowSec: number) {
  const snap = calculateAccrual(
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
  return {
    elapsedSecs: snap.elapsedSecs,
    grossAccrued: snap.grossAccrued.toString(),
    taxAccrued: snap.taxAccrued.toString(),
    netAccrued: snap.netAccrued.toString(),
    unlockedNet: snap.unlockedNet.toString(),
    withdrawableNet: snap.withdrawableNet.toString(),
  };
}

export function registerPayrollRoutes(
  app: FastifyInstance,
  store: PayrollStore,
  indexer: SorobanIndexer,
  config: AppConfig,
): void {
  void toAccrualJson;

  app.get("/api/health", async () => ({
    status: "ok",
    protocol: "chronopay/v1",
    networkPassphrase: config.networkPassphrase,
    indexer: indexer.getStatus(),
  }));

  app.get("/api/stats", async () => {
    const now = Math.floor(Date.now() / 1000);
    const employers = store.listEmployers();
    const streams = store.listStreams();
    const withdrawals = store.listWithdrawals(1000);

    let totalDeposited = 0n;
    let totalReserved = 0n;
    let totalTaxWithheld = 0n;
    for (const e of employers) {
      totalDeposited += BigInt(e.deposited);
      totalReserved += BigInt(e.reserved);
      totalTaxWithheld += BigInt(e.tax_withheld);
    }

    let totalWithdrawn = 0n;
    let totalAvailableNow = 0n;
    let activeStreams = 0;

    for (const s of streams) {
      totalWithdrawn += BigInt(s.net_withdrawn);
      if (s.status === "Active") {
        activeStreams++;
        const acc = serializeAccrual(s, now);
        totalAvailableNow += BigInt(acc.withdrawableNet);
      }
    }

    return {
      activeStreams,
      totalStreams: streams.length,
      withdrawalCount: withdrawals.length,
      totalDepositedStroops: totalDeposited.toString(),
      totalReservedStroops: totalReserved.toString(),
      totalSurplusStroops: (totalDeposited - totalReserved).toString(),
      totalWithdrawnStroops: totalWithdrawn.toString(),
      totalAvailableNowStroops: totalAvailableNow.toString(),
      totalTaxWithheldStroops: totalTaxWithheld.toString(),
      networkPassphrase: config.networkPassphrase,
      indexer: indexer.getStatus(),
    };
  });

  app.get("/api/employers", async () => ({
    employers: store.listEmployers(),
  }));

  app.post("/api/employers/:id/fund", async (request, reply) => {
    const id = Number((request.params as { id: string }).id);
    const parsed = FundSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const amount = BigInt(parsed.data.amountStroops);
    if (amount <= 0n) return reply.code(400).send({ error: "amount must be > 0" });

    const existing = store.getEmployer(id);
    if (!existing) return reply.code(404).send({ error: "Employer not found" });

    const employer = store.fundEmployer(id, amount);
    indexer.recordLocalEvent("pay:fund", {
      employer: employer.owner,
      amount: amount.toString(),
      newDeposited: employer.deposited,
    });
    return { employer };
  });

  app.get("/api/streams", async () => {
    const now = Math.floor(Date.now() / 1000);
    const streams = store.listStreams().map((s) => ({
      ...s,
      accrual: serializeAccrual(s, now),
    }));
    return { streams };
  });

  app.get("/api/streams/:id/accrual", async (request, reply) => {
    const id = Number((request.params as { id: string }).id);
    const stream = store.getStream(id);
    if (!stream) return reply.code(404).send({ error: "Stream not found" });
    const now = Math.floor(Date.now() / 1000);
    return { streamId: id, timestamp: now, accrual: serializeAccrual(stream, now) };
  });

  app.post("/api/streams", async (request, reply) => {
    const parsed = CreateStreamSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const d = parsed.data;
    const employer = store.getEmployer(d.employerId);
    if (!employer) return reply.code(404).send({ error: "Employer not found" });

    const now = Math.floor(Date.now() / 1000);
    const startTime = now + d.startOffsetSecs;
    const duration = d.periodDays * 86_400;
    const endTime = startTime + duration;
    const rate = monthlySalaryToRatePerSecond(d.monthlyUsdc, d.periodDays);
    const totalAllocation = rate * BigInt(duration);

    const free = BigInt(employer.deposited) - BigInt(employer.reserved);
    if (totalAllocation > free) {
      return reply.code(400).send({
        error: "insufficient_treasury_surplus",
        required: totalAllocation.toString(),
        availableSurplus: free.toString(),
      });
    }

    const nextReserved = (BigInt(employer.reserved) + totalAllocation).toString();
    store.db
      .prepare("UPDATE employers SET reserved = ? WHERE id = ?")
      .run(nextReserved, employer.id);

    const res = store.db
      .prepare(
        `INSERT INTO streams
         (employer_id, employer_address, employee_name, employee_country, employee_address, rate_per_second, start_time, end_time, withholding_bps, ewa_cap_bps, total_allocation, net_withdrawn, tax_accounted, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '0', '0', 'Active', ?)`,
      )
      .run(
        employer.id,
        employer.owner,
        d.employeeName,
        d.employeeCountry,
        d.employeeAddress,
        rate.toString(),
        startTime,
        endTime,
        d.withholdingBps,
        d.ewaCapBps,
        totalAllocation.toString(),
        now,
      );

    const stream = store.getStream(Number(res.lastInsertRowid))!;
    indexer.recordLocalEvent("pay:stream", {
      streamId: stream.id,
      employer: employer.owner,
      employee: stream.employee_address,
      ratePerSecond: stream.rate_per_second,
      totalAllocation: stream.total_allocation,
    });

    return reply.code(201).send({ stream });
  });

  app.post("/api/streams/:id/withdraw", async (request, reply) => {
    const id = Number((request.params as { id: string }).id);
    const parsed = WithdrawSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const stream = store.getStream(id);
    if (!stream) return reply.code(404).send({ error: "Stream not found" });
    if (stream.status !== "Active") {
      return reply.code(400).send({ error: `Stream is ${stream.status}` });
    }

    const now = Math.floor(Date.now() / 1000);
    const snap = calculateAccrual(
      {
        ratePerSecond: BigInt(stream.rate_per_second),
        startTime: stream.start_time,
        endTime: stream.end_time,
        withholdingBps: stream.withholding_bps,
        ewaCapBps: stream.ewa_cap_bps,
        totalAllocation: BigInt(stream.total_allocation),
        netWithdrawn: BigInt(stream.net_withdrawn),
      },
      now,
    );

    if (snap.withdrawableNet <= 0n) {
      return reply.code(400).send({ error: "nothing_to_withdraw" });
    }

    const reqNet = parsed.data.requestedNetStroops
      ? BigInt(parsed.data.requestedNetStroops)
      : snap.withdrawableNet;
    const draw = reqNet === 0n ? snap.withdrawableNet : reqNet;

    if (draw > snap.withdrawableNet) {
      return reply.code(400).send({
        error: "exceeds_ewa_withdrawable",
        requested: draw.toString(),
        withdrawableNet: snap.withdrawableNet.toString(),
      });
    }

    const fee = (draw * BigInt(config.feeBps)) / 10_000n;
    const payout = draw - fee;
    const nextWithdrawn = (BigInt(stream.net_withdrawn) + draw).toString();
    const txHash = crypto.randomBytes(32).toString("hex");

    store.db
      .prepare("UPDATE streams SET net_withdrawn = ? WHERE id = ?")
      .run(nextWithdrawn, stream.id);

    const emp = store.getEmployer(stream.employer_id)!;
    store.db
      .prepare("UPDATE employers SET deposited = ?, reserved = ? WHERE id = ?")
      .run(
        (BigInt(emp.deposited) - draw).toString(),
        (BigInt(emp.reserved) - draw).toString(),
        emp.id,
      );

    const wRes = store.db
      .prepare(
        `INSERT INTO withdrawals (stream_id, employee_address, requested_net, payout, fee, tx_hash, mode, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'sandbox', ?)`,
      )
      .run(
        stream.id,
        stream.employee_address,
        draw.toString(),
        payout.toString(),
        fee.toString(),
        txHash,
        now,
      );

    indexer.recordLocalEvent("pay:draw", {
      streamId: stream.id,
      employee: stream.employee_address,
      draw: draw.toString(),
      payout: payout.toString(),
      fee: fee.toString(),
      txHash,
    });

    const withdrawal = store.db
      .prepare("SELECT * FROM withdrawals WHERE id = ?")
      .get(Number(wRes.lastInsertRowid));
    return { withdrawal, stream: store.getStream(id) };
  });

  app.post("/api/streams/:id/reconcile", async (request, reply) => {
    const id = Number((request.params as { id: string }).id);
    const stream = store.getStream(id);
    if (!stream) return reply.code(404).send({ error: "Stream not found" });
    if (stream.status !== "Active") {
      return reply.code(400).send({ error: `Stream is ${stream.status}` });
    }

    const now = Math.floor(Date.now() / 1000);
    const body = request.body as { forceEnd?: boolean } | undefined;
    const effectiveNow = body?.forceEnd ? Math.max(now, stream.end_time) : now;
    if (effectiveNow < stream.end_time) {
      return reply.code(400).send({ error: "period_not_ended" });
    }

    const snap = calculateAccrual(
      {
        ratePerSecond: BigInt(stream.rate_per_second),
        startTime: stream.start_time,
        endTime: stream.end_time,
        withholdingBps: stream.withholding_bps,
        ewaCapBps: stream.ewa_cap_bps,
        totalAllocation: BigInt(stream.total_allocation),
        netWithdrawn: BigInt(stream.net_withdrawn),
      },
      effectiveNow,
    );

    const remainingNet =
      snap.netAccrued > BigInt(stream.net_withdrawn)
        ? snap.netAccrued - BigInt(stream.net_withdrawn)
        : 0n;

    const remainingReserved =
      BigInt(stream.total_allocation) - BigInt(stream.net_withdrawn);
    const emp = store.getEmployer(stream.employer_id)!;

    store.db
      .prepare(
        "UPDATE employers SET deposited = ?, reserved = ?, tax_withheld = ? WHERE id = ?",
      )
      .run(
        (BigInt(emp.deposited) - remainingNet).toString(),
        (BigInt(emp.reserved) - remainingReserved).toString(),
        (BigInt(emp.tax_withheld) + snap.taxAccrued).toString(),
        emp.id,
      );

    store.db
      .prepare(
        "UPDATE streams SET net_withdrawn = ?, tax_accounted = ?, status = 'Reconciled' WHERE id = ?",
      )
      .run(
        (BigInt(stream.net_withdrawn) + remainingNet).toString(),
        snap.taxAccrued.toString(),
        stream.id,
      );

    store.db
      .prepare(
        `INSERT INTO reconciliations (stream_id, employee_address, final_net_paid, tax_withheld, status, created_at)
         VALUES (?, ?, ?, ?, 'Reconciled', ?)`,
      )
      .run(
        stream.id,
        stream.employee_address,
        remainingNet.toString(),
        snap.taxAccrued.toString(),
        now,
      );

    indexer.recordLocalEvent("pay:reconcile", {
      streamId: stream.id,
      employee: stream.employee_address,
      finalNetPaid: remainingNet.toString(),
      taxWithheld: snap.taxAccrued.toString(),
    });

    return {
      stream: store.getStream(id),
      finalNetPaidStroops: remainingNet.toString(),
      taxWithheldStroops: snap.taxAccrued.toString(),
    };
  });

  app.post("/api/streams/:id/cancel", async (request, reply) => {
    const id = Number((request.params as { id: string }).id);
    const stream = store.getStream(id);
    if (!stream) return reply.code(404).send({ error: "Stream not found" });
    if (stream.status !== "Active") {
      return reply.code(400).send({ error: `Stream is ${stream.status}` });
    }

    const now = Math.floor(Date.now() / 1000);
    const snap = calculateAccrual(
      {
        ratePerSecond: BigInt(stream.rate_per_second),
        startTime: stream.start_time,
        endTime: stream.end_time,
        withholdingBps: stream.withholding_bps,
        ewaCapBps: stream.ewa_cap_bps,
        totalAllocation: BigInt(stream.total_allocation),
        netWithdrawn: BigInt(stream.net_withdrawn),
      },
      now,
    );

    const finalNet =
      snap.netAccrued > BigInt(stream.net_withdrawn)
        ? snap.netAccrued - BigInt(stream.net_withdrawn)
        : 0n;
    const remainingReserved =
      BigInt(stream.total_allocation) - BigInt(stream.net_withdrawn);
    const emp = store.getEmployer(stream.employer_id)!;

    store.db
      .prepare(
        "UPDATE employers SET deposited = ?, reserved = ?, tax_withheld = ? WHERE id = ?",
      )
      .run(
        (BigInt(emp.deposited) - finalNet).toString(),
        (BigInt(emp.reserved) - remainingReserved).toString(),
        (BigInt(emp.tax_withheld) + snap.taxAccrued).toString(),
        emp.id,
      );

    store.db
      .prepare(
        "UPDATE streams SET net_withdrawn = ?, tax_accounted = ?, status = 'Cancelled' WHERE id = ?",
      )
      .run(
        (BigInt(stream.net_withdrawn) + finalNet).toString(),
        snap.taxAccrued.toString(),
        stream.id,
      );

    store.db
      .prepare(
        `INSERT INTO reconciliations (stream_id, employee_address, final_net_paid, tax_withheld, status, created_at)
         VALUES (?, ?, ?, ?, 'Cancelled', ?)`,
      )
      .run(
        stream.id,
        stream.employee_address,
        finalNet.toString(),
        snap.taxAccrued.toString(),
        now,
      );

    indexer.recordLocalEvent("pay:cancel", {
      streamId: stream.id,
      employee: stream.employee_address,
      finalNetPaid: finalNet.toString(),
      taxWithheld: snap.taxAccrued.toString(),
    });

    return { stream: store.getStream(id) };
  });

  app.get("/api/compliance/export", async (request, reply) => {
    const query = request.query as { format?: string };
    const format = (query.format ?? "json").toLowerCase();
    const now = Math.floor(Date.now() / 1000);
    const employers = new Map(store.listEmployers().map((e) => [e.id, e]));
    const streams = store.listStreams();

    const rows: ComplianceExportRow[] = streams.map((s) => {
      const emp = employers.get(s.employer_id);
      const acc = serializeAccrual(s, now);
      return {
        streamId: s.id,
        employerName: emp?.name ?? "Unknown",
        jurisdiction: emp?.jurisdiction ?? "GLOBAL",
        employeeName: s.employee_name,
        employeeCountry: s.employee_country,
        employeeAddress: s.employee_address,
        status: s.status,
        periodStartIso: new Date(s.start_time * 1000).toISOString(),
        periodEndIso: new Date(s.end_time * 1000).toISOString(),
        grossAccruedStroops: acc.grossAccrued,
        taxWithheldStroops: s.status === "Active" ? acc.taxAccrued : s.tax_accounted,
        netPaidStroops: s.net_withdrawn,
        currency: "USDC",
      };
    });

    if (format === "csv") {
      const csv = generatePayrollCsv(rows);
      return reply
        .header("content-type", "text/csv; charset=utf-8")
        .header("content-disposition", 'attachment; filename="chronopay-compliance.csv"')
        .send(csv);
    }

    return generateComplianceJson(rows);
  });

  app.post("/api/tx/prepare-withdraw", async (request, reply) => {
    if (!config.payrollTreasuryContractId) {
      return reply.code(400).send({ error: "PAYROLL_TREASURY_CONTRACT_ID not configured" });
    }
    const body = request.body as {
      employee: string;
      streamId: number;
      requestedNetStroops?: string;
    };
    const { xdr } = await buildWithdrawEarnedTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      treasuryContractId: config.payrollTreasuryContractId,
      employee: body.employee,
      streamId: body.streamId,
      requestedNet: body.requestedNetStroops ?? "0",
    });
    return { xdr, networkPassphrase: config.networkPassphrase };
  });

  app.post("/api/tx/submit", async (request, reply) => {
    const body = request.body as { signedXdr?: string } | undefined;
    if (!body?.signedXdr) return reply.code(400).send({ error: "Provide { signedXdr }" });
    return submitSignedTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      signedXdr: body.signedXdr,
    });
  });

  app.get("/api/withdrawals", async () => ({
    withdrawals: store.listWithdrawals(50),
  }));

  app.get("/api/reconciliations", async () => ({
    reconciliations: store.listReconciliations(50),
  }));

  app.get("/api/events", async () => ({
    events: store.listEvents(50),
  }));
}
