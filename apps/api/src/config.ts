import crypto from "node:crypto";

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
    ...overrides,
  };
}
