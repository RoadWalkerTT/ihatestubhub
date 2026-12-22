import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkBillingUnits } from "./billing-timer.mjs";

const read = ext => readFileSync(new URL("../deploy/systemd/fairfirst-billing." + ext, import.meta.url), "utf8");
const service = read("service"), timer = read("timer");

test("billing units bind the private account and the daily persistent UTC schedule", () => {
  const parsed = checkBillingUnits(service, timer);
  assert.equal(parsed.service["Service.ExecStart"], "/usr/bin/node scripts/company-admin.mjs billing-run");
  assert.equal(parsed.calendar, "*-*-* 00:10:00 UTC");
});

test("the rehearsal refuses extra commands, environment variables or a different timer target", () => {
  for (const altered of [
    service.replace("billing-run", "renew-all"), service.replace("0077", "0022"),
    service.replace("Privileges=yes", "Privileges=no"), service.replace("operator.env", "other.env"),
    service + "\nExecStartPost=/usr/bin/true", service + "\nEnvironment=OTHER=1",
    service + "\nExecStart=/usr/bin/true"
  ]) assert.throws(() => checkBillingUnits(altered, timer));
  for (const altered of [
    timer.replace(" UTC", ""), timer.replace("Persistent=true", "Persistent=false"),
    timer.replace("timers.target", "multi-user.target"), timer.replace("[Timer]", "[Timer]\nUnit=other.service"),
    timer.replace("[Install]", "OnBootSec=1s\n[Install]")
  ]) assert.throws(() => checkBillingUnits(service, altered));
});
