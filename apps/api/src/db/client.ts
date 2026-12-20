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
}): Promise<DatabaseHandle> {
  if (options?.sandbox && (options.databaseUrl || options.pgliteDataDir)) {
    throw new Error("Demo sandbox requires a dedicated in-memory database. Remove DATABASE_URL and PGLITE_DATA_DIR.");
  }
  if (options?.databaseUrl) {
    const pool = new Pool({ connectionString: options.databaseUrl, connectionTimeoutMillis: 5000 });
    // Idle connections can drop during managed database failover.
    pool.on("error", () => console.warn("PostgreSQL pool lost an idle connection."));
    // Serialize idempotent startup DDL when revisions start concurrently.
    // A single PostgreSQL simple-query message runs in one implicit transaction.
    await pool.query(`SELECT pg_advisory_xact_lock(hashtext('ihatestubhub-schema'));\n${SCHEMA_DDL}`);
    const db = drizzleNodePg(pool, { schema });
    return {
      db,
      driver: "postgres",
      close: async () => {
        await pool.end();
      }
    };
  }

  const pglite = options?.pgliteDataDir
    ? new PGlite(options.pgliteDataDir)
    : new PGlite();
  await pglite.exec(SCHEMA_DDL);
  const db = drizzlePglite(pglite, { schema });
  if (options?.sandbox) sandboxDatabases.add(db);
  return {
    db,
    driver: "pglite",
    close: async () => {
      await pglite.close();
    }
  };
}
