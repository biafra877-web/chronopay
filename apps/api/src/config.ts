import crypto from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk";

const NATIVE_TESTNET_XLM_SAC =
  "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

export interface AppConfig {
  port: number;
  dbPath: string;
  sorobanRpcUrl: string;
  employerRegistryContractId: string;
  payrollTreasuryContractId: string;
  tokenContractId: string;
  tokenSymbol: string;
  networkPassphrase: string;
  feeBps: number;
  indexerPollMs: number;
  corsOrigin: string;
  seedDemo: boolean;
  authRequired: boolean;
  sessionSecret: string;
  sep10ServerSecret: string;
  homeDomain: string;
  webAuthDomain: string;
  rateLimitMax: number;
  rateLimitWindowMs: number;
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const tokenContractId =
    overrides.tokenContractId ?? process.env.TOKEN_CONTRACT_ID ?? "";
  const treasuryId =
    overrides.payrollTreasuryContractId ??
    process.env.PAYROLL_TREASURY_CONTRACT_ID ??
    "";
  const defaultSymbol =
    tokenContractId === NATIVE_TESTNET_XLM_SAC ? "XLM" : "USDC";

  return {
    port: Number(process.env.PORT ?? 4020),
    dbPath: process.env.DB_PATH ?? "./chronopay.db",
    sorobanRpcUrl:
      process.env.SOROBAN_RPC_URL ?? "https://soroban-testnet.stellar.org",
    employerRegistryContractId: process.env.EMPLOYER_REGISTRY_CONTRACT_ID ?? "",
    payrollTreasuryContractId: treasuryId,
    tokenContractId,
    tokenSymbol: process.env.TOKEN_SYMBOL ?? defaultSymbol,
    networkPassphrase:
      process.env.NETWORK_PASSPHRASE ?? "Test SDF Network ; September 2015",
    feeBps: Number(process.env.FEE_BPS ?? 50),
    indexerPollMs: Number(process.env.INDEXER_POLL_MS ?? 5000),
    corsOrigin: process.env.CORS_ORIGIN ?? "http://localhost:5173",
    seedDemo: process.env.SEED_DEMO_DATA
      ? process.env.SEED_DEMO_DATA === "true"
      : !treasuryId,
    authRequired: process.env.AUTH_REQUIRED === "true",
    sessionSecret:
      process.env.SESSION_SECRET ?? crypto.randomBytes(32).toString("hex"),
    sep10ServerSecret:
      process.env.SEP10_SERVER_SECRET ?? Keypair.random().secret(),
    homeDomain: process.env.CHRONOPAY_HOME_DOMAIN ?? "chronopay.dev",
    webAuthDomain: process.env.CHRONOPAY_WEB_AUTH_DOMAIN ?? "localhost:4020",
    rateLimitMax: Number(process.env.RATE_LIMIT_MAX ?? 120),
    rateLimitWindowMs: Number(process.env.RATE_LIMIT_WINDOW_MS ?? 60_000),
    ...overrides,
  };
}
