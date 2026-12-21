import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { checkpoints, recorder } from "./migration-trial.mjs";
import { fieldTrial } from "./trial-migration.mjs";

test("the pause covers the rollback, excludes preparation and ends at verified recovery", () => {
  const times = [0, 20000, 50000, 56000, 57000, 58000, 65500, 100000, 130000];
  const trial = recorder("local-docker", () => times.shift());
  assert.throws(() => trial.confirm("pauseStarted"), /Unexpected/);
  for (const step of checkpoints) trial.confirm(step);
  assert.throws(() => trial.confirm("entryVerified"), /Unexpected/);
  assert.deepEqual(trial.report(), {
    mode: "local-docker",
    result: "passed",
    nextCheck: null,
    physicalScannersVerified: false,
    counts: { retiredScanners: 2, ticketsAtRecovery: 2, admissionsAtRecovery: 1, finalAdmissions: 2 },
    timingsMs: {
      pauseToPrivateVerification: 6000,
      rollbackToRelease: 1000,
      rollbackToVerifiedSource: 8500,
      pauseToVerifiedSource: 15500
    }
  });
});

test("an unavailable clock or missed physical check cannot complete a field run", async () => {
  let time = 0;
  const result = await fieldTrial(
    async () => "yes",
    () => (++time === 7 ? NaN : time)
  );
  assert.equal(result.result, "incomplete");
  assert.equal(result.nextCheck, "sourceVerified");
  assert.equal(result.timingsMs.rollbackToRelease, 1);
  assert.equal(result.timingsMs.rollbackToVerifiedSource, null);
  assert.equal(result.counts.ticketsAtRecovery, null);
  assert.equal(result.physicalScannersVerified, false);
  let i = 0;
  const partial = await fieldTrial(async () => (++i < checkpoints.length ? "yes" : "no"));
  assert.equal(partial.result, "incomplete");
  assert.equal(partial.nextCheck, "entryVerified");
  assert.equal(partial.counts.finalAdmissions, null);
  assert.equal(partial.physicalScannersVerified, false);
  const backwards = recorder("local-docker", () => --time);
  backwards.confirm("preflight");
  assert.throws(() => backwards.confirm("scannersRetired"), /clock/);
});

test("operator reports exclude answers and failures, and require every explicit confirmation", async () => {
  const privateInput = randomUUID();
  for (const answer of ["", privateInput, "yes " + privateInput, undefined]) {
    const report = await fieldTrial(async () => answer);
    assert.equal(report.result, "incomplete");
    assert.equal(report.nextCheck, "preflight");
    assert.ok(!JSON.stringify(report).includes(privateInput));
  }
  const eof = await fieldTrial(async () => {
    throw Error(privateInput);
  });
  assert.equal(eof.result, "incomplete");
  assert.ok(!JSON.stringify(eof).includes(privateInput));
  const questions = [];
  const complete = await fieldTrial(async (prompt) => {
    questions.push(prompt);
    return "yes";
  });
  assert.equal(complete.mode, "operator-attested");
  assert.equal(complete.result, "passed");
  assert.equal(complete.physicalScannersVerified, true);
  assert.ok(questions.every((prompt) => typeof prompt === "string" && prompt.length));
  assert.equal(new Set(questions).size, checkpoints.length);
});

test("the field CLI refuses piped approvals and unexpected arguments without echoing them", () => {
  const value = randomUUID();
  for (const args of [["field"], ["field", value], [value]]) {
    const child = spawnSync(process.execPath, ["scripts/trial-migration.mjs", ...args], {
      input: "yes\n".repeat(20),
      encoding: "utf8"
    });
    assert.equal(child.status, 2);
    assert.doesNotMatch(child.stdout, /Migration trial/);
    assert.ok(!(child.stdout + child.stderr).includes(value));
  }
});
