import { DatabaseSync } from "node:sqlite";
import { monthlySalaryToRatePerSecond } from "@chronopay/sdk";

export interface EmployerRow {
  id: number;
  owner: string;
  name: string;
  jurisdiction: string;
  deposited: string;
  reserved: string;
  tax_withheld: string;
  active: number;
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
  created_at: number;
}

export interface ChainEventRow {
  id: number;
  ledger: number;
  contract_id: string;
  event_type: string;
  payload_json: string;
  created_at: number;
}

export class PayrollStore {
  public readonly db: DatabaseSync;

  constructor(dbPath: string) {
    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
    }
    this.migrate();
    this.seedDemoData();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS employers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner TEXT NOT NULL,
        name TEXT NOT NULL,
        jurisdiction TEXT NOT NULL,
        deposited TEXT NOT NULL,
        reserved TEXT NOT NULL DEFAULT '0',
        tax_withheld TEXT NOT NULL DEFAULT '0',
        active INTEGER NOT NULL DEFAULT 1,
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
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS chain_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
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
    ledger: number;
    contractId: string;
    eventType: string;
    payload: unknown;
  }): ChainEventRow {
    const now = Math.floor(Date.now() / 1000);
    const res = this.db
      .prepare(
        "INSERT INTO chain_events (ledger, contract_id, event_type, payload_json, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(
        input.ledger,
        input.contractId,
        input.eventType,
        JSON.stringify(input.payload),
        now,
      );
    return this.db
      .prepare("SELECT * FROM chain_events WHERE id = ?")
      .get(Number(res.lastInsertRowid)) as unknown as ChainEventRow;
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
