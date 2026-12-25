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
    seedDemo: config.seedDemo,
  });
  const indexer = new SorobanIndexer(store, config);

  const app = Fastify({ logger: false });
  const corsOrigin =
    config.corsOrigin === "*"
      ? true
      : config.corsOrigin.split(",").map((s) => s.trim());
  await app.register(cors, { origin: corsOrigin });

  // Sliding-window in-memory rate limiter (skips /healthz, /readyz, /metrics)
  const rateHits = new Map<string, { count: number; resetAt: number }>();
  app.addHook("onRequest", async (request, reply) => {
    const url = request.url;
    if (url === "/healthz" || url === "/readyz" || url === "/metrics") {
      return;
    }
    const key = request.ip || "local";
    const now = Date.now();
    const entry = rateHits.get(key);
    if (!entry || now > entry.resetAt) {
      rateHits.set(key, { count: 1, resetAt: now + config.rateLimitWindowMs });
      return;
    }
    entry.count += 1;
    if (entry.count > config.rateLimitMax) {
      return reply.status(429).send({ error: "Too many requests" });
    }
  });

  registerPayrollRoutes(app, store, indexer, config);

  app.addHook("onClose", async () => {
    indexer.stop();
    store.close();
  });

  return { app, store, indexer, config };
}
