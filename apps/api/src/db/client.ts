import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzleNodePg, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePglite, type PgliteDatabase } from "drizzle-orm/pglite";
import { Pool } from "pg";
import { SCHEMA_DDL } from "./migrations.js";
import * as schema from "./schema.js";

export type AppDb = NodePgDatabase<typeof schema> | PgliteDatabase<typeof schema>;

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
}): Promise<DatabaseHandle> {
  if (options?.databaseUrl) {
    const pool = new Pool({ connectionString: options.databaseUrl });
    await pool.query(SCHEMA_DDL);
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
  return {
    db,
    driver: "pglite",
    close: async () => {
      await pglite.close();
    }
  };
}
