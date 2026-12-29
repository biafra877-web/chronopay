import crypto from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk";
import {
  calculateAccrual,
  generateComplianceJson,
  generatePayrollCsv,
  monthlySalaryToRatePerSecond,
  type ComplianceExportRow,
} from "@chronopay/sdk";
import { buildSep10Challenge, verifySep10Challenge } from "@chronopay/sdk/sep10";
import {
  assertSafeAnchorDomain,
  discoverStellarToml,
  getSep24Info,
  getSep24Transaction,
  initiateSep24Withdraw,
  requestAnchorSep10Challenge,
  submitAnchorSep10Challenge,
} from "@chronopay/sdk/sep24";
import {
  buildCancelStreamTx,
  buildCreateStreamsBatchTx,
  buildCreateStreamTx,
  buildDeployToYieldTx,
  buildFundTreasuryTx,
  buildHarvestYieldTx,
  buildRecallFromYieldTx,
  buildReconcileStreamsBatchTx,
  buildReconcileStreamTx,
  buildRegisterEmployerTx,
  buildRemitTaxTx,
  buildSetEmployerStatusTx,
  buildSetTokenAllowedTx,
  buildSetYieldVaultTx,
  buildUpdateEmployerTx,
  buildVerifyEmployerTx,
  buildWithdrawEarnedTx,
  buildWithdrawSurplusTx,
  submitSignedTx,
} from "@chronopay/sdk/soroban";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  createChallenge,
  issueSessionToken,
  requireWalletAuth,
  verifyChallenge,
} from "../auth.js";
import type { AppConfig } from "../config.js";
import type { EmployerRow, PayrollStore, StreamRow } from "../db.js";
import type { SorobanIndexer } from "../indexer.js";

const AuthChallengeSchema = z.object({
  address: z.string().min(4),
});

const AuthVerifySchema = z.object({
  address: z.string().min(4),
  nonce: z.string().min(8),
  signatureBase64: z.string().min(16),
});

const RegisterEmployerSchema = z.object({
  owner: z.string().min(4),
  name: z.string().min(2).max(80),
  jurisdiction: z.string().min(2).max(20),
});

const FundSchema = z.object({
  amountStroops: z.string().regex(/^\d+$/),
});

const RemitTaxSchema = z.object({
  recipient: z.string().min(4),
  amountStroops: z.string().regex(/^\d+$/),
});

const HarvestYieldSchema = z.object({
  recipient: z.string().min(4).optional(),
});

const PrepareSetYieldVaultSchema = z.object({
  admin: z.string().min(4),
  token: z.string().min(4).optional(),
  vault: z.string().min(4).nullable(),
});

const PrepareDeployYieldSchema = z.object({
  employer: z.string().min(4),
  token: z.string().min(4).optional(),
  amountStroops: z.string().regex(/^\d+$/),
});

const PrepareHarvestYieldSchema = z.object({
  employer: z.string().min(4),
  token: z.string().min(4).optional(),
  recipient: z.string().min(4),
});

const AnchorSep10ChallengeSchema = z.object({
  anchorDomain: z.string().min(3),
  account: z.string().min(4),
});

const AnchorSep10TokenSchema = z.object({
  anchorDomain: z.string().min(3),
  signedTransaction: z.string().min(10),
});

const BatchReconcileSchema = z.object({
  streamIds: z.array(z.number().int().positive()).min(1).max(50),
  forceEnd: z.boolean().optional(),
});

const PrepareCreateStreamsBatchSchema = z.object({
  employer: z.string().min(4),
  token: z.string().min(4).optional(),
  streams: z
    .array(
      z.object({
        employee: z.string().min(4),
        employeeName: z.string().min(2).max(80).optional(),
        employeeCountry: z.string().min(2).max(10).optional(),
        monthlyUsdc: z.number().positive().max(1_000_000),
        periodDays: z.number().int().min(1).max(90).default(30),
        withholdingBps: z.number().int().min(0).max(5000).default(1500),
        ewaCapBps: z.number().int().min(100).max(10000).default(8000),
      }),
    )
    .min(1)
    .max(50),
});

const PrepareReconcileStreamsBatchSchema = z.object({
  caller: z.string().min(4),
  streamIds: z.array(z.number().int().positive()).min(1).max(50),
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

const PrepareRegisterEmployerSchema = z.object({
  owner: z.string().min(4),
  name: z.string().min(2).max(80),
  jurisdiction: z.string().min(2).max(20),
  metadataUri: z.string().max(256).default(""),
});

const PrepareUpdateEmployerSchema = z.object({
  owner: z.string().min(4),
  employerId: z.number().int().positive(),
  name: z.string().min(2).max(80),
  jurisdiction: z.string().min(2).max(20),
  metadataUri: z.string().max(256).default(""),
});

const PrepareSetEmployerStatusSchema = z.object({
  caller: z.string().min(4),
  employerId: z.number().int().positive(),
  active: z.boolean(),
});

const PrepareFundSchema = z.object({
  employer: z.string().min(4),
  token: z.string().min(4).optional(),
  amountStroops: z.string().regex(/^\d+$/),
});

const PrepareRemitTaxSchema = z.object({
  employer: z.string().min(4),
  token: z.string().min(4).optional(),
  recipient: z.string().min(4),
  amountStroops: z.string().regex(/^\d+$/),
});

const PrepareCreateStreamSchema = z.object({
  employer: z.string().min(4),
  employee: z.string().min(4),
  token: z.string().min(4).optional(),
  employeeName: z.string().min(1).max(80).optional(),
  employeeCountry: z.string().min(1).max(10).optional(),
  monthlyUsdc: z.number().positive().max(1_000_000),
  periodDays: z.number().int().min(1).max(90).default(30),
  withholdingBps: z.number().int().min(0).max(5000).default(1500),
  ewaCapBps: z.number().int().min(100).max(10000).default(8000),
  startOffsetSecs: z.number().int().default(0),
});

const PrepareVerifyEmployerSchema = z.object({
  caller: z.string().min(4),
  employerId: z.number().int().positive(),
  kybStatus: z.enum(["Pending", "Verified", "Rejected", "Suspended"]),
  kybHash: z.string().max(128).default(""),
});

const PrepareSetTokenAllowedSchema = z.object({
  admin: z.string().min(4),
  token: z.string().min(4),
  allowed: z.boolean(),
});

const Sep10VerifySchema = z.object({
  transaction: z.string().min(16),
});

const Sep24WithdrawSchema = z.object({
  anchorDomain: z.string().min(3),
  assetCode: z.string().min(2).max(12).default("USDC"),
  account: z.string().min(4),
  jwtToken: z.string().min(4),
  amount: z.string().optional(),
});

const PrepareWithdrawSchema = z.object({
  employee: z.string().min(4),
  streamId: z.number().int().positive(),
  requestedNetStroops: z.string().regex(/^\d+$/).optional(),
});

const PrepareReconcileSchema = z.object({
  caller: z.string().min(4),
  streamId: z.number().int().positive(),
});

const PrepareCancelSchema = z.object({
  employer: z.string().min(4),
  streamId: z.number().int().positive(),
});

const SubmitTxSchema = z.object({
  signedXdr: z.string().min(16),
});

function isLiveOnlyMode(config: AppConfig): boolean {
  return Boolean(config.payrollTreasuryContractId) && !config.seedDemo;
}

function freeSurplus(emp: EmployerRow): bigint {
  return (
    BigInt(emp.deposited) - BigInt(emp.reserved) - BigInt(emp.tax_withheld)
  );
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

  app.post("/api/auth/challenge", async (request, reply) => {
    const parsed = AuthChallengeSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    try {
      return createChallenge(parsed.data.address);
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : "Invalid address",
      });
    }
  });

  app.post("/api/auth/verify", async (request, reply) => {
    const parsed = AuthVerifySchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    try {
      return verifyChallenge(parsed.data, config.sessionSecret);
    } catch (err) {
      return reply.code(401).send({
        error: err instanceof Error ? err.message : "Verification failed",
      });
    }
  });

  app.get("/api/health", async () => ({
    status: "ok",
    protocol: "chronopay/v1",
    networkPassphrase: config.networkPassphrase,
    tokenSymbol: config.tokenSymbol,
    authRequired: config.authRequired,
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
      totalSurplusStroops: (
        totalDeposited -
        totalReserved -
        totalTaxWithheld
      ).toString(),
      totalWithdrawnStroops: totalWithdrawn.toString(),
      totalAvailableNowStroops: totalAvailableNow.toString(),
      totalTaxWithheldStroops: totalTaxWithheld.toString(),
      networkPassphrase: config.networkPassphrase,
      tokenSymbol: config.tokenSymbol,
      authRequired: config.authRequired,
      employerRegistryContractId: config.employerRegistryContractId,
      payrollTreasuryContractId: config.payrollTreasuryContractId,
      tokenContractId: config.tokenContractId,
      indexer: indexer.getStatus(),
    };
  });

  app.get("/api/employers", async () => ({
    employers: store.listEmployers(),
  }));

  app.post("/api/employers", async (request, reply) => {
    if (isLiveOnlyMode(config)) {
      return reply.code(403).send({ error: "sandbox_mutations_disabled_in_live_mode" });
    }
    const authAddr = requireWalletAuth(request, reply, config);
    if (reply.sent) return;
    const parsed = RegisterEmployerSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const d = parsed.data;
    if (authAddr && authAddr !== d.owner) {
      return reply.code(403).send({ error: "forbidden_owner_mismatch" });
    }
    const existing = store.getEmployerByOwner(d.owner);
    if (existing) {
      return reply.code(409).send({ error: "employer_already_registered" });
    }
    const now = Math.floor(Date.now() / 1000);
    const employer = store.transaction(() => {
      const res = store.db
        .prepare(
          `INSERT INTO employers (owner, name, jurisdiction, deposited, reserved, tax_withheld, active, created_at)
           VALUES (?, ?, ?, '0', '0', '0', 1, ?)`,
        )
        .run(d.owner, d.name, d.jurisdiction, now);
      const created = store.getEmployer(Number(res.lastInsertRowid))!;
      indexer.recordLocalEvent("emp:new", {
        employer_id: created.id,
        owner: created.owner,
        name: created.name,
        jurisdiction: created.jurisdiction,
      });
      return created;
    });
    return reply.code(201).send({ employer });
  });

  app.post("/api/employers/:id/fund", async (request, reply) => {
    if (isLiveOnlyMode(config)) {
      return reply.code(403).send({ error: "sandbox_mutations_disabled_in_live_mode" });
    }
    const authAddr = requireWalletAuth(request, reply, config);
    if (reply.sent) return;
    const id = Number((request.params as { id: string }).id);
    const parsed = FundSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const amount = BigInt(parsed.data.amountStroops);
    if (amount <= 0n) return reply.code(400).send({ error: "amount must be > 0" });

    const existing = store.getEmployer(id);
    if (!existing) return reply.code(404).send({ error: "Employer not found" });
    if (authAddr && authAddr !== existing.owner) {
      return reply.code(403).send({ error: "forbidden_employer_owner" });
    }

    const employer = store.transaction(() => {
      const updated = store.fundEmployer(id, amount);
      indexer.recordLocalEvent("pay:fund", {
        employer: updated.owner,
        amount: amount.toString(),
        newDeposited: updated.deposited,
      });
      return updated;
    });
    return { employer };
  });

  app.post("/api/employers/:id/withdraw-surplus", async (request, reply) => {
    if (isLiveOnlyMode(config)) {
      return reply.code(403).send({ error: "sandbox_mutations_disabled_in_live_mode" });
    }
    const authAddr = requireWalletAuth(request, reply, config);
    if (reply.sent) return;
    const id = Number((request.params as { id: string }).id);
    const parsed = FundSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const amount = BigInt(parsed.data.amountStroops);
    if (amount <= 0n) return reply.code(400).send({ error: "amount must be > 0" });

    const existing = store.getEmployer(id);
    if (!existing) return reply.code(404).send({ error: "Employer not found" });
    if (authAddr && authAddr !== existing.owner) {
      return reply.code(403).send({ error: "forbidden_employer_owner" });
    }

    const free = freeSurplus(existing);
    if (amount > free) {
      return reply.code(400).send({
        error: "insufficient_treasury_surplus",
        required: amount.toString(),
        availableSurplus: free.toString(),
      });
    }

    const employer = store.transaction(() => {
      store.autoRecallIfNeeded(id, amount);
      const nextDeposited = (BigInt(existing.deposited) - amount).toString();
      store.db
        .prepare("UPDATE employers SET deposited = ? WHERE id = ?")
        .run(nextDeposited, id);
      const updated = store.getEmployer(id)!;
      indexer.recordLocalEvent("pay:surplus", {
        employer: updated.owner,
        amount: amount.toString(),
        remaining_deposited: updated.deposited,
      });
      return updated;
    });
    return { employer };
  });

  app.post("/api/employers/:id/remit-tax", async (request, reply) => {
    if (isLiveOnlyMode(config)) {
      return reply.code(403).send({ error: "sandbox_mutations_disabled_in_live_mode" });
    }
    const authAddr = requireWalletAuth(request, reply, config);
    if (reply.sent) return;
    const id = Number((request.params as { id: string }).id);
    const parsed = RemitTaxSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const amount = BigInt(parsed.data.amountStroops);
    if (amount <= 0n) return reply.code(400).send({ error: "amount must be > 0" });

    const existing = store.getEmployer(id);
    if (!existing) return reply.code(404).send({ error: "Employer not found" });
    if (authAddr && authAddr !== existing.owner) {
      return reply.code(403).send({ error: "forbidden_employer_owner" });
    }

    if (amount > BigInt(existing.tax_withheld)) {
      return reply.code(400).send({
        error: "insufficient_tax_withheld",
        requested: amount.toString(),
        taxWithheld: existing.tax_withheld,
      });
    }

    const employer = store.transaction(() => {
      store.autoRecallIfNeeded(id, amount);
      const nextDeposited = (BigInt(existing.deposited) - amount).toString();
      const nextTax = (BigInt(existing.tax_withheld) - amount).toString();
      store.db
        .prepare("UPDATE employers SET deposited = ?, tax_withheld = ? WHERE id = ?")
        .run(nextDeposited, nextTax, id);
      const updated = store.getEmployer(id)!;
      indexer.recordLocalEvent("pay:tax", {
        employer: updated.owner,
        recipient: parsed.data.recipient,
        amount: amount.toString(),
        remaining_tax_withheld: updated.tax_withheld,
      });
      return updated;
    });
    return { employer };
  });

  app.post("/api/employers/:id/yield/deploy", async (request, reply) => {
    if (isLiveOnlyMode(config)) {
      return reply.code(403).send({ error: "sandbox_mutations_disabled_in_live_mode" });
    }
    const authAddr = requireWalletAuth(request, reply, config);
    if (reply.sent) return;
    const id = Number((request.params as { id: string }).id);
    const parsed = FundSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const amount = BigInt(parsed.data.amountStroops);
    if (amount <= 0n) return reply.code(400).send({ error: "amount must be > 0" });

    const existing = store.getEmployer(id);
    if (!existing) return reply.code(404).send({ error: "Employer not found" });
    if (authAddr && authAddr !== existing.owner) {
      return reply.code(403).send({ error: "forbidden_employer_owner" });
    }

    try {
      const employer = store.transaction(() => {
        const updated = store.deployEmployerYield(id, amount);
        indexer.recordLocalEvent("pay:ydep", {
          employer: updated.owner,
          amount: amount.toString(),
          yield_principal: updated.yield_principal,
        });
        return updated;
      });
      return { employer };
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : "Yield deploy failed",
      });
    }
  });

  app.post("/api/employers/:id/yield/recall", async (request, reply) => {
    if (isLiveOnlyMode(config)) {
      return reply.code(403).send({ error: "sandbox_mutations_disabled_in_live_mode" });
    }
    const authAddr = requireWalletAuth(request, reply, config);
    if (reply.sent) return;
    const id = Number((request.params as { id: string }).id);
    const parsed = FundSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const amount = BigInt(parsed.data.amountStroops);
    if (amount <= 0n) return reply.code(400).send({ error: "amount must be > 0" });

    const existing = store.getEmployer(id);
    if (!existing) return reply.code(404).send({ error: "Employer not found" });
    if (authAddr && authAddr !== existing.owner) {
      return reply.code(403).send({ error: "forbidden_employer_owner" });
    }

    try {
      const employer = store.transaction(() => {
        const updated = store.recallEmployerYield(id, amount);
        indexer.recordLocalEvent("pay:yrec", {
          employer: updated.owner,
          amount: amount.toString(),
          yield_principal: updated.yield_principal,
        });
        return updated;
      });
      return { employer };
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : "Yield recall failed",
      });
    }
  });

  app.post("/api/employers/:id/yield/harvest", async (request, reply) => {
    if (isLiveOnlyMode(config)) {
      return reply.code(403).send({ error: "sandbox_mutations_disabled_in_live_mode" });
    }
    const authAddr = requireWalletAuth(request, reply, config);
    if (reply.sent) return;
    const id = Number((request.params as { id: string }).id);
    const parsed = HarvestYieldSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const existing = store.getEmployer(id);
    if (!existing) return reply.code(404).send({ error: "Employer not found" });
    if (authAddr && authAddr !== existing.owner) {
      return reply.code(403).send({ error: "forbidden_employer_owner" });
    }

    const res = store.transaction(() => {
      const out = store.harvestEmployerYield(id);
      if (BigInt(out.harvested) > 0n) {
        indexer.recordLocalEvent("pay:yharv", {
          employer: out.employer.owner,
          recipient: parsed.data.recipient ?? out.employer.owner,
          amount: out.harvested,
        });
      }
      return out;
    });
    return res;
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
    if (isLiveOnlyMode(config)) {
      return reply.code(403).send({ error: "sandbox_mutations_disabled_in_live_mode" });
    }
    const authAddr = requireWalletAuth(request, reply, config);
    if (reply.sent) return;
    const parsed = CreateStreamSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const d = parsed.data;
    const employer = store.getEmployer(d.employerId);
    if (!employer) return reply.code(404).send({ error: "Employer not found" });
    if (authAddr && authAddr !== employer.owner) {
      return reply.code(403).send({ error: "forbidden_employer_owner" });
    }

    const now = Math.floor(Date.now() / 1000);
    const startTime = now + d.startOffsetSecs;
    const duration = d.periodDays * 86_400;
    const endTime = startTime + duration;
    const rate = monthlySalaryToRatePerSecond(d.monthlyUsdc, d.periodDays);
    const totalAllocation = rate * BigInt(duration);

    const free = freeSurplus(employer);
    if (totalAllocation > free) {
      return reply.code(400).send({
        error: "insufficient_treasury_surplus",
        required: totalAllocation.toString(),
        availableSurplus: free.toString(),
      });
    }

    const stream = store.transaction(() => {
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

      const created = store.getStream(Number(res.lastInsertRowid))!;
      indexer.recordLocalEvent("pay:stream", {
        streamId: created.id,
        employer: employer.owner,
        employee: created.employee_address,
        ratePerSecond: created.rate_per_second,
        totalAllocation: created.total_allocation,
      });
      return created;
    });

    return reply.code(201).send({ stream });
  });

  app.post("/api/streams/:id/withdraw", async (request, reply) => {
    if (isLiveOnlyMode(config)) {
      return reply.code(403).send({ error: "sandbox_mutations_disabled_in_live_mode" });
    }
    const authAddr = requireWalletAuth(request, reply, config);
    if (reply.sent) return;
    const id = Number((request.params as { id: string }).id);
    const parsed = WithdrawSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const stream = store.getStream(id);
    if (!stream) return reply.code(404).send({ error: "Stream not found" });
    if (stream.status !== "Active") {
      return reply.code(400).send({ error: `Stream is ${stream.status}` });
    }
    if (authAddr && authAddr !== stream.employee_address) {
      return reply.code(403).send({ error: "forbidden_stream_employee" });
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

    const withdrawal = store.transaction(() => {
      store.db
        .prepare("UPDATE streams SET net_withdrawn = ? WHERE id = ?")
        .run(nextWithdrawn, stream.id);

      store.autoRecallIfNeeded(stream.employer_id, draw);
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

      return store.db
        .prepare("SELECT * FROM withdrawals WHERE id = ?")
        .get(Number(wRes.lastInsertRowid));
    });

    return { withdrawal, stream: store.getStream(id) };
  });

  app.post("/api/streams/:id/reconcile", async (request, reply) => {
    if (isLiveOnlyMode(config)) {
      return reply.code(403).send({ error: "sandbox_mutations_disabled_in_live_mode" });
    }
    const authAddr = requireWalletAuth(request, reply, config);
    if (reply.sent) return;
    const id = Number((request.params as { id: string }).id);
    const stream = store.getStream(id);
    if (!stream) return reply.code(404).send({ error: "Stream not found" });
    if (stream.status !== "Active") {
      return reply.code(400).send({ error: `Stream is ${stream.status}` });
    }
    if (
      authAddr &&
      authAddr !== stream.employer_address &&
      authAddr !== stream.employee_address
    ) {
      return reply.code(403).send({ error: "forbidden_reconcile" });
    }

    const now = Math.floor(Date.now() / 1000);
    const body = request.body as { forceEnd?: boolean } | undefined;
    const allowForceEnd = body?.forceEnd && !config.payrollTreasuryContractId;
    const effectiveNow = allowForceEnd ? Math.max(now, stream.end_time) : now;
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

    store.transaction(() => {
      if (remainingNet > 0n) {
        store.autoRecallIfNeeded(stream.employer_id, remainingNet);
      }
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
    });

    return {
      stream: store.getStream(id),
      finalNetPaidStroops: remainingNet.toString(),
      taxWithheldStroops: snap.taxAccrued.toString(),
    };
  });

  app.post("/api/streams/batch-reconcile", async (request, reply) => {
    if (isLiveOnlyMode(config)) {
      return reply.code(403).send({ error: "sandbox_mutations_disabled_in_live_mode" });
    }
    const authAddr = requireWalletAuth(request, reply, config);
    if (reply.sent) return;

    const parsed = BatchReconcileSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const now = Math.floor(Date.now() / 1000);
    const reconciledIds: number[] = [];
    let totalFinalNetPaid = 0n;

    try {
      store.transaction(() => {
        for (const sid of parsed.data.streamIds) {
          const stream = store.getStream(sid);
          if (!stream) throw new Error(`Stream ${sid} not found`);
          if (stream.status !== "Active") throw new Error(`Stream ${sid} is not active`);
          if (authAddr && authAddr !== stream.employer_address && authAddr !== stream.employee_address) {
            throw new Error(`forbidden_stream_participant:${sid}`);
          }
          if (!parsed.data.forceEnd && now < stream.end_time) {
            throw new Error(`period_not_ended:${sid}`);
          }

          const evalTime = parsed.data.forceEnd ? Math.max(now, stream.end_time) : now;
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
            evalTime,
          );
          const remainingNet =
            snap.netAccrued > BigInt(stream.net_withdrawn)
              ? snap.netAccrued - BigInt(stream.net_withdrawn)
              : 0n;
          const remainingReserved =
            BigInt(stream.total_allocation) - BigInt(stream.net_withdrawn);

          if (remainingNet > 0n) {
            store.autoRecallIfNeeded(stream.employer_id, remainingNet);
          }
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

          reconciledIds.push(sid);
          totalFinalNetPaid += remainingNet;
        }
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Batch reconcile failed";
      const code = msg.startsWith("forbidden_") ? 403 : 400;
      return reply.code(code).send({ error: msg });
    }

    return {
      reconciledIds,
      totalFinalNetPaidStroops: totalFinalNetPaid.toString(),
    };
  });

  app.post("/api/streams/:id/cancel", async (request, reply) => {
    if (isLiveOnlyMode(config)) {
      return reply.code(403).send({ error: "sandbox_mutations_disabled_in_live_mode" });
    }
    const authAddr = requireWalletAuth(request, reply, config);
    if (reply.sent) return;
    const id = Number((request.params as { id: string }).id);
    const stream = store.getStream(id);
    if (!stream) return reply.code(404).send({ error: "Stream not found" });
    if (stream.status !== "Active") {
      return reply.code(400).send({ error: `Stream is ${stream.status}` });
    }
    if (authAddr && authAddr !== stream.employer_address) {
      return reply.code(403).send({ error: "forbidden_employer_owner" });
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

    store.transaction(() => {
      if (finalNet > 0n) {
        store.autoRecallIfNeeded(stream.employer_id, finalNet);
      }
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
          "UPDATE streams SET net_withdrawn = ?, tax_accounted = ?, status = 'Cancelled', cancelled_at = ? WHERE id = ?",
        )
        .run(
          (BigInt(stream.net_withdrawn) + finalNet).toString(),
          snap.taxAccrued.toString(),
          now,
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
    });

    return { stream: store.getStream(id) };
  });

  app.get("/api/compliance/export", async (request, reply) => {
    requireWalletAuth(request, reply, config);
    if (reply.sent) return;
    const query = request.query as { format?: string };
    const format = (query.format ?? "json").toLowerCase();
    const now = Math.floor(Date.now() / 1000);
    const employers = new Map(store.listEmployers().map((e) => [e.id, e]));
    const streams = store.listStreams();

    const rows: ComplianceExportRow[] = streams.map((s) => {
      const emp = employers.get(s.employer_id);
      const evalTime =
        s.status === "Cancelled"
          ? (s.cancelled_at ?? now)
          : s.status === "Reconciled"
            ? s.end_time
            : now;
      const acc = serializeAccrual(s, evalTime);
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
        currency: config.tokenSymbol,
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

  app.post("/api/tx/prepare-register-employer", async (request, reply) => {
    const authAddr = requireWalletAuth(request, reply, config);
    if (reply.sent) return;
    if (!config.employerRegistryContractId) {
      return reply.code(400).send({ error: "EMPLOYER_REGISTRY_CONTRACT_ID not configured" });
    }
    const parsed = PrepareRegisterEmployerSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const d = parsed.data;
    if (authAddr && authAddr !== d.owner) {
      return reply.code(403).send({ error: "forbidden_owner_mismatch" });
    }
    const { xdr } = await buildRegisterEmployerTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      registryContractId: config.employerRegistryContractId,
      owner: d.owner,
      name: d.name,
      jurisdiction: d.jurisdiction,
      metadataUri: d.metadataUri,
    });
    return { xdr, networkPassphrase: config.networkPassphrase };
  });

  app.post("/api/tx/prepare-update-employer", async (request, reply) => {
    const authAddr = requireWalletAuth(request, reply, config);
    if (reply.sent) return;
    if (!config.employerRegistryContractId) {
      return reply.code(400).send({ error: "EMPLOYER_REGISTRY_CONTRACT_ID not configured" });
    }
    const parsed = PrepareUpdateEmployerSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const d = parsed.data;
    if (authAddr && authAddr !== d.owner) {
      return reply.code(403).send({ error: "forbidden_owner_mismatch" });
    }
    const { xdr } = await buildUpdateEmployerTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      registryContractId: config.employerRegistryContractId,
      owner: d.owner,
      employerId: d.employerId,
      name: d.name,
      jurisdiction: d.jurisdiction,
      metadataUri: d.metadataUri,
    });
    return { xdr, networkPassphrase: config.networkPassphrase };
  });

  app.post("/api/tx/prepare-set-employer-status", async (request, reply) => {
    const authAddr = requireWalletAuth(request, reply, config);
    if (reply.sent) return;
    if (!config.employerRegistryContractId) {
      return reply.code(400).send({ error: "EMPLOYER_REGISTRY_CONTRACT_ID not configured" });
    }
    const parsed = PrepareSetEmployerStatusSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const d = parsed.data;
    if (authAddr && authAddr !== d.caller) {
      return reply.code(403).send({ error: "forbidden_caller_mismatch" });
    }
    const { xdr } = await buildSetEmployerStatusTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      registryContractId: config.employerRegistryContractId,
      caller: d.caller,
      employerId: d.employerId,
      active: d.active,
    });
    return { xdr, networkPassphrase: config.networkPassphrase };
  });

  app.post("/api/tx/prepare-verify-employer", async (request, reply) => {
    const authAddr = requireWalletAuth(request, reply, config);
    if (reply.sent) return;
    if (!config.employerRegistryContractId) {
      return reply.code(400).send({ error: "EMPLOYER_REGISTRY_CONTRACT_ID not configured" });
    }
    const parsed = PrepareVerifyEmployerSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const d = parsed.data;
    if (authAddr && authAddr !== d.caller) {
      return reply.code(403).send({ error: "forbidden_caller_mismatch" });
    }
    const { xdr } = await buildVerifyEmployerTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      registryContractId: config.employerRegistryContractId,
      caller: d.caller,
      employerId: d.employerId,
      kybStatus: d.kybStatus,
      kybHash: d.kybHash,
    });
    return { xdr, networkPassphrase: config.networkPassphrase };
  });

  app.post("/api/tx/prepare-set-token-allowed", async (request, reply) => {
    const authAddr = requireWalletAuth(request, reply, config);
    if (reply.sent) return;
    if (!config.payrollTreasuryContractId) {
      return reply.code(400).send({ error: "PAYROLL_TREASURY_CONTRACT_ID not configured" });
    }
    const parsed = PrepareSetTokenAllowedSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const d = parsed.data;
    if (authAddr && authAddr !== d.admin) {
      return reply.code(403).send({ error: "forbidden_admin_mismatch" });
    }
    const { xdr } = await buildSetTokenAllowedTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      treasuryContractId: config.payrollTreasuryContractId,
      admin: d.admin,
      token: d.token,
      allowed: d.allowed,
    });
    return { xdr, networkPassphrase: config.networkPassphrase };
  });

  app.post("/api/tx/prepare-fund", async (request, reply) => {
    const authAddr = requireWalletAuth(request, reply, config);
    if (reply.sent) return;
    if (!config.payrollTreasuryContractId) {
      return reply.code(400).send({ error: "PAYROLL_TREASURY_CONTRACT_ID not configured" });
    }
    const parsed = PrepareFundSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    if (authAddr && authAddr !== parsed.data.employer) {
      return reply.code(403).send({ error: "forbidden_employer_mismatch" });
    }
    const token = parsed.data.token ?? config.tokenContractId;
    if (!token) {
      return reply.code(400).send({ error: "token_contract_id_required" });
    }
    const { xdr } = await buildFundTreasuryTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      treasuryContractId: config.payrollTreasuryContractId,
      employer: parsed.data.employer,
      token,
      amount: parsed.data.amountStroops,
    });
    return { xdr, networkPassphrase: config.networkPassphrase };
  });

  app.post("/api/tx/prepare-withdraw-surplus", async (request, reply) => {
    const authAddr = requireWalletAuth(request, reply, config);
    if (reply.sent) return;
    if (!config.payrollTreasuryContractId) {
      return reply.code(400).send({ error: "PAYROLL_TREASURY_CONTRACT_ID not configured" });
    }
    const parsed = PrepareFundSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    if (authAddr && authAddr !== parsed.data.employer) {
      return reply.code(403).send({ error: "forbidden_employer_mismatch" });
    }
    const token = parsed.data.token ?? config.tokenContractId;
    if (!token) {
      return reply.code(400).send({ error: "token_contract_id_required" });
    }
    const { xdr } = await buildWithdrawSurplusTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      treasuryContractId: config.payrollTreasuryContractId,
      employer: parsed.data.employer,
      token,
      amount: parsed.data.amountStroops,
    });
    return { xdr, networkPassphrase: config.networkPassphrase };
  });

  app.post("/api/tx/prepare-remit-tax", async (request, reply) => {
    const authAddr = requireWalletAuth(request, reply, config);
    if (reply.sent) return;
    if (!config.payrollTreasuryContractId) {
      return reply.code(400).send({ error: "PAYROLL_TREASURY_CONTRACT_ID not configured" });
    }
    const parsed = PrepareRemitTaxSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    if (authAddr && authAddr !== parsed.data.employer) {
      return reply.code(403).send({ error: "forbidden_employer_mismatch" });
    }
    const token = parsed.data.token ?? config.tokenContractId;
    if (!token) {
      return reply.code(400).send({ error: "token_contract_id_required" });
    }
    const { xdr } = await buildRemitTaxTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      treasuryContractId: config.payrollTreasuryContractId,
      employer: parsed.data.employer,
      token,
      recipient: parsed.data.recipient,
      amount: parsed.data.amountStroops,
    });
    return { xdr, networkPassphrase: config.networkPassphrase };
  });

  app.post("/api/tx/prepare-create-stream", async (request, reply) => {
    const authAddr = requireWalletAuth(request, reply, config);
    if (reply.sent) return;
    if (!config.payrollTreasuryContractId) {
      return reply.code(400).send({ error: "PAYROLL_TREASURY_CONTRACT_ID not configured" });
    }
    const parsed = PrepareCreateStreamSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const d = parsed.data;
    if (authAddr && authAddr !== d.employer) {
      return reply.code(403).send({ error: "forbidden_employer_mismatch" });
    }
    const token = d.token ?? config.tokenContractId;
    if (!token) {
      return reply.code(400).send({ error: "token_contract_id_required" });
    }
    if (d.employeeName || d.employeeCountry) {
      store.savePendingStreamMetadata({
        employerAddress: d.employer,
        employeeAddress: d.employee,
        employeeName: d.employeeName ?? `Worker ${d.employee.slice(0, 8)}`,
        employeeCountry: d.employeeCountry ?? "GLOBAL",
        withholdingBps: d.withholdingBps,
        ewaCapBps: d.ewaCapBps,
      });
    }
    const now = Math.floor(Date.now() / 1000);
    const startTime = now + d.startOffsetSecs;
    const endTime = startTime + d.periodDays * 86_400;
    const ratePerSecond = monthlySalaryToRatePerSecond(d.monthlyUsdc, d.periodDays);
    const { xdr } = await buildCreateStreamTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      treasuryContractId: config.payrollTreasuryContractId,
      employer: d.employer,
      employee: d.employee,
      token,
      ratePerSecond,
      startTime,
      endTime,
      withholdingBps: d.withholdingBps,
      ewaCapBps: d.ewaCapBps,
    });
    return { xdr, networkPassphrase: config.networkPassphrase };
  });

  app.post("/api/tx/prepare-withdraw", async (request, reply) => {
    const authAddr = requireWalletAuth(request, reply, config);
    if (reply.sent) return;
    if (!config.payrollTreasuryContractId) {
      return reply.code(400).send({ error: "PAYROLL_TREASURY_CONTRACT_ID not configured" });
    }
    const parsed = PrepareWithdrawSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const body = parsed.data;
    if (authAddr && authAddr !== body.employee) {
      return reply.code(403).send({ error: "forbidden_employee_mismatch" });
    }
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

  app.post("/api/tx/prepare-reconcile", async (request, reply) => {
    const authAddr = requireWalletAuth(request, reply, config);
    if (reply.sent) return;
    if (!config.payrollTreasuryContractId) {
      return reply.code(400).send({ error: "PAYROLL_TREASURY_CONTRACT_ID not configured" });
    }
    const parsed = PrepareReconcileSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    if (authAddr && authAddr !== parsed.data.caller) {
      return reply.code(403).send({ error: "forbidden_caller_mismatch" });
    }
    const { xdr } = await buildReconcileStreamTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      treasuryContractId: config.payrollTreasuryContractId,
      caller: parsed.data.caller,
      streamId: parsed.data.streamId,
    });
    return { xdr, networkPassphrase: config.networkPassphrase };
  });

  app.post("/api/tx/prepare-cancel", async (request, reply) => {
    const authAddr = requireWalletAuth(request, reply, config);
    if (reply.sent) return;
    if (!config.payrollTreasuryContractId) {
      return reply.code(400).send({ error: "PAYROLL_TREASURY_CONTRACT_ID not configured" });
    }
    const parsed = PrepareCancelSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    if (authAddr && authAddr !== parsed.data.employer) {
      return reply.code(403).send({ error: "forbidden_employer_mismatch" });
    }
    const { xdr } = await buildCancelStreamTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      treasuryContractId: config.payrollTreasuryContractId,
      employer: parsed.data.employer,
      streamId: parsed.data.streamId,
    });
    return { xdr, networkPassphrase: config.networkPassphrase };
  });

  app.post("/api/tx/prepare-set-yield-vault", async (request, reply) => {
    const authAddr = requireWalletAuth(request, reply, config);
    if (reply.sent) return;
    if (!config.payrollTreasuryContractId) {
      return reply.code(400).send({ error: "PAYROLL_TREASURY_CONTRACT_ID not configured" });
    }
    const parsed = PrepareSetYieldVaultSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    if (authAddr && authAddr !== parsed.data.admin) {
      return reply.code(403).send({ error: "forbidden_admin_mismatch" });
    }
    const token = parsed.data.token ?? config.tokenContractId;
    if (!token) return reply.code(400).send({ error: "TOKEN_CONTRACT_ID not configured" });
    const { xdr } = await buildSetYieldVaultTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      treasuryContractId: config.payrollTreasuryContractId,
      admin: parsed.data.admin,
      token,
      vault: parsed.data.vault,
    });
    return { xdr, networkPassphrase: config.networkPassphrase };
  });

  app.post("/api/tx/prepare-deploy-yield", async (request, reply) => {
    const authAddr = requireWalletAuth(request, reply, config);
    if (reply.sent) return;
    if (!config.payrollTreasuryContractId) {
      return reply.code(400).send({ error: "PAYROLL_TREASURY_CONTRACT_ID not configured" });
    }
    const parsed = PrepareDeployYieldSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    if (authAddr && authAddr !== parsed.data.employer) {
      return reply.code(403).send({ error: "forbidden_employer_mismatch" });
    }
    const token = parsed.data.token ?? config.tokenContractId;
    if (!token) return reply.code(400).send({ error: "TOKEN_CONTRACT_ID not configured" });
    const { xdr } = await buildDeployToYieldTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      treasuryContractId: config.payrollTreasuryContractId,
      employer: parsed.data.employer,
      token,
      amount: parsed.data.amountStroops,
    });
    return { xdr, networkPassphrase: config.networkPassphrase };
  });

  app.post("/api/tx/prepare-recall-yield", async (request, reply) => {
    const authAddr = requireWalletAuth(request, reply, config);
    if (reply.sent) return;
    if (!config.payrollTreasuryContractId) {
      return reply.code(400).send({ error: "PAYROLL_TREASURY_CONTRACT_ID not configured" });
    }
    const parsed = PrepareDeployYieldSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    if (authAddr && authAddr !== parsed.data.employer) {
      return reply.code(403).send({ error: "forbidden_employer_mismatch" });
    }
    const token = parsed.data.token ?? config.tokenContractId;
    if (!token) return reply.code(400).send({ error: "TOKEN_CONTRACT_ID not configured" });
    const { xdr } = await buildRecallFromYieldTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      treasuryContractId: config.payrollTreasuryContractId,
      employer: parsed.data.employer,
      token,
      amount: parsed.data.amountStroops,
    });
    return { xdr, networkPassphrase: config.networkPassphrase };
  });

  app.post("/api/tx/prepare-harvest-yield", async (request, reply) => {
    const authAddr = requireWalletAuth(request, reply, config);
    if (reply.sent) return;
    if (!config.payrollTreasuryContractId) {
      return reply.code(400).send({ error: "PAYROLL_TREASURY_CONTRACT_ID not configured" });
    }
    const parsed = PrepareHarvestYieldSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    if (authAddr && authAddr !== parsed.data.employer) {
      return reply.code(403).send({ error: "forbidden_employer_mismatch" });
    }
    const token = parsed.data.token ?? config.tokenContractId;
    if (!token) return reply.code(400).send({ error: "TOKEN_CONTRACT_ID not configured" });
    const { xdr } = await buildHarvestYieldTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      treasuryContractId: config.payrollTreasuryContractId,
      employer: parsed.data.employer,
      token,
      recipient: parsed.data.recipient,
    });
    return { xdr, networkPassphrase: config.networkPassphrase };
  });

  app.post("/api/tx/prepare-create-streams-batch", async (request, reply) => {
    const authAddr = requireWalletAuth(request, reply, config);
    if (reply.sent) return;
    if (!config.payrollTreasuryContractId) {
      return reply.code(400).send({ error: "PAYROLL_TREASURY_CONTRACT_ID not configured" });
    }
    const parsed = PrepareCreateStreamsBatchSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    if (authAddr && authAddr !== parsed.data.employer) {
      return reply.code(403).send({ error: "forbidden_employer_mismatch" });
    }
    const token = parsed.data.token ?? config.tokenContractId;
    if (!token) return reply.code(400).send({ error: "TOKEN_CONTRACT_ID not configured" });

    const now = Math.floor(Date.now() / 1000);
    const specs = parsed.data.streams.map((s) => {
      if (s.employeeName) {
        store.savePendingStreamMetadata({
          employerAddress: parsed.data.employer,
          employeeAddress: s.employee,
          employeeName: s.employeeName,
          employeeCountry: s.employeeCountry ?? "GLOBAL",
          withholdingBps: s.withholdingBps,
          ewaCapBps: s.ewaCapBps,
        });
      }
      return {
        employee: s.employee,
        ratePerSecond: monthlySalaryToRatePerSecond(s.monthlyUsdc).toString(),
        startTime: now - 30,
        endTime: now - 30 + s.periodDays * 86_400,
        withholdingBps: s.withholdingBps,
        ewaCapBps: s.ewaCapBps,
      };
    });

    const { xdr } = await buildCreateStreamsBatchTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      treasuryContractId: config.payrollTreasuryContractId,
      employer: parsed.data.employer,
      token,
      specs,
    });
    return { xdr, networkPassphrase: config.networkPassphrase };
  });

  app.post("/api/tx/prepare-reconcile-streams-batch", async (request, reply) => {
    const authAddr = requireWalletAuth(request, reply, config);
    if (reply.sent) return;
    if (!config.payrollTreasuryContractId) {
      return reply.code(400).send({ error: "PAYROLL_TREASURY_CONTRACT_ID not configured" });
    }
    const parsed = PrepareReconcileStreamsBatchSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    if (authAddr && authAddr !== parsed.data.caller) {
      return reply.code(403).send({ error: "forbidden_caller_mismatch" });
    }
    const { xdr } = await buildReconcileStreamsBatchTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      treasuryContractId: config.payrollTreasuryContractId,
      caller: parsed.data.caller,
      streamIds: parsed.data.streamIds,
    });
    return { xdr, networkPassphrase: config.networkPassphrase };
  });

  app.post("/api/tx/submit", async (request, reply) => {
    requireWalletAuth(request, reply, config);
    if (reply.sent) return;

    const idemKey = request.headers["idempotency-key"];
    if (typeof idemKey === "string" && idemKey.length > 0) {
      const cached = store.getIdempotencyRecord(idemKey, "POST", "/api/tx/submit");
      if (cached) {
        return reply
          .code(cached.statusCode)
          .type("application/json")
          .send(cached.responseJson);
      }
    }

    const parsed = SubmitTxSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const result = await submitSignedTx({
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      signedXdr: parsed.data.signedXdr,
    });
    if (result.status === "SUCCESS") {
      await indexer.pollOnce();
    }
    if (typeof idemKey === "string" && idemKey.length > 0) {
      store.saveIdempotencyRecord({
        key: idemKey,
        method: "POST",
        path: "/api/tx/submit",
        statusCode: 200,
        responseJson: JSON.stringify(result),
      });
    }
    return result;
  });

  app.get("/healthz", async () => ({
    ok: true,
    service: "chronopay-api",
    schemaVersion: store.getSchemaVersion(),
  }));

  app.get("/readyz", async (_request, reply) => {
    const status = indexer.getStatus();
    const schemaVersion = store.getSchemaVersion();
    const healthy = schemaVersion >= 2 && status.consecutiveErrors < 5;
    return reply.code(healthy ? 200 : 503).send({
      ready: healthy,
      schemaVersion,
      indexer: status,
    });
  });

  app.get("/metrics", async (_request, reply) => {
    const employers = store.listEmployers();
    const streams = store.listStreams();
    const activeStreams = streams.filter((s) => s.status === "Active").length;
    const status = indexer.getStatus();
    const lines = [
      `chronopay_employers_total ${employers.length}`,
      `chronopay_streams_total ${streams.length}`,
      `chronopay_streams_active ${activeStreams}`,
      `chronopay_indexer_last_ledger ${status.lastLedger}`,
      `chronopay_indexer_errors_total ${status.errorCount}`,
    ];
    return reply.type("text/plain; version=0.0.4").send(lines.join("\n"));
  });

  app.get("/api/auth/sep10", async (request, reply) => {
    const query = request.query as { account?: string };
    if (!query.account) {
      return reply.code(400).send({ error: "account query parameter is required" });
    }
    try {
      return buildSep10Challenge({
        serverSecret: config.sep10ServerSecret,
        clientAccount: query.account,
        homeDomain: config.homeDomain,
        webAuthDomain: config.webAuthDomain,
        networkPassphrase: config.networkPassphrase,
      });
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : "Invalid SEP-10 request",
      });
    }
  });

  app.post("/api/auth/sep10", async (request, reply) => {
    const parsed = Sep10VerifySchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    try {
      const serverPub = Keypair.fromSecret(config.sep10ServerSecret).publicKey();
      const verified = verifySep10Challenge({
        transactionXdr: parsed.data.transaction,
        serverPublicKey: serverPub,
        homeDomain: config.homeDomain,
        webAuthDomain: config.webAuthDomain,
        networkPassphrase: config.networkPassphrase,
      });
      return issueSessionToken(verified.clientAccount, config.sessionSecret);
    } catch (err) {
      return reply.code(401).send({
        error: err instanceof Error ? err.message : "SEP-10 verification failed",
      });
    }
  });

  app.get("/api/anchors/toml", async (request, reply) => {
    const query = request.query as { domain?: string };
    if (!query.domain) {
      return reply.code(400).send({ error: "domain query parameter is required" });
    }
    let safeDomain: string;
    try {
      safeDomain = assertSafeAnchorDomain(query.domain);
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : "Invalid anchor domain",
      });
    }
    try {
      return await discoverStellarToml(safeDomain);
    } catch (err) {
      return reply.code(502).send({
        error: err instanceof Error ? err.message : "Failed to discover anchor",
      });
    }
  });

  app.post("/api/anchors/sep24/withdraw", async (request, reply) => {
    requireWalletAuth(request, reply, config);
    if (reply.sent) return;
    const parsed = Sep24WithdrawSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    let safeDomain: string;
    try {
      safeDomain = assertSafeAnchorDomain(parsed.data.anchorDomain);
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : "Invalid anchor domain",
      });
    }
    try {
      const toml = await discoverStellarToml(safeDomain);
      if (!toml.transferServerSep24) {
        return reply.code(400).send({ error: "Anchor does not advertise TRANSFER_SERVER_SEP0024" });
      }
      return await initiateSep24Withdraw({
        transferServerUrl: toml.transferServerSep24,
        assetCode: parsed.data.assetCode,
        account: parsed.data.account,
        jwtToken: parsed.data.jwtToken,
        amount: parsed.data.amount,
      });
    } catch (err) {
      return reply.code(502).send({
        error: err instanceof Error ? err.message : "SEP-24 withdraw initiation failed",
      });
    }
  });

  app.get("/api/anchors/sep24/info", async (request, reply) => {
    const query = request.query as { domain?: string };
    if (!query.domain) {
      return reply.code(400).send({ error: "domain query parameter is required" });
    }
    let safeDomain: string;
    try {
      safeDomain = assertSafeAnchorDomain(query.domain);
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : "Invalid anchor domain",
      });
    }
    try {
      const toml = await discoverStellarToml(safeDomain);
      if (!toml.transferServerSep24) {
        return reply.code(400).send({ error: "Anchor does not advertise TRANSFER_SERVER_SEP0024" });
      }
      return await getSep24Info({ transferServerUrl: toml.transferServerSep24 });
    } catch (err) {
      return reply.code(502).send({
        error: err instanceof Error ? err.message : "SEP-24 info lookup failed",
      });
    }
  });

  app.post("/api/anchors/sep10/challenge", async (request, reply) => {
    const parsed = AnchorSep10ChallengeSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    let safeDomain: string;
    try {
      safeDomain = assertSafeAnchorDomain(parsed.data.anchorDomain);
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : "Invalid anchor domain",
      });
    }
    try {
      const toml = await discoverStellarToml(safeDomain);
      if (!toml.webAuthEndpoint) {
        return reply.code(400).send({ error: "Anchor does not advertise WEB_AUTH_ENDPOINT" });
      }
      const res = await requestAnchorSep10Challenge({
        webAuthEndpoint: toml.webAuthEndpoint,
        account: parsed.data.account,
        homeDomain: toml.homeDomain,
      });
      return {
        transaction: res.transaction,
        networkPassphrase: res.network_passphrase ?? config.networkPassphrase,
        webAuthEndpoint: toml.webAuthEndpoint,
      };
    } catch (err) {
      return reply.code(502).send({
        error: err instanceof Error ? err.message : "Anchor SEP-10 challenge failed",
      });
    }
  });

  app.post("/api/anchors/sep10/token", async (request, reply) => {
    const parsed = AnchorSep10TokenSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    let safeDomain: string;
    try {
      safeDomain = assertSafeAnchorDomain(parsed.data.anchorDomain);
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : "Invalid anchor domain",
      });
    }
    try {
      const toml = await discoverStellarToml(safeDomain);
      if (!toml.webAuthEndpoint) {
        return reply.code(400).send({ error: "Anchor does not advertise WEB_AUTH_ENDPOINT" });
      }
      return await submitAnchorSep10Challenge({
        webAuthEndpoint: toml.webAuthEndpoint,
        transaction: parsed.data.signedTransaction,
      });
    } catch (err) {
      return reply.code(502).send({
        error: err instanceof Error ? err.message : "Anchor SEP-10 token exchange failed",
      });
    }
  });

  app.get("/api/anchors/sep24/transaction", async (request, reply) => {
    const query = request.query as { domain?: string; id?: string };
    const jwtToken = request.headers["x-anchor-token"];
    if (!query.domain || !query.id) {
      return reply.code(400).send({ error: "domain and id query parameters are required" });
    }
    if (typeof jwtToken !== "string" || !jwtToken.trim()) {
      return reply.code(400).send({ error: "x-anchor-token header is required" });
    }
    let safeDomain: string;
    try {
      safeDomain = assertSafeAnchorDomain(query.domain);
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : "Invalid anchor domain",
      });
    }
    try {
      const toml = await discoverStellarToml(safeDomain);
      if (!toml.transferServerSep24) {
        return reply.code(400).send({ error: "Anchor does not advertise TRANSFER_SERVER_SEP0024" });
      }
      const transaction = await getSep24Transaction({
        transferServerUrl: toml.transferServerSep24,
        id: query.id,
        jwtToken: jwtToken.trim(),
      });
      return { transaction };
    } catch (err) {
      return reply.code(502).send({
        error: err instanceof Error ? err.message : "SEP-24 transaction lookup failed",
      });
    }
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
