import { DatabaseSync } from "node:sqlite";
import { monthlySalaryToRatePerSecond } from "@chronopay/sdk";

export interface EmployerRow {
  id: number;
  chain_employer_id: number | null;
  owner: string;
  name: string;
  jurisdiction: string;
  deposited: string;
  reserved: string;
  tax_withheld: string;
  yield_principal: string;
  yield_earned: string;
  yield_updated_at: number;
  active: number;
  created_at: number;
}

export interface StreamMetadataRow {
  id: number;
  employer_address: string;
  employee_address: string;
  employee_name: string;
  employee_country: string;
  withholding_bps: number | null;
  ewa_cap_bps: number | null;
  consumed: number;
  created_at: number;
}

export interface StreamRow {
  id: number;
  employer_id: number;
  employer_address: string;
  employee_name: string;
  employee_country: string;
  employee_address: string;
  rate_per_second: string;
  start_time: number;
  end_time: number;
  withholding_bps: number;
  ewa_cap_bps: number;
  total_allocation: string;
  net_withdrawn: string;
  tax_accounted: string;
  status: "Active" | "Reconciled" | "Cancelled";
  cancelled_at: number | null;
  created_at: number;
}

export interface WithdrawalRow {
  id: number;
  stream_id: number;
  employee_address: string;
  requested_net: string;
  payout: string;
  fee: string;
  tx_hash: string;
  mode: "soroban" | "sandbox";
  created_at: number;
}

export interface ReconciliationRow {
  id: number;
  stream_id: number;
  employee_address: string;
  final_net_paid: string;
  tax_withheld: string;
  status: string;
  tx_hash: string;
  created_at: number;
}

export interface ChainEventRow {
  id: number;
  event_id: string | null;
  ledger: number;
  contract_id: string;
  event_type: string;
  payload_json: string;
  created_at: number;
}

export class PayrollStore {
  public readonly db: DatabaseSync;

  constructor(dbPath: string, options: { seedDemo?: boolean } = {}) {
    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
    }
    this.migrate();
    if (options.seedDemo) {
      this.seedDemoData();
    }
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS employers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        chain_employer_id INTEGER,
        owner TEXT NOT NULL,
        name TEXT NOT NULL,
        jurisdiction TEXT NOT NULL,
        deposited TEXT NOT NULL,
        reserved TEXT NOT NULL DEFAULT '0',
        tax_withheld TEXT NOT NULL DEFAULT '0',
        active INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS stream_metadata (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        employer_address TEXT NOT NULL,
        employee_address TEXT NOT NULL,
        employee_name TEXT NOT NULL,
        employee_country TEXT NOT NULL,
        withholding_bps INTEGER,
        ewa_cap_bps INTEGER,
        consumed INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS streams (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        employer_id INTEGER NOT NULL,
        employer_address TEXT NOT NULL,
        employee_name TEXT NOT NULL,
        employee_country TEXT NOT NULL,
        employee_address TEXT NOT NULL,
        rate_per_second TEXT NOT NULL,
        start_time INTEGER NOT NULL,
        end_time INTEGER NOT NULL,
        withholding_bps INTEGER NOT NULL,
        ewa_cap_bps INTEGER NOT NULL,
        total_allocation TEXT NOT NULL,
        net_withdrawn TEXT NOT NULL DEFAULT '0',
        tax_accounted TEXT NOT NULL DEFAULT '0',
        status TEXT NOT NULL DEFAULT 'Active',
        cancelled_at INTEGER,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS withdrawals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        stream_id INTEGER NOT NULL,
        employee_address TEXT NOT NULL,
        requested_net TEXT NOT NULL,
        payout TEXT NOT NULL,
        fee TEXT NOT NULL,
        tx_hash TEXT NOT NULL,
        mode TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS reconciliations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        stream_id INTEGER NOT NULL,
        employee_address TEXT NOT NULL,
        final_net_paid TEXT NOT NULL,
        tax_withheld TEXT NOT NULL,
        status TEXT NOT NULL,
        tx_hash TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS chain_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT UNIQUE,
        ledger INTEGER NOT NULL,
        contract_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS indexer_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    // Safe migrations for pre-existing SQLite databases
    for (const stmt of [
      "ALTER TABLE employers ADD COLUMN chain_employer_id INTEGER",
      "ALTER TABLE streams ADD COLUMN cancelled_at INTEGER",
      "ALTER TABLE reconciliations ADD COLUMN tx_hash TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE chain_events ADD COLUMN event_id TEXT",
    ]) {
      try {
        this.db.exec(stmt);
      } catch {
        // Column already exists
      }
    }
    this.db.exec(
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_employers_chain_id ON employers(chain_employer_id)",
    );
    this.db.exec(
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_chain_events_event_id ON chain_events(event_id)",
    );

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS employer_treasuries (
        employer_address TEXT NOT NULL,
        token_address TEXT NOT NULL,
        deposited TEXT NOT NULL DEFAULT '0',
        reserved TEXT NOT NULL DEFAULT '0',
        tax_withheld TEXT NOT NULL DEFAULT '0',
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (employer_address, token_address)
      );

      CREATE TABLE IF NOT EXISTS idempotency_keys (
        key TEXT PRIMARY KEY,
        method TEXT NOT NULL,
        path TEXT NOT NULL,
        status_code INTEGER NOT NULL,
        response_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);

    const applyColumn = (sql: string) => {
      try {
        this.db.exec(sql);
      } catch {
        // Column already exists
      }
    };
    applyColumn(
      "ALTER TABLE employers ADD COLUMN kyb_status TEXT NOT NULL DEFAULT 'Verified'",
    );
    applyColumn(
      "ALTER TABLE employers ADD COLUMN kyb_hash TEXT NOT NULL DEFAULT ''",
    );
    applyColumn(
      "ALTER TABLE streams ADD COLUMN token_address TEXT NOT NULL DEFAULT ''",
    );
    applyColumn(
      "ALTER TABLE employers ADD COLUMN yield_principal TEXT NOT NULL DEFAULT '0'",
    );
    applyColumn(
      "ALTER TABLE employers ADD COLUMN yield_earned TEXT NOT NULL DEFAULT '0'",
    );
    applyColumn(
      "ALTER TABLE employers ADD COLUMN yield_updated_at INTEGER NOT NULL DEFAULT 0",
    );

    const now = Math.floor(Date.now() / 1000);
    this.db
      .prepare(
        "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
      )
      .run(1, "v1_base_schema", now);
    this.db
      .prepare(
        "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
      )
      .run(2, "v2_kyb_multitoken_idempotency", now);
    this.db
      .prepare(
        "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
      )
      .run(3, "v3_yield_treasury_columns", now);
  }

  getSchemaVersion(): number {
    const row = this.db
      .prepare("SELECT MAX(version) as v FROM schema_migrations")
      .get() as { v: number | null } | undefined;
    return row?.v ?? 0;
  }

  getIdempotencyRecord(
    key: string,
    method: string,
    path: string,
  ): { statusCode: number; responseJson: string } | null {
    const row = this.db
      .prepare(
        "SELECT status_code, response_json FROM idempotency_keys WHERE key = ? AND method = ? AND path = ?",
      )
      .get(key, method, path) as
      | { status_code: number; response_json: string }
      | undefined;
    if (!row) return null;
    return {
      statusCode: row.status_code,
      responseJson: row.response_json,
    };
  }

  saveIdempotencyRecord(input: {
    key: string;
    method: string;
    path: string;
    statusCode: number;
    responseJson: string;
  }): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO idempotency_keys (key, method, path, status_code, response_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.key,
        input.method,
        input.path,
        input.statusCode,
        input.responseJson,
        Math.floor(Date.now() / 1000),
      );
  }

  projectEmployerKyb(input: {
    employerId: number;
    kybStatus: string;
    kybHash: string;
  }): void {
    this.db
      .prepare(
        "UPDATE employers SET kyb_status = ?, kyb_hash = ? WHERE chain_employer_id = ? OR id = ?",
      )
      .run(input.kybStatus, input.kybHash, input.employerId, input.employerId);
  }

  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // Ignore rollback error if transaction already closed
      }
      throw err;
    }
  }

  private seedDemoData(): void {
    const row = this.db
      .prepare("SELECT COUNT(*) as cnt FROM employers")
      .get() as { cnt: number };
    if (row.cnt > 0) return;

    const now = Math.floor(Date.now() / 1000);
    const employerAddr =
      "GBEMPLOYERCHRONOPAYTREASURYXXXXXXXXXXXXXXXXXXXXXXXXXXXXX";

    const periodDays = 30;
    const duration = periodDays * 86_400;
    const start10DaysAgo = now - 10 * 86_400;

    const workers = [
      {
        name: "Chidi Okafor",
        country: "NG",
        address: "GEMPLOYEE1CHIDICHRONOPAYXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX",
        monthlyUsdc: 3600,
        withholdingBps: 1500,
        ewaCapBps: 8000,
      },
      {
        name: "Lucia Fernandez",
        country: "AR",
        address: "GEMPLOYEE2LUCIACHRONOPAYXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX",
        monthlyUsdc: 4200,
        withholdingBps: 1800,
        ewaCapBps: 8000,
      },
      {
        name: "Marco Santos",
        country: "PH",
        address: "GEMPLOYEE3MARCOCHRONOPAYXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX",
        monthlyUsdc: 2800,
        withholdingBps: 1200,
        ewaCapBps: 8000,
      },
    ];

    let totalReserved = 0n;
    const preparedStreams = workers.map((w) => {
      const rate = monthlySalaryToRatePerSecond(w.monthlyUsdc, periodDays);
      const alloc = rate * BigInt(duration);
      totalReserved += alloc;
      return { ...w, rate, alloc };
    });

    // $25,000 USDC treasury
    const initialTreasury = 250_000_000_000n;
    const empRes = this.db
      .prepare(
        `INSERT INTO employers (owner, name, jurisdiction, deposited, reserved, tax_withheld, active, created_at)
         VALUES (?, ?, ?, ?, ?, '0', 1, ?)`,
      )
      .run(
        employerAddr,
        "Horizon Remote Labs",
        "US-DE",
        initialTreasury.toString(),
        totalReserved.toString(),
        now,
      );

    const empId = Number(empRes.lastInsertRowid);
    const insertStream = this.db.prepare(`
      INSERT INTO streams
      (employer_id, employer_address, employee_name, employee_country, employee_address, rate_per_second, start_time, end_time, withholding_bps, ewa_cap_bps, total_allocation, net_withdrawn, tax_accounted, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '0', '0', 'Active', ?)
    `);

    for (const s of preparedStreams) {
      insertStream.run(
        empId,
        employerAddr,
        s.name,
        s.country,
        s.address,
        s.rate.toString(),
        start10DaysAgo,
        start10DaysAgo + duration,
        s.withholdingBps,
        s.ewaCapBps,
        s.alloc.toString(),
        now,
      );
    }
  }

  listEmployers(): EmployerRow[] {
    return this.db
      .prepare("SELECT * FROM employers ORDER BY id ASC")
      .all() as unknown as EmployerRow[];
  }

  getEmployer(id: number): EmployerRow | undefined {
    return this.db
      .prepare("SELECT * FROM employers WHERE id = ?")
      .get(id) as unknown as EmployerRow | undefined;
  }

  getEmployerByOwner(owner: string): EmployerRow | undefined {
    return this.db
      .prepare("SELECT * FROM employers WHERE owner = ? ORDER BY id ASC LIMIT 1")
      .get(owner) as unknown as EmployerRow | undefined;
  }

  getEmployerByChainId(chainEmployerId: number): EmployerRow | undefined {
    return this.db
      .prepare("SELECT * FROM employers WHERE chain_employer_id = ? LIMIT 1")
      .get(chainEmployerId) as unknown as EmployerRow | undefined;
  }

  savePendingStreamMetadata(input: {
    employerAddress: string;
    employeeAddress: string;
    employeeName: string;
    employeeCountry: string;
    withholdingBps?: number;
    ewaCapBps?: number;
  }): void {
    const now = Math.floor(Date.now() / 1000);
    this.db
      .prepare(
        `INSERT INTO stream_metadata
         (employer_address, employee_address, employee_name, employee_country, withholding_bps, ewa_cap_bps, consumed, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
      )
      .run(
        input.employerAddress,
        input.employeeAddress,
        input.employeeName,
        input.employeeCountry,
        input.withholdingBps ?? null,
        input.ewaCapBps ?? null,
        now,
      );
  }

  consumePendingStreamMetadata(
    employerAddress: string,
    employeeAddress: string,
  ): StreamMetadataRow | undefined {
    const row = this.db
      .prepare(
        `SELECT * FROM stream_metadata
         WHERE employer_address = ? AND employee_address = ? AND consumed = 0
         ORDER BY id DESC LIMIT 1`,
      )
      .get(employerAddress, employeeAddress) as unknown as StreamMetadataRow | undefined;
    if (row) {
      this.db
        .prepare("UPDATE stream_metadata SET consumed = 1 WHERE id = ?")
        .run(row.id);
    }
    return row;
  }

  fundEmployer(id: number, amount: bigint): EmployerRow {
    const emp = this.getEmployer(id);
    if (!emp) throw new Error("Employer not found");
    const next = (BigInt(emp.deposited) + amount).toString();
    this.db
      .prepare("UPDATE employers SET deposited = ? WHERE id = ?")
      .run(next, id);
    return this.getEmployer(id)!;
  }

  listStreams(): StreamRow[] {
    return this.db
      .prepare("SELECT * FROM streams ORDER BY id DESC")
      .all() as unknown as StreamRow[];
  }

  getStream(id: number): StreamRow | undefined {
    return this.db
      .prepare("SELECT * FROM streams WHERE id = ?")
      .get(id) as unknown as StreamRow | undefined;
  }

  listWithdrawals(limit = 50): WithdrawalRow[] {
    return this.db
      .prepare("SELECT * FROM withdrawals ORDER BY id DESC LIMIT ?")
      .all(limit) as unknown as WithdrawalRow[];
  }

  listReconciliations(limit = 50): ReconciliationRow[] {
    return this.db
      .prepare("SELECT * FROM reconciliations ORDER BY id DESC LIMIT ?")
      .all(limit) as unknown as ReconciliationRow[];
  }

  listEvents(limit = 50): ChainEventRow[] {
    return this.db
      .prepare("SELECT * FROM chain_events ORDER BY id DESC LIMIT ?")
      .all(limit) as unknown as ChainEventRow[];
  }

  insertChainEvent(input: {
    eventId?: string;
    ledger: number;
    contractId: string;
    eventType: string;
    payload: unknown;
  }): { row: ChainEventRow | null; inserted: boolean } {
    const now = Math.floor(Date.now() / 1000);
    const res = this.db
      .prepare(
        "INSERT OR IGNORE INTO chain_events (event_id, ledger, contract_id, event_type, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(
        input.eventId ?? null,
        input.ledger,
        input.contractId,
        input.eventType,
        JSON.stringify(input.payload),
        now,
      );
    if (res.changes === 0) {
      return { row: null, inserted: false };
    }
    const row = this.db
      .prepare("SELECT * FROM chain_events WHERE id = ?")
      .get(Number(res.lastInsertRowid)) as unknown as ChainEventRow;
    return { row, inserted: true };
  }

  private ensureEmployerByOwner(owner: string, timestamp: number): EmployerRow {
    const existing = this.getEmployerByOwner(owner);
    if (existing) return existing;
    const res = this.db
      .prepare(
        `INSERT INTO employers (owner, name, jurisdiction, deposited, reserved, tax_withheld, active, created_at)
         VALUES (?, ?, 'GLOBAL', '0', '0', '0', 1, ?)`,
      )
      .run(owner, `Employer ${owner.slice(0, 8)}`, timestamp);
    return this.getEmployer(Number(res.lastInsertRowid))!;
  }

  projectEmployerRegistered(input: {
    employerId: number;
    owner: string;
    name: string;
    jurisdiction: string;
    active?: boolean;
    timestamp: number;
  }): void {
    const existing =
      this.getEmployerByChainId(input.employerId) ??
      this.getEmployerByOwner(input.owner);
    if (existing) {
      this.db
        .prepare(
          "UPDATE employers SET chain_employer_id = ?, owner = ?, name = ?, jurisdiction = ?, active = ? WHERE id = ?",
        )
        .run(
          input.employerId,
          input.owner,
          input.name,
          input.jurisdiction,
          input.active === false ? 0 : 1,
          existing.id,
        );
      return;
    }
    this.db
      .prepare(
        `INSERT INTO employers (chain_employer_id, owner, name, jurisdiction, deposited, reserved, tax_withheld, active, created_at)
         VALUES (?, ?, ?, ?, '0', '0', '0', ?, ?)`,
      )
      .run(
        input.employerId,
        input.owner,
        input.name,
        input.jurisdiction,
        input.active === false ? 0 : 1,
        input.timestamp,
      );
  }

  projectEmployerUpdated(input: {
    employerId: number;
    name: string;
    jurisdiction: string;
  }): void {
    this.db
      .prepare(
        "UPDATE employers SET name = ?, jurisdiction = ? WHERE chain_employer_id = ? OR id = ?",
      )
      .run(input.name, input.jurisdiction, input.employerId, input.employerId);
  }

  projectEmployerStatus(input: { employerId: number; active: boolean }): void {
    this.db
      .prepare(
        "UPDATE employers SET active = ? WHERE chain_employer_id = ? OR id = ?",
      )
      .run(input.active ? 1 : 0, input.employerId, input.employerId);
  }

  projectTreasuryFunded(input: {
    employer: string;
    newDeposited: string;
    timestamp: number;
  }): void {
    const emp = this.ensureEmployerByOwner(input.employer, input.timestamp);
    this.db
      .prepare("UPDATE employers SET deposited = ? WHERE id = ?")
      .run(input.newDeposited, emp.id);
  }

  projectSurplusWithdrawn(input: {
    employer: string;
    remainingDeposited: string;
    timestamp: number;
  }): void {
    const emp = this.ensureEmployerByOwner(input.employer, input.timestamp);
    this.db
      .prepare("UPDATE employers SET deposited = ? WHERE id = ?")
      .run(input.remainingDeposited, emp.id);
  }

  projectTaxRemitted(input: {
    employer: string;
    amount: string;
    remainingTaxWithheld: string;
    timestamp: number;
  }): void {
    const emp = this.ensureEmployerByOwner(input.employer, input.timestamp);
    const nextDeposited = BigInt(emp.deposited) - BigInt(input.amount);
    this.db
      .prepare("UPDATE employers SET deposited = ?, tax_withheld = ? WHERE id = ?")
      .run(
        (nextDeposited > 0n ? nextDeposited : 0n).toString(),
        input.remainingTaxWithheld,
        emp.id,
      );
  }

  projectYieldDeposited(input: {
    employer: string;
    yieldPrincipal: string;
    timestamp: number;
  }): void {
    const emp = this.ensureEmployerByOwner(input.employer, input.timestamp);
    this.db
      .prepare(
        "UPDATE employers SET yield_principal = ?, yield_updated_at = ? WHERE id = ?",
      )
      .run(input.yieldPrincipal, input.timestamp, emp.id);
  }

  projectYieldRecalled(input: {
    employer: string;
    yieldPrincipal: string;
    timestamp: number;
  }): void {
    const emp = this.ensureEmployerByOwner(input.employer, input.timestamp);
    this.db
      .prepare(
        "UPDATE employers SET yield_principal = ?, yield_updated_at = ? WHERE id = ?",
      )
      .run(input.yieldPrincipal, input.timestamp, emp.id);
  }

  projectYieldHarvested(input: {
    employer: string;
    amount: string;
    timestamp: number;
  }): void {
    const emp = this.ensureEmployerByOwner(input.employer, input.timestamp);
    const nextEarned = (
      BigInt(emp.yield_earned ?? "0") + BigInt(input.amount)
    ).toString();
    this.db
      .prepare(
        "UPDATE employers SET yield_earned = ?, yield_updated_at = ? WHERE id = ?",
      )
      .run(nextEarned, input.timestamp, emp.id);
  }

  autoRecallIfNeeded(employerId: number, needed: bigint): bigint {
    const emp = this.getEmployer(employerId);
    if (!emp) return 0n;
    const deposited = BigInt(emp.deposited);
    const principal = BigInt(emp.yield_principal ?? "0");
    const liquid = deposited - principal;
    if (needed <= liquid || principal <= 0n) return principal;
    const shortfall = needed - liquid;
    const recalled = shortfall > principal ? principal : shortfall;
    const nextPrincipal = principal - recalled;
    this.db
      .prepare(
        "UPDATE employers SET yield_principal = ?, yield_updated_at = ? WHERE id = ?",
      )
      .run(nextPrincipal.toString(), Math.floor(Date.now() / 1000), employerId);
    return nextPrincipal;
  }

  deployEmployerYield(id: number, amount: bigint): EmployerRow {
    const emp = this.getEmployer(id);
    if (!emp) throw new Error("Employer not found");
    const liquid = BigInt(emp.deposited) - BigInt(emp.yield_principal ?? "0");
    if (amount > liquid) {
      throw new Error("Insufficient liquid balance to deploy to yield");
    }
    const nextPrincipal = (BigInt(emp.yield_principal ?? "0") + amount).toString();
    const now = Math.floor(Date.now() / 1000);
    this.db
      .prepare(
        "UPDATE employers SET yield_principal = ?, yield_updated_at = ? WHERE id = ?",
      )
      .run(nextPrincipal, now, id);
    return this.getEmployer(id)!;
  }

  recallEmployerYield(id: number, amount: bigint): EmployerRow {
    const emp = this.getEmployer(id);
    if (!emp) throw new Error("Employer not found");
    const principal = BigInt(emp.yield_principal ?? "0");
    if (amount > principal) {
      throw new Error("Insufficient yield principal to recall");
    }
    const nextPrincipal = (principal - amount).toString();
    const now = Math.floor(Date.now() / 1000);
    this.db
      .prepare(
        "UPDATE employers SET yield_principal = ?, yield_updated_at = ? WHERE id = ?",
      )
      .run(nextPrincipal, now, id);
    return this.getEmployer(id)!;
  }

  harvestEmployerYield(id: number): { employer: EmployerRow; harvested: string } {
    const emp = this.getEmployer(id);
    if (!emp) throw new Error("Employer not found");
    const principal = BigInt(emp.yield_principal ?? "0");
    if (principal <= 0n) {
      return { employer: emp, harvested: "0" };
    }
    const now = Math.floor(Date.now() / 1000);
    const elapsed = BigInt(Math.max(1, now - (emp.yield_updated_at || now - 86_400)));
    // Simulated 5.5% APY; ensure at least 0.01% demo yield if elapsed is small
    const apyYield = (principal * 550n * elapsed) / (10_000n * 31_536_000n);
    const minDemoYield = principal / 10_000n;
    const harvested = apyYield > minDemoYield ? apyYield : minDemoYield;
    const nextEarned = (BigInt(emp.yield_earned ?? "0") + harvested).toString();
    this.db
      .prepare(
        "UPDATE employers SET yield_earned = ?, yield_updated_at = ? WHERE id = ?",
      )
      .run(nextEarned, now, id);
    return { employer: this.getEmployer(id)!, harvested: harvested.toString() };
  }

  projectStreamCreated(input: {
    streamId: number;
    employer: string;
    employee: string;
    ratePerSecond: string;
    startTime: number;
    endTime: number;
    totalAllocation: string;
    employeeName?: string;
    employeeCountry?: string;
    withholdingBps?: number;
    ewaCapBps?: number;
    timestamp: number;
  }): void {
    const emp = this.ensureEmployerByOwner(input.employer, input.timestamp);
    const existing = this.getStream(input.streamId);
    if (!existing) {
      const meta = this.consumePendingStreamMetadata(input.employer, input.employee);
      const withholdingBps = input.withholdingBps ?? meta?.withholding_bps ?? 1500;
      const ewaCapBps = input.ewaCapBps ?? meta?.ewa_cap_bps ?? 8000;
      const employeeName =
        input.employeeName ??
        meta?.employee_name ??
        `Worker ${input.employee.slice(0, 8)}`;
      const employeeCountry =
        input.employeeCountry ?? meta?.employee_country ?? "GLOBAL";

      const nextReserved = (BigInt(emp.reserved) + BigInt(input.totalAllocation)).toString();
      this.db
        .prepare("UPDATE employers SET reserved = ? WHERE id = ?")
        .run(nextReserved, emp.id);
      this.db
        .prepare(
          `INSERT INTO streams
           (id, employer_id, employer_address, employee_name, employee_country, employee_address, rate_per_second, start_time, end_time, withholding_bps, ewa_cap_bps, total_allocation, net_withdrawn, tax_accounted, status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '0', '0', 'Active', ?)`,
        )
        .run(
          input.streamId,
          emp.id,
          input.employer,
          employeeName,
          employeeCountry,
          input.employee,
          input.ratePerSecond,
          input.startTime,
          input.endTime,
          withholdingBps,
          ewaCapBps,
          input.totalAllocation,
          input.timestamp,
        );
    }
  }

  upsertHydratedTreasury(input: {
    employer: string;
    deposited: string;
    reserved: string;
    taxWithheld: string;
    yieldPrincipal?: string;
    timestamp: number;
  }): EmployerRow {
    const emp = this.ensureEmployerByOwner(input.employer, input.timestamp);
    if (input.yieldPrincipal !== undefined) {
      this.db
        .prepare(
          "UPDATE employers SET deposited = ?, reserved = ?, tax_withheld = ?, yield_principal = ? WHERE id = ?",
        )
        .run(
          input.deposited,
          input.reserved,
          input.taxWithheld,
          input.yieldPrincipal,
          emp.id,
        );
    } else {
      this.db
        .prepare(
          "UPDATE employers SET deposited = ?, reserved = ?, tax_withheld = ? WHERE id = ?",
        )
        .run(input.deposited, input.reserved, input.taxWithheld, emp.id);
    }
    return this.getEmployer(emp.id)!;
  }

  upsertHydratedStream(input: {
    streamId: number;
    employer: string;
    employee: string;
    ratePerSecond: string;
    startTime: number;
    endTime: number;
    withholdingBps: number;
    ewaCapBps: number;
    totalAllocation: string;
    netWithdrawn: string;
    taxAccounted: string;
    status: "Active" | "Reconciled" | "Cancelled";
    timestamp: number;
  }): void {
    const emp = this.ensureEmployerByOwner(input.employer, input.timestamp);
    const existing = this.getStream(input.streamId);
    if (existing) {
      this.db
        .prepare(
          `UPDATE streams
           SET employer_id = ?, employer_address = ?, employee_address = ?,
               rate_per_second = ?, start_time = ?, end_time = ?,
               withholding_bps = ?, ewa_cap_bps = ?, total_allocation = ?,
               net_withdrawn = ?, tax_accounted = ?, status = ?
           WHERE id = ?`,
        )
        .run(
          emp.id,
          input.employer,
          input.employee,
          input.ratePerSecond,
          input.startTime,
          input.endTime,
          input.withholdingBps,
          input.ewaCapBps,
          input.totalAllocation,
          input.netWithdrawn,
          input.taxAccounted,
          input.status,
          input.streamId,
        );
      return;
    }

    const meta = this.consumePendingStreamMetadata(input.employer, input.employee);
    this.db
      .prepare(
        `INSERT INTO streams
         (id, employer_id, employer_address, employee_name, employee_country, employee_address, rate_per_second, start_time, end_time, withholding_bps, ewa_cap_bps, total_allocation, net_withdrawn, tax_accounted, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.streamId,
        emp.id,
        input.employer,
        meta?.employee_name ?? `Worker ${input.employee.slice(0, 8)}`,
        meta?.employee_country ?? "GLOBAL",
        input.employee,
        input.ratePerSecond,
        input.startTime,
        input.endTime,
        input.withholdingBps,
        input.ewaCapBps,
        input.totalAllocation,
        input.netWithdrawn,
        input.taxAccounted,
        input.status,
        input.timestamp,
      );
  }

  projectWageWithdrawn(input: {
    streamId: number;
    employee: string;
    requestedNet: string;
    payout: string;
    fee: string;
    totalNetWithdrawn: string;
    txHash: string;
    timestamp: number;
  }): void {
    const stream = this.getStream(input.streamId);
    if (stream) {
      const draw = BigInt(input.requestedNet);
      this.db
        .prepare("UPDATE streams SET net_withdrawn = ? WHERE id = ?")
        .run(input.totalNetWithdrawn, stream.id);
      const emp = this.getEmployer(stream.employer_id);
      if (emp) {
        const nextDeposited = BigInt(emp.deposited) - draw;
        const nextReserved = BigInt(emp.reserved) - draw;
        this.db
          .prepare("UPDATE employers SET deposited = ?, reserved = ? WHERE id = ?")
          .run(
            (nextDeposited > 0n ? nextDeposited : 0n).toString(),
            (nextReserved > 0n ? nextReserved : 0n).toString(),
            emp.id,
          );
      }
    }
    this.db
      .prepare(
        `INSERT INTO withdrawals (stream_id, employee_address, requested_net, payout, fee, tx_hash, mode, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'soroban', ?)`,
      )
      .run(
        input.streamId,
        input.employee,
        input.requestedNet,
        input.payout,
        input.fee,
        input.txHash,
        input.timestamp,
      );
  }

  projectStreamReconciled(input: {
    streamId: number;
    employee: string;
    finalNetPaid: string;
    taxWithheld: string;
    txHash: string;
    timestamp: number;
  }): void {
    const stream = this.getStream(input.streamId);
    if (stream) {
      const remainingReserved =
        BigInt(stream.total_allocation) - BigInt(stream.net_withdrawn);
      const nextNetWithdrawn =
        BigInt(stream.net_withdrawn) + BigInt(input.finalNetPaid);
      const emp = this.getEmployer(stream.employer_id);
      if (emp) {
        const nextDeposited = BigInt(emp.deposited) - BigInt(input.finalNetPaid);
        const nextReserved = BigInt(emp.reserved) - remainingReserved;
        const nextTax = BigInt(emp.tax_withheld) + BigInt(input.taxWithheld);
        this.db
          .prepare(
            "UPDATE employers SET deposited = ?, reserved = ?, tax_withheld = ? WHERE id = ?",
          )
          .run(
            (nextDeposited > 0n ? nextDeposited : 0n).toString(),
            (nextReserved > 0n ? nextReserved : 0n).toString(),
            nextTax.toString(),
            emp.id,
          );
      }
      this.db
        .prepare(
          "UPDATE streams SET net_withdrawn = ?, tax_accounted = ?, status = 'Reconciled' WHERE id = ?",
        )
        .run(nextNetWithdrawn.toString(), input.taxWithheld, stream.id);
    }
    this.db
      .prepare(
        `INSERT INTO reconciliations (stream_id, employee_address, final_net_paid, tax_withheld, status, tx_hash, created_at)
         VALUES (?, ?, ?, ?, 'Reconciled', ?, ?)`,
      )
      .run(
        input.streamId,
        input.employee,
        input.finalNetPaid,
        input.taxWithheld,
        input.txHash,
        input.timestamp,
      );
  }

  projectStreamCancelled(input: {
    streamId: number;
    employee: string;
    finalNetPaid: string;
    taxWithheld: string;
    txHash: string;
    timestamp: number;
  }): void {
    const stream = this.getStream(input.streamId);
    if (stream) {
      const remainingReserved =
        BigInt(stream.total_allocation) - BigInt(stream.net_withdrawn);
      const nextNetWithdrawn =
        BigInt(stream.net_withdrawn) + BigInt(input.finalNetPaid);
      const emp = this.getEmployer(stream.employer_id);
      if (emp) {
        const nextDeposited = BigInt(emp.deposited) - BigInt(input.finalNetPaid);
        const nextReserved = BigInt(emp.reserved) - remainingReserved;
        const nextTax = BigInt(emp.tax_withheld) + BigInt(input.taxWithheld);
        this.db
          .prepare(
            "UPDATE employers SET deposited = ?, reserved = ?, tax_withheld = ? WHERE id = ?",
          )
          .run(
            (nextDeposited > 0n ? nextDeposited : 0n).toString(),
            (nextReserved > 0n ? nextReserved : 0n).toString(),
            nextTax.toString(),
            emp.id,
          );
      }
      this.db
        .prepare(
          "UPDATE streams SET net_withdrawn = ?, tax_accounted = ?, status = 'Cancelled', cancelled_at = ? WHERE id = ?",
        )
        .run(
          nextNetWithdrawn.toString(),
          input.taxWithheld,
          input.timestamp,
          stream.id,
        );
    }
    this.db
      .prepare(
        `INSERT INTO reconciliations (stream_id, employee_address, final_net_paid, tax_withheld, status, tx_hash, created_at)
         VALUES (?, ?, ?, ?, 'Cancelled', ?, ?)`,
      )
      .run(
        input.streamId,
        input.employee,
        input.finalNetPaid,
        input.taxWithheld,
        input.txHash,
        input.timestamp,
      );
  }

  getIndexerCursor(key: string): string | null {
    const row = this.db
      .prepare("SELECT value FROM indexer_state WHERE key = ?")
      .get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  setIndexerCursor(key: string, value: string): void {
    this.db
      .prepare(
        "INSERT INTO indexer_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(key, value);
  }

  close(): void {
    this.db.close();
  }
}
