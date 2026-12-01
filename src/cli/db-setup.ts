import { demoApiKeys, requireEnv } from "../config.js";
import { migrate } from "../db/migrate.js";
import { seed } from "../db/seed.js";

const adminUrl = requireEnv("ADMIN_DATABASE_URL");
const applied = await migrate(adminUrl, requireEnv("APP_DB_PASSWORD"));
console.error(
  `migrations applied: ${applied.length === 0 ? "none (up to date)" : applied.join(", ")}`,
);
if (process.argv.includes("--seed")) {
  const inserted = await seed(adminUrl, demoApiKeys());
  console.error(`seed facts inserted: ${inserted}`);
}
