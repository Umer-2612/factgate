import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import pg from "pg";

export const OWNER_ROLE = "factgate_owner";
export const APP_ROLE = "factgate_app";
export const SCHEMA = "factgate";

const MIGRATIONS_DIR = join(import.meta.dirname, "..", "..", "db", "migrations");

/**
 * Create roles, schema and tables. Needs a connection that can create roles
 * (a superuser in local and CI setups). Tables are created as factgate_owner;
 * the app logs in as factgate_app, which owns nothing and cannot bypass RLS.
 */
export async function migrate(adminUrl: string, appPassword: string): Promise<string[]> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await client.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${OWNER_ROLE}') THEN
          CREATE ROLE ${OWNER_ROLE} NOLOGIN;
        END IF;
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${APP_ROLE}') THEN
          CREATE ROLE ${APP_ROLE} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT;
        END IF;
      END $$;`);
    // Role options cannot take bind parameters; quote the password safely instead.
    const quoted = await client.query<{ q: string }>("SELECT quote_literal($1) AS q", [
      appPassword,
    ]);
    await client.query(`ALTER ROLE ${APP_ROLE} PASSWORD ${quoted.rows[0]?.q ?? "NULL"}`);
    await client.query(`GRANT ${OWNER_ROLE} TO current_user`).catch(() => undefined);
    await client.query("CREATE EXTENSION IF NOT EXISTS btree_gist SCHEMA public");
    await client.query(`CREATE SCHEMA IF NOT EXISTS ${SCHEMA} AUTHORIZATION ${OWNER_ROLE}`);
    const db = await client.query<{ db: string }>("SELECT current_database() AS db");
    await client.query(`GRANT CONNECT ON DATABASE "${db.rows[0]?.db ?? ""}" TO ${APP_ROLE}`);
    await client.query(
      `ALTER ROLE ${APP_ROLE} IN DATABASE "${db.rows[0]?.db ?? ""}" SET search_path = ${SCHEMA}, public`,
    );

    await client.query(`SET ROLE ${OWNER_ROLE}`);
    await client.query(`SET search_path = ${SCHEMA}, public`);
    await client.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`,
    );
    const done = new Set(
      (await client.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map(
        (r) => r.name,
      ),
    );
    const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith(".sql")).sort();
    const applied: string[] = [];
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = await readFile(join(MIGRATIONS_DIR, file), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
        await client.query("COMMIT");
        applied.push(file);
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`migration ${file} failed: ${(error as Error).message}`, { cause: error });
      }
    }
    return applied;
  } finally {
    await client.end();
  }
}
