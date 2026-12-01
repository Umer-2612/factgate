import pg from "pg";
import { migrate } from "../../src/db/migrate.js";
import { seed } from "../../src/db/seed.js";
import { DEMO_IE_TENANT_ID, DEMO_OTHER_TENANT_ID } from "../../src/facts/demo-facts.js";

export const APP_PASSWORD = "integration-test-only";
export const API_KEYS = {
  [DEMO_IE_TENANT_ID]: "test-key-ie",
  [DEMO_OTHER_TENANT_ID]: "test-key-other",
};

const adminUrl = process.env.ADMIN_DATABASE_URL;
if (adminUrl === undefined && process.env.CI !== undefined) {
  throw new Error("ADMIN_DATABASE_URL must be set in CI so integration tests cannot silently skip");
}
export const hasDatabase = adminUrl !== undefined;

function withDatabase(url: string, database: string, user?: string, password?: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  if (user !== undefined) parsed.username = user;
  if (password !== undefined) parsed.password = password;
  return parsed.toString();
}

export interface TestDatabase {
  adminUrl: string;
  appPool: pg.Pool;
  ownerUrl: string;
  close(): Promise<void>;
}

/** Fresh database per test file: drop, create, migrate, seed. */
export async function createTestDatabase(name: string): Promise<TestDatabase> {
  if (adminUrl === undefined) throw new Error("ADMIN_DATABASE_URL is not set");
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();

  const dbAdminUrl = withDatabase(adminUrl, name);
  await migrate(dbAdminUrl, APP_PASSWORD);
  await seed(dbAdminUrl, API_KEYS);
  const appPool = new pg.Pool({
    connectionString: withDatabase(adminUrl, name, "factgate_app", APP_PASSWORD),
    max: 4,
  });
  return {
    adminUrl: dbAdminUrl,
    ownerUrl: dbAdminUrl,
    appPool,
    close: () => appPool.end(),
  };
}
