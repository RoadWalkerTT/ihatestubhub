import { createDatabase } from "./db/client.js";
import { provisionFirstOrganizer, staffEmail } from "./services/staff.service.js";

// Only an operator with database access can run this. Read from a private
// input stream so the address is never in shell history or command arguments.
async function main() {
  const { DATABASE_URL: databaseUrl, PGLITE_DATA_DIR: pgliteDataDir } = process.env;
  if (process.stdin.isTTY || process.argv.length !== 2 || process.env.DEMO_SANDBOX_MODE === "true" ||
      process.env.SEED_DEMO_DATA === "true" || !!databaseUrl === !!pgliteDataDir) {
    throw new Error("Invalid setup.");
  }

  let address = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) {
    address += chunk;
    if (address.length > 256) throw new Error("Invalid input.");
  }
  const email = staffEmail.parse(address);
  const handle = await createDatabase({ databaseUrl, pgliteDataDir });
  try {
    await provisionFirstOrganizer(handle.db, email);
    console.log("First organizer provisioned. Sign in using the configured inbox.");
  } finally {
    await handle.close();
  }
}

main().catch(() => {
  console.error("Setup failed. Supply a new address on private stdin, one persistent database and no existing organizer.");
  process.exitCode = 1;
});
