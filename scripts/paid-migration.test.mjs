import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { createDatabase } from "../apps/api/dist/db/client.js";
import { provisionOperator } from "../apps/api/dist/services/staff.service.js";
import { validateInstallation } from "./hosting-migration.mjs";
import { scenario, startSales } from "./paid-migration-fixture.mjs";
import { rehearsePaidMigration } from "./paid-migration.mjs";

test("paid trial preserves pending orders through rejected cutover, transfer and return", async () => {
  const report = await rehearsePaidMigration();
  const initial = { charges: 2, orders: 2, pending: 2, active: 1, revoked: 1, sellerRefund: "HELD" };
  assert.deepEqual(report, {
    before: initial, rolledBack: initial,
    moved: { charges: 3, orders: 3, pending: 1, active: 2, revoked: 1, sellerRefund: "RELEASED" },
    returned: { charges: 4, orders: 4, pending: 0, active: 3, revoked: 1, sellerRefund: "RELEASED" }
  });
});

// validateInstallation runs psql synchronously. Collect its read-only queries
// one at a time and supply the actual PGlite rows in psql's text format.
async function validateMove(db, trial) {
  const values = new Map();
  const compose = (args, options) => {
    if (args[0] === "start") return;
    const sql = options.input;
    if (!values.has(sql)) throw new Query(sql);
    return values.get(sql);
  };
  class Query extends Error {}
  for (;;) {
    try {
      return validateInstallation({ compose, state: { id: trial.company, current: "tickets" } }, trial.admin);
    } catch (error) {
      if (!(error instanceof Query)) throw error;
      assert.match(error.message, /^SELECT\s/);
      const { rows } = await db.$client.query(error.message);
      const formatted = rows.map(row => Object.values(row).map(value =>
        value === true ? "t" : value === false ? "f" : value).join("|")).join("\n");
      values.set(error.message, formatted);
    }
  }
}

test("the normal free-site migration guard continues to reject the paid trial", async t => {
  const trial = scenario();
  const store = await createDatabase({ companyId: trial.company });
  t.after(() => store.close());
  await provisionOperator(store.db, trial.admin, "ORGANIZER_ADMIN");
  await validateMove(store.db, trial);
  await startSales(store.db, trial);
  await assert.rejects(validateMove(store.db, trial), /only accepts free-event sites/);
});

test("the rehearsal CLI rejects paths and configuration arguments without echoing them", () => {
  const marker = randomUUID();
  const result = spawnSync(process.execPath, ["scripts/paid-migration.mjs", marker], {
    env: { PATH: process.env.PATH }, stdio: "pipe", encoding: "utf8"
  });
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.ok(!result.stderr.includes(marker));
});
