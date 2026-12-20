import { createApp } from "./app.js";
import { loadEnv } from "./config/env.js";
import { createLogger } from "./config/logger.js";
import { createDatabase } from "./database/prisma.js";

const env = loadEnv();
const logger = createLogger(env.NODE_ENV);
const db = createDatabase(env.DATABASE_URL);
const app = createApp({ prisma: db.prisma, pool: db.pool, env });

const server = app.listen(env.PORT, "0.0.0.0", () => {
  logger.info("RupeeLedger API is running");
  logger.info({ port: env.PORT, env: env.NODE_ENV }, "RupeeLedger API listening");
});

function shutdown(signal: string): void {
  logger.info({ signal }, "Shutting down gracefully");
  server.close(() => {
    void db.disconnect().finally(() => {
      process.exit(0);
    });
  });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
