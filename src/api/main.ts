import pg from "pg";
import { requireEnv } from "../config.js";
import { buildApp } from "./app.js";

const DEFAULT_PORT = 3000;
const pool = new pg.Pool({ connectionString: requireEnv("DATABASE_URL"), max: 10 });
const app = await buildApp({ pool, logger: true });
const port = Number(process.env.PORT ?? DEFAULT_PORT);

const shutdown = async () => {
  await app.close();
  await pool.end();
};
process.once("SIGTERM", () => void shutdown());
process.once("SIGINT", () => void shutdown());

await app.listen({ host: process.env.HOST ?? "0.0.0.0", port });
