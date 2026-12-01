export interface AppConfig {
  port: number;
  dbPath: string;
  sorobanRpcUrl: string;
  employerRegistryContractId: string;
  payrollTreasuryContractId: string;
  tokenContractId: string;
  networkPassphrase: string;
  feeBps: number;
  indexerPollMs: number;
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    port: Number(process.env.PORT ?? 4020),
    dbPath: process.env.DB_PATH ?? "./chronopay.db",
    sorobanRpcUrl:
      process.env.SOROBAN_RPC_URL ?? "https://soroban-testnet.stellar.org",
    employerRegistryContractId: process.env.EMPLOYER_REGISTRY_CONTRACT_ID ?? "",
    payrollTreasuryContractId: process.env.PAYROLL_TREASURY_CONTRACT_ID ?? "",
    tokenContractId: process.env.TOKEN_CONTRACT_ID ?? "",
    networkPassphrase:
      process.env.NETWORK_PASSPHRASE ?? "Test SDF Network ; September 2015",
    feeBps: Number(process.env.FEE_BPS ?? 50),
    indexerPollMs: Number(process.env.INDEXER_POLL_MS ?? 5000),
    ...overrides,
  };
}
