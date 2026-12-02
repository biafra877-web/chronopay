import { buildServer } from "./server.js";

try {
  process.loadEnvFile?.();
} catch {
  // .env is optional
}

async function main() {
  const { app, indexer, config } = await buildServer();
  indexer.start();
  await app.listen({ port: config.port, host: "0.0.0.0" });
  console.log(`ChronoPay API listening on http://localhost:${config.port}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
