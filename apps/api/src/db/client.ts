import { companyId } from "@ihatestubhub/core";
import { sql } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzleNodePg, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePglite, type PgliteDatabase } from "drizzle-orm/pglite";
import { Pool } from "pg";
import { SCHEMA_DDL } from "./migrations.js";
import * as schema from "./schema.js";

export type AppDb = NodePgDatabase<typeof schema> | PgliteDatabase<typeof schema>;

// Only handles explicitly created for the disposable demo may be reset.
const sandboxDatabases = new WeakSet<AppDb>();
export function isSandboxDatabase(db: AppDb) {
  return sandboxDatabases.has(db);
}

// The empty value denotes a single-company installation. A populated legacy
// database must be explicitly migrated before an operator can bind it to an ID.
const companyByDb = new WeakMap<AppDb, string>();
export function databaseCompany(db: AppDb) {
  return companyByDb.get(db);
}

async function bindCompany(db: AppDb, company: string | undefined) {
  const expected = company ?? "";
  await db.execute(sql`
    INSERT INTO installation_scope (id, company_id)
    SELECT 1, ${expected}
    WHERE ${expected} = '' OR NOT (
      EXISTS (SELECT FROM identities) OR EXISTS (SELECT FROM events) OR
      EXISTS (SELECT FROM site_state) OR EXISTS (SELECT FROM site_images) OR
      EXISTS (SELECT FROM ticket_audit_events) OR EXISTS (SELECT FROM payment_rechecks) OR
      EXISTS (SELECT FROM pending_stripe_disputes)
    )
    ON CONFLICT (id) DO NOTHING
  `);
  const [scope] = (await db.execute(sql`SELECT company_id FROM installation_scope WHERE id = 1`)).rows;
  if (scope?.company_id !== expected)
    throw new Error("Database does not match this company. Check COMPANY_ID and storage.");
}

export interface DatabaseHandle {
  db: AppDb;
  driver: "postgres" | "pglite";
  close: () => Promise<void>;
}

/**
 * Dual-mode PostgreSQL client:
 * - Uses standard node-postgres Pool when DATABASE_URL is provided (Docker/Production)
 * - Uses embedded PGlite PostgreSQL WASM engine otherwise (zero-dependency dev & CI tests)
 */
export async function createDatabase(options?: {
  databaseUrl?: string;
  pgliteDataDir?: string;
  sandbox?: boolean;
  companyId?: string;
}): Promise<DatabaseHandle> {
  const company = companyId(options?.companyId);
  if (options?.sandbox && (options.databaseUrl || options.pgliteDataDir)) {
    throw new Error(
      "Demo sandbox requires a dedicated in-memory database. Remove DATABASE_URL and PGLITE_DATA_DIR."
    );
  }
  if (options?.databaseUrl) {
    const pool = new Pool({ connectionString: options.databaseUrl, connectionTimeoutMillis: 5000 });
    // Idle connections can drop during managed database failover.
    pool.on("error", () => console.warn("PostgreSQL pool lost an idle connection."));
    // Hold the startup lock through the binding check. Migrations must roll
    // back as well if this database belongs to a different installation.
    try {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(hashtext('ihatestubhub-schema'))");
        await client.query(SCHEMA_DDL);
        await bindCompany(drizzleNodePg(client, { schema }), company);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    } catch (err) {
      await pool.end();
      throw err;
    }
    const db = drizzleNodePg(pool, { schema });
    if (company) companyByDb.set(db, company);
    return {
      db,
      driver: "postgres",
      close: async () => {
        await pool.end();
      }
    };
  }

  const pglite = options?.pgliteDataDir ? new PGlite(options.pgliteDataDir) : new PGlite();
  const handle = await initializePglite(pglite, company);
  if (options?.sandbox) sandboxDatabases.add(handle.db);
  return handle;
}

// Repeated rehearsals can share the work of initdb. The snapshot is taken
// before any application schema, company binding or fixture data exists.
// Each caller gets its own PostgreSQL instance and runs every migration.
export async function createMemoryDatabaseFactory() {
  const empty = new PGlite();
  try {
    await empty.waitReady;
    const template = await empty.dumpDataDir("none");
    return (id?: string) => {
      const company = companyId(id);
      return initializePglite(new PGlite({ loadDataDir: template }), company);
    };
  } finally {
    await empty.close();
  }
}

async function initializePglite(pglite: PGlite, company?: string): Promise<DatabaseHandle> {
  const db = drizzlePglite(pglite, { schema });
  try {
    await pglite.exec("BEGIN");
    await pglite.exec(SCHEMA_DDL);
    await bindCompany(db, company);
    await pglite.exec("COMMIT");
  } catch (err) {
    await pglite.exec("ROLLBACK");
    await pglite.close();
    throw err;
  }
  if (company) companyByDb.set(db, company);
  return {
    db,
    driver: "pglite",
    close: async () => {
      await pglite.close();
    }
  };
}
