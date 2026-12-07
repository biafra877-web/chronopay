# ChronoPay

**Earned Wage Access (EWA) & Continuous Global Payroll Streaming on Stellar / Soroban**

[![Soroban SDK 28](https://img.shields.io/badge/Soroban%20SDK-28.0.0-06b6d4?style=flat-square)](https://developers.stellar.org/docs/build/smart-contracts)
[![Stellar Testnet](https://img.shields.io/badge/Stellar-Testnet%20Live-10b981?style=flat-square)](https://lab.stellar.org/r/testnet/contract/CBKJ6MTSSLPUWK5LGJDEJOYSA7U5U4HJLCEEZAXI323VTXDZLSC3HUP5)
[![Node.js >=22](https://img.shields.io/badge/Node.js-%E2%89%A522-339933?style=flat-square)](https://nodejs.org)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](#license)

Remote workers wait **14–30 days** for payday and lose **5–15%** to predatory payday advances or cross-border FX/wire fees, while global employers hate the operational overhead of off-cycle payouts.

**ChronoPay** replaces batch payday cycles with **per-second Soroban payroll streaming**: employers fund a USDC treasury once, verified remote workers withdraw earned wages on demand in ~5 seconds, and end-of-period reconciliation automatically settles final balances, accounts for tax withholdings, and generates audit-ready CSV/JSON compliance exports.

---

## System Architecture

```mermaid
flowchart LR
    Employer["Employer Treasury"] -->|"1. fund_treasury + create_stream"| PT["Soroban: payroll-treasury"]
    PT -->|"Reserve 100% of period allocation"| Vault[("Treasury Solvency Ledger")]
    Worker["Remote Worker"] -->|"2. Live per-second accrual"| Portal["Employee EWA Portal"]
    Worker -->|"3. withdraw_earned (capped by ewa_cap_bps)"| PT
    PT -->|"4. ~5s USDC Payout"| Worker
    Employer -->|"5. reconcile_stream / cancel_stream"| PT
    PT -->|"Unlock final 20% + account tax_withheld"| Vault
    Indexer["Soroban XDR Event Indexer"] -->|"6. Poll getEvents & decode ScVal"| DB[("SQLite (node:sqlite WAL)")]
    API["@chronopay/api"] <--> DB
    API -->|"CSV / JSON Audit Exports"| Compliance["Finance & Tax Filing"]
```

### Payroll Stream State Machine

```mermaid
stateDiagram-v2
    [*] --> Active : create_stream(rate, start, end, withholding_bps, ewa_cap_bps)
    Active --> Active : withdraw_earned() up to unlocked_net (ewa_cap_bps)
    Active --> Reconciled : reconcile_stream() after end_time (100% net + tax accounted)
    Active --> Cancelled : cancel_stream() (pro-rata net paid + unaccrued surplus freed)
```

---

## Live Stellar Testnet Deployment

Both contracts are deployed and initialized on **Stellar Testnet**:

| Contract | Testnet Contract ID | Explorer |
| :--- | :--- | :--- |
| **`employer-registry`** | `CBUL4IENEPPYGJNYXAH52BEM2V7FPTTTZSVB6URPBEI7JVQIOYBV4PDQ` | [Stellar Lab](https://lab.stellar.org/r/testnet/contract/CBUL4IENEPPYGJNYXAH52BEM2V7FPTTTZSVB6URPBEI7JVQIOYBV4PDQ) |
| **`payroll-treasury`** | `CBKJ6MTSSLPUWK5LGJDEJOYSA7U5U4HJLCEEZAXI323VTXDZLSC3HUP5` | [Stellar Lab](https://lab.stellar.org/r/testnet/contract/CBKJ6MTSSLPUWK5LGJDEJOYSA7U5U4HJLCEEZAXI323VTXDZLSC3HUP5) |
| **Token (Native XLM SAC)** | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` | — |

Verify live on-chain config:
```bash
stellar contract invoke \
  --id CBKJ6MTSSLPUWK5LGJDEJOYSA7U5U4HJLCEEZAXI323VTXDZLSC3HUP5 \
  --source alice \
  --network testnet \
  -- get_config
```

---

## Soroban Contract Specification & Accrual Math

### Deterministic Per-Second Accrual Formula (`math.rs` & `@chronopay/sdk`)

For a stream with `rate_per_second`, `[start_time, end_time]`, `withholding_bps`, `ewa_cap_bps`, and `net_withdrawn`:

1. `effective_time = min(now, end_time)`
2. `elapsed_secs = max(0, effective_time - start_time)`
3. `gross_accrued = min(total_allocation, elapsed_secs * rate_per_second)`
4. `tax_accrued = gross_accrued * withholding_bps / 10_000`
5. `net_accrued = gross_accrued - tax_accrued`
6. `unlocked_net = (now < end_time) ? (net_accrued * ewa_cap_bps / 10_000) : net_accrued`
7. `withdrawable_net = max(0, unlocked_net - net_withdrawn)`

### Solvency Guarantee
When `create_stream` is called, `total_allocation = rate_per_second * (end_time - start_time)` is immediately locked into `treasury.reserved`. Employers can only `withdraw_surplus` from `deposited - reserved - tax_withheld`, guaranteeing 100% of streamed wages and escrowed tax withholdings are always backed. Withheld taxes are settled via `remit_tax`, and `payroll-treasury` can optionally enforce active registration against `employer-registry` (`update_config` / `set_paused`).

---

## Live vs. Sandbox Mode & Environment

* **Live Soroban Mode:** When `PAYROLL_TREASURY_CONTRACT_ID` is set (loaded automatically from `.env` by `@chronopay/api`), the backend runs the `soroban-rpc` event indexer (projecting `emp:*` and `pay:*` events into SQLite) and the dashboard signs transactions via **Freighter** (`/api/tx/prepare-*` → Freighter → `/api/tx/submit`).
* **Sandbox Mode:** When `PAYROLL_TREASURY_CONTRACT_ID` is unset (or `SEED_DEMO_DATA=true`), the API seeds local demo streams for offline testing.
* **Key Env Vars:** `TOKEN_SYMBOL` (`XLM` or `USDC`), `CORS_ORIGIN`, `SEED_DEMO_DATA`, `AUTH_REQUIRED` (enforces Ed25519 wallet challenge auth via `/api/auth/challenge` + `/api/auth/verify`), and `SESSION_SECRET` (HMAC key for session tokens; set a persistent secret in production).

---

## Monorepo Layout

| Package / App | Description |
| :--- | :--- |
| [`contracts/employer-registry`](contracts/employer-registry) | Soroban contract for employer registration, jurisdictions, and active/paused status |
| [`contracts/payroll-treasury`](contracts/payroll-treasury) | Soroban contract for USDC treasury funding, per-second streams, EWA draws, reconciliation, and cancellation |
| [`packages/sdk`](packages/sdk) | `@chronopay/sdk` (BigInt accrual math + CSV/JSON compliance exporters) and `@chronopay/sdk/soroban` (tx builders) |
| [`apps/api`](apps/api) | `@chronopay/api` Fastify backend with `node:sqlite`, XDR `ScVal` event indexer, EWA routes, and `/api/compliance/export` |
| [`apps/web`](apps/web) | `@chronopay/web` React 19 + Vite + Tailwind v4 dashboard with live ticking EWA portal, Employer Treasury, and Compliance Center |

---

## Quickstart (Local Development)

### Prerequisites
* **Node.js** `>= 22.0.0` (`.nvmrc`) and **pnpm** `12.23.0` (`corepack enable`)
* **Rust** (stable) with `rustup target add wasm32v1-none`
* **Optional (Live Testnet):** `stellar-cli` and the [Freighter](https://www.freighter.app/) browser extension

### 1. Test & Build Soroban Contracts
```bash
cargo test
SOROBAN_SDK_BUILD_SYSTEM_SUPPORTS_SPEC_SHAKING_V2=1 cargo build --release --target wasm32v1-none
```

### 2. Install, Test & Build TypeScript Workspace
```bash
pnpm install
pnpm --filter @chronopay/sdk build
pnpm -r test
pnpm -r build
```

### 3. Run API & Web Dashboard
```bash
# Optional: copy .env.example to .env for Live Testnet mode (omit for local Sandbox mode)
cp .env.example .env

# Terminal 1 — Payroll API & XDR Indexer (http://localhost:4020)
pnpm dev:api

# Terminal 2 — React Dashboard (http://localhost:5173)
pnpm dev:web
```

### 4. Docker Compose (Production)
```bash
docker compose up --build -d
```

---

## Contributing

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) for local setup, commit conventions, and pre-PR checks, and review our [Code of Conduct](CODE_OF_CONDUCT.md) and [Security Policy](SECURITY.md).

---

## License

MIT
