import { createDatabase } from "../db/client.js";

export async function createLocalTestDatabase() {
  // Only the dedicated local runner supplies both. Never inherit DATABASE_URL.
  const { ISSUANCE_TEST_PORT: port, ISSUANCE_TEST_PASSWORD: password } = process.env;
  if (port !== undefined || password !== undefined) {
    if (!port || !/^\d{1,5}$/.test(port) || !password || !/^[a-f0-9]{64}$/.test(password))
      throw new Error("Invalid local issuance test environment.");
    const handle = await createDatabase({ databaseUrl: `postgres://postgres:${password}@127.0.0.1:${port}/issuance_test` });
    if (handle.driver !== "postgres") {
      await handle.close();
      throw new Error("The local PostgreSQL runner requires the PostgreSQL driver.");
    }
    return handle;
  }
  return createDatabase();
}
