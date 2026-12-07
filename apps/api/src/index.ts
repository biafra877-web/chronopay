import fs from "node:fs";
import path from "node:path";
import { buildServer } from "./server.js";

for (const candidate of [
  path.resolve(process.cwd(), ".env"),
  path.resolve(process.cwd(), "../../.env"),
]) {
  try {
    if (fs.existsSync(candidate)) {
      process.loadEnvFile?.(candidate);
      break;
    }
  } catch {
    // .env is optional
  }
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
