// One disposable operator, three generated Terraform roots, three running
// private company APIs. There is no live target, credential or apply option.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { administer } from "./company-admin.mjs";
import { readPrivate, writePrivate } from "./company-stack.mjs";
import { example, ids, targets } from "./cloud/fixture.mjs";
import { privateRoutes } from "./cloud/routing.mjs";
import { localStacks } from "./cloud/stacks.mjs";

if (process.argv.length !== 2) throw new Error("Usage: npm run trial:cloud");
const root = realpathSync(mkdtempSync(join(tmpdir(), "cloud-trial-")));
const cleanup = [() => rmSync(root, { recursive: true, force: true })];
const report = { mockPlans: [], cleaned: false };
const state = join(root, "state");
const manifest = join(state, "cloud.private.json");
const file = join(root, "routes", "companies.local.json");
let interrupted = false;
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { interrupted = true; });
let stage;
function step(label) {
  stage = label;
  if (interrupted) throw new Error();
  console.error("Checking " + label);
}

function mockPlan({ id, target }) {
  const cwd = join(state, "cloud.v1", id, target);
  const provider = { gcp: "google", aws: "aws", azure: "azurerm" }[target];
  const source = resolve("deploy", target);
  // Reuse only the mock declarations. The input must come from the actual
  // generated tfvars, not the provider test suite's standalone defaults.
  const mock = readFileSync(join(source, "deployment.tftest.hcl"), "utf8")
    .split("\nvariables {")[0].replaceAll("/companies/north-1/ready", "/companies/" + id + "/ready");
  assert.ok(mock.startsWith('mock_provider "' + provider + '" {') && !mock.includes("run "));
  const test = "workspace.tftest.hcl";
  writeFileSync(join(cwd, test), mock + `
run "prepared_api" {
  command = plan
  assert {
    condition = (
      module.runtime.api_env.COMPANY_ID == "${id}" &&
      module.runtime.api_ready_path == "/companies/${id}/ready" &&
      jsondecode(module.runtime.api_env.SITE_CONFIG_JSON).site.title == "Venue ${id}" &&
      module.runtime.images.api == "${example(id, target).registry}/api:v1" &&
      module.runtime.secret_names.DATABASE_URL == "tickets-${id}-database-url"
    )
    error_message = "Generated company deployment is inconsistent."
  }
}
`, { mode: 0o600, flag: "wx" });
  const terraform = (...args) => execFileSync("terraform", args, {
    cwd, timeout: 120000, encoding: "utf8", stdio: "pipe",
    env: { PATH: process.env.PATH, HOME: root, CHECKPOINT_DISABLE: "1" }
  });
  terraform("init", "-backend=false", "-input=false", "-lockfile=readonly", "-no-color",
    "-plugin-dir=" + join(source, ".terraform", "providers"));
  const output = terraform("test", "-filter=" + test, "-no-color");
  assert.match(output, /1 passed, 0 failed/);
  report.mockPlans.push(target);
  return readPrivate(join(cwd, "terraform.tfvars.json"));
}

async function trial() {
  step("private HTTPS");
  const { ready, apis, attach, verify } = await privateRoutes(root, cleanup);
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(join(root, "routes"), { mode: 0o700 });
  process.env.COMPANY_STATE_DIR = state;
  const proofs = new Map();
  const run = (...args) => administer(file, args, {
    ready, expiry: async () => Date.now() + 86400000, txt: async name => [[proofs.get(name)]]
  });
  const rows = async command => JSON.parse(await run(command)).companies;
  await run("init");
  const companies = ids.map(id => ({ ...example(id, targets[id]), api: apis[id] }));
  writePrivate(manifest, { version: 1, companies });
  step("workspace preparation");
  for (const command of ["cloud-plan", "cloud-prepare"])
    assert.ok((await rows(command)).every(c => c.action === "create"));
  const inputs = {};
  for (const company of companies) {
    step(company.target + " generated mock plan");
    inputs[company.id] = mockPlan(company);
  }
  step("unavailable targets");
  await assert.rejects(run("cloud-register"), /unavailable for north, south, west/);
  assert.deepEqual(readPrivate(file).companies, []);
  step("private API containers");
  const stacks = await localStacks(inputs, cleanup);
  const { west, ...first } = stacks.origins;
  attach(first);
  step("repeat provisioning");
  report.docker = await stacks.repeat();
  assert.ok((await rows("cloud-prepare")).every(c => c.action === "keep"));
  // The third private endpoint is still disconnected. Retry after connecting
  // it without replacing the first two companies or their DNS challenges.
  await assert.rejects(run("cloud-register"), /unavailable for west/);
  const pending = readPrivate(file).companies;
  assert.deepEqual(pending.map(c => c.id), ["north", "south"]);
  assert.ok(pending.every(c => c.status === "pending"));
  attach({ west });
  await run("cloud-register");
  const registered = readPrivate(file).companies;
  assert.deepEqual(registered.map(c => c.id), ids);
  assert.ok(registered.every(c => c.status === "pending"));
  assert.ok(pending.every((c, i) => registered[i].challenge === c.challenge));
  for (const { id } of registered) {
    const [name, , value] = (await run("challenge", id)).split(" ");
    proofs.set(name, value);
    await run("verify", id);
  }
  step("two web replicas, isolation, TLS rotation and registry recovery");
  report.routing = await verify(file, run);
  step("retaining suspension");
  const previous = readFileSync(file);
  await run("cloud-prepare");
  assert.deepEqual((await rows("cloud-register")).map(c => c.status), ["active", "suspended", "active"]);
  assert.ok(readFileSync(file).equals(previous));
  report.unavailableRecovered = 1;
  report.suspensionPreserved = true;
}

try {
  await trial();
  if (interrupted) throw new Error();
} catch (error) {
  const frames = [...(error.stack ?? "").matchAll(/scripts\/(?:cloud\/)?([a-z-]+\.mjs:\d+)/g)];
  report.failure = { stage, at: frames.slice(0, 4).map(m => m[1]) };
  process.exitCode = 1;
} finally {
  report.cleaned = true;
  for (const dispose of cleanup.reverse()) {
    try { await dispose(); } catch { report.cleaned = false; process.exitCode = 1; }
  }
  console.log(JSON.stringify(report));
}
