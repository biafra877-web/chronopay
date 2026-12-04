# Contributing to ChronoPay

Thank you for your interest in contributing to **ChronoPay**! We welcome bug reports, documentation improvements, test coverage, and feature pull requests across our Soroban contracts, TypeScript SDK, Fastify API/indexer, and React dashboard.

Please review our [Code of Conduct](CODE_OF_CONDUCT.md) before participating, and see [SECURITY.md](SECURITY.md) for how to report vulnerabilities privately.

---

## Prerequisites

* **Node.js** `>= 22.0.0` (see [`.nvmrc`](.nvmrc))
* **pnpm** `12.23.0` (`corepack enable`)
* **Rust** (stable) with the Soroban WASM target:
  ```bash
  rustup target add wasm32v1-none
  ```
* **Optional (for live Stellar Testnet work):**
  * [`stellar-cli`](https://developers.stellar.org/docs/tools/developer-tools/cli/stellar-cli) for deploying or invoking contracts
  * [Freighter](https://www.freighter.app/) browser extension for signing transactions in the web dashboard

---

## Local Development Setup

1. **Install dependencies and build the shared SDK:**
   ```bash
   pnpm install
   pnpm --filter @chronopay/sdk build
   ```

2. **Choose an API mode:**
   * **Live Testnet Mode:** Copy `.env.example` to `.env` to connect to Stellar Testnet contracts and run the `soroban-rpc` event indexer:
     ```bash
     cp .env.example .env
     ```
   * **Sandbox Mode (offline/local):** Omit `.env` or unset `PAYROLL_TREASURY_CONTRACT_ID` (and optionally set `SEED_DEMO_DATA=true`) to run the API with seeded local demo streams and no external RPC dependency.

3. **Run the API and Web Dashboard:**
   ```bash
   # Terminal 1 — Payroll API & XDR Indexer (http://localhost:4020)
   pnpm dev:api

   # Terminal 2 — React Dashboard (http://localhost:5173)
   pnpm dev:web
   ```

---

## Verification Before Opening a PR

Run these checks locally to match CI:

```bash
# Rust / Soroban contracts
cargo fmt --all -- --check
cargo test
pnpm contracts:build

# TypeScript workspace (SDK, API, Web)
pnpm --filter @chronopay/sdk build
pnpm typecheck
pnpm test
pnpm build
```

---

## Branching & Commit Conventions

* Branch from `main` using a descriptive name (e.g., `feat/stream-pause-ui`, `fix/indexer-cursor`).
* Follow **Conventional Commits** with a scope matching the area changed:
  * `feat(contracts): ...`
  * `fix(api): ...`
  * `feat(sdk): ...`
  * `fix(web): ...`
  * `chore(ops): ...`
  * `docs: ...`

---

## Smart Contract & SDK Guidelines

* **Math parity:** Deterministic per-second accrual logic in `contracts/payroll-treasury/src/math.rs` and `packages/sdk` must remain in exact lockstep. Update and test both when touching accrual, withholding, or EWA cap formulas.
* **Solvency invariants:** Never weaken `treasury.reserved` or `tax_withheld` accounting guards. All contract changes must include unit tests in `contracts/*/src/test.rs`.
* **Keep PRs focused:** Prefer small, reviewable PRs with clear descriptions and test coverage.
