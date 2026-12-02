import cors from "@fastify/cors";
import Fastify, { type FastifyInstance } from "fastify";
import { loadConfig, type AppConfig } from "./config.js";
import { PayrollStore } from "./db.js";
import { SorobanIndexer } from "./indexer.js";
import { registerPayrollRoutes } from "./routes/payroll.js";

export interface BuiltServer {
  app: FastifyInstance;
  store: PayrollStore;
  indexer: SorobanIndexer;
  config: AppConfig;
}

export async function buildServer(
  overrides: Partial<AppConfig> = {},
): Promise<BuiltServer> {
  const config = loadConfig(overrides);
  const store = new PayrollStore(config.dbPath, {
    seedDemo: !config.payrollTreasuryContractId,
  });
  const indexer = new SorobanIndexer(store, config);

  const app = Fastify({ logger: false });
  await app.register(cors, { origin: true });

  registerPayrollRoutes(app, store, indexer, config);

  app.addHook("onClose", async () => {
    indexer.stop();
    store.close();
  });

  return { app, store, indexer, config };
}
