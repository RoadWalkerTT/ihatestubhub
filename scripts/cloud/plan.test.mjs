import assert from "node:assert/strict";
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { administer } from "../company-admin.mjs";
import { readPrivate, writePrivate } from "../company-stack.mjs";
import { example } from "./fixture.mjs";

async function fixture(t) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "cloud-plan-"));
  const previous = process.env.COMPANY_STATE_DIR;
  t.after(() => {
    if (previous === undefined) delete process.env.COMPANY_STATE_DIR;
    else process.env.COMPANY_STATE_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  });
  const state = join(root, "state");
  const file = join(root, "routes", "companies.local.json");
  for (const dir of [state, join(root, "routes")]) mkdirSync(dir, { mode: 0o700 });
  process.env.COMPANY_STATE_DIR = state;
  const manifest = join(state, "cloud.private.json");
  const configure = (...companies) => writePrivate(manifest, { version: 1, companies });
  const base = join(state, "cloud.v1");
  const vars = row => join(base, row.id, row.target, "terraform.tfvars.json");
  const checks = { ready: async () => assert.fail("Unexpected readiness request") };
  const run = (...args) => administer(file, args, checks);
  const actions = async command => JSON.parse(await run(command)).companies.map(row => row.action);
  const routes = () => readPrivate(file).companies;
  await run("init");
  return { file, manifest, state, base, vars, configure, checks, run, actions, routes };
}

test("cloud-plan is read-only and preparing each provider twice preserves state and bindings", async t => {
  const { base, vars, configure, run, actions, routes } = await fixture(t);
  const rows = [example("north", "gcp"), example("south", "aws"), example("west", "azure")];
  configure(...rows);
  const report = JSON.parse(await run("cloud-plan"));
  assert.deepEqual(report.companies, rows.map(({ id, target }) => ({
    id, target, action: "create", status: "unregistered"
  })));
  await assert.rejects(run("cloud-register"), /cloud-prepare/);
  assert.ok(!existsSync(base));
  await run("cloud-prepare");
  const saved = join(base, "north", "gcp", "terraform.tfstate");
  writePrivate(saved, { serial: 7 });
  for (const row of rows) {
    const values = readPrivate(vars(row));
    assert.equal(values.company_id, row.id);
    assert.equal(values.name, row.name);
    assert.equal(values.release, "v1");
    for (const key of ["host", "api", "target", "id"]) assert.ok(!Object.hasOwn(values, key));
  }
  assert.deepEqual(await actions("cloud-prepare"), ["keep", "keep", "keep"]);
  configure({ ...rows[0], release: "v2" });
  assert.deepEqual(await actions("cloud-plan"), ["update-release"]);
  assert.equal(readPrivate(vars(rows[0])).release, "v1");
  await assert.rejects(run("cloud-register"), /cloud-prepare/);
  await run("cloud-prepare");
  assert.deepEqual(await actions("cloud-plan"), ["keep"]);
  assert.equal(readPrivate(vars(rows[0])).release, "v2");
  assert.deepEqual(readPrivate(saved), { serial: 7 });
  assert.deepEqual(readdirSync(base).sort(), ["north", "south", "west"]);
  assert.deepEqual(routes(), []);
});

test("order of set inputs does not change the deployment and defaults stay company-specific", async t => {
  const { configure, vars, actions } = await fixture(t);
  const north = {
    ...example("north", "aws"),
    private_subnet_ids: ["subnet-aaaaaaaa", "subnet-bbbbbbbb"],
    identity_methods: ["sms", "kyc"]
  };
  configure(north);
  assert.deepEqual(await actions("cloud-prepare"), ["create"]);
  const before = readFileSync(vars(north), "utf8");
  assert.equal(JSON.parse(JSON.parse(before).site_config_json).site.title, "Venue north");
  configure({
    ...north, private_subnet_ids: [...north.private_subnet_ids].reverse(), identity_methods: ["kyc", "sms"]
  });
  assert.deepEqual(await actions("cloud-prepare"), ["keep"]);
  assert.equal(readFileSync(vars(north), "utf8"), before);
});

test("invalid or sensitive input rejects the entire batch without disclosing values", async t => {
  const { base, manifest, configure, run } = await fixture(t);
  const north = example("north", "gcp");
  const south = example("south", "azure");
  const value = "private-input-for-test";
  for (const bad of [
    { id: "../escape" }, { host: north.host }, { api: north.api }, { api: "https://" + north.host },
    { api: "http://south.private.invalid" }, { api: "https://127.0.0.1" }, { release: "LATEST" },
    { site_config: { site: { token: value } } }, { token: value }, { registry: value + "@example.invalid" }, { vault_uri: south.vault_uri + "?key=" + value }
  ]) {
    configure(north, { ...south, ...bad });
    await assert.rejects(run("cloud-prepare"), error => !error.message.includes(value));
  }
  configure(north);
  chmodSync(manifest, 0o644);
  await assert.rejects(run("cloud-prepare"), /private/);
  assert.ok(!existsSync(base));
});

test("omitting a prepared company cannot free its service, hostname, endpoint or AWS target", async t => {
  const { base, configure, run } = await fixture(t);
  const north = example("north", "aws");
  const south = example("south", "aws");
  configure(north);
  await run("cloud-prepare");
  for (const field of ["name", "host", "api", "target_group_arn"]) {
    configure({ ...south, [field]: north[field] });
    await assert.rejects(run("cloud-prepare"), /Duplicate|registry/);
  }
  for (const row of [example("north", "azure"), { ...north, api: south.api }]) {
    configure(row);
    await assert.rejects(run("cloud-prepare"), /binding/);
  }
  assert.deepEqual(readdirSync(base), ["north"]);
});

test("manual and local registrations cannot take a prepared target before publication", async t => {
  const { state, configure, run, routes } = await fixture(t);
  const north = example("north", "gcp");
  const south = example("south", "azure");
  configure(north);
  await run("cloud-prepare");
  for (const { id, host, api } of [
    { ...south, id: north.id }, { ...south, host: north.host }, { ...south, api: north.api },
    { ...south, host: new URL(north.api).hostname }, { ...south, api: "https://" + north.host }
  ]) {
    await assert.rejects(run("register", id, host, api), /reserves/);
  }
  await assert.rejects(run("provision", north.id, south.host, "4599"), /reserves/);
  writePrivate(join(state, "provision.private.json"), {
    version: 1, companies: [{ id: north.id, host: north.host, port: 4599 }]
  });
  await assert.rejects(run("plan"), /reserves/);
  assert.deepEqual(routes(), []);
  await run("register", south.id, south.host, south.api);
  configure({ ...example("west", "aws"), api: "https://" + south.host });
  await assert.rejects(run("cloud-plan"), /separate/);
  assert.equal(routes().length, 1);
});

test("manual routes, migration barriers and local storage cannot be adopted by a cloud batch", async t => {
  const { file, state, base, configure, run } = await fixture(t);
  const row = example("north", "gcp");
  configure(row);
  writePrivate(file + ".north.move", {});
  await assert.rejects(run("cloud-prepare"), /migration/);
  unlinkSync(file + ".north.move");
  const dir = join(state, "north");
  mkdirSync(dir, { mode: 0o700 });
  writePrivate(join(dir, "instance.private.json"), {});
  await assert.rejects(run("cloud-prepare"), /local stack/);
  unlinkSync(join(dir, "instance.private.json"));
  await run("register", row.id, row.host, row.api);
  await assert.rejects(run("cloud-prepare"), /binding/);
  assert.ok(!existsSync(base));
});

test("release updates refuse altered templates, links and changed infrastructure inputs", async t => {
  const { state, base, configure, run, vars } = await fixture(t);
  const row = example("north", "gcp");
  configure(row);
  await run("cloud-prepare");
  configure({ ...row, release: "v2" });
  const file = vars(row);
  const copy = join(state, "copy.private.json");
  writePrivate(copy, readPrivate(file));
  unlinkSync(file);
  symlinkSync(copy, file);
  await assert.rejects(run("cloud-prepare"), /private/);
  assert.equal(readPrivate(copy).release, "v1");
  unlinkSync(file);
  writePrivate(file, { ...readPrivate(copy), company_id: "south" });
  await assert.rejects(run("cloud-prepare"), /inputs/);
  writePrivate(file, readPrivate(copy));
  const template = join(base, row.id, row.target, "main.tf");
  writeFileSync(template, "# modified");
  await assert.rejects(run("cloud-prepare"), /sources/);
  assert.equal(readFileSync(template, "utf8"), "# modified");
  assert.equal(readPrivate(file).release, "v1");
});

test("registration checkpoints ready companies, retries failures and preserves emergency suspensions", async t => {
  const { run, configure, checks, routes } = await fixture(t);
  const north = example("north", "gcp");
  const south = example("south", "azure");
  configure(north, south);
  await run("cloud-prepare");
  checks.ready = async ({ id }) => {
    if (id === north.id) throw new Error("private failure details");
    return true;
  };
  await assert.rejects(run("cloud-register"), e => e.message.includes("north") && !e.message.includes("details"));
  assert.deepEqual(routes().map(row => [row.id, row.status]), [["south", "pending"]]);
  const calls = [];
  checks.ready = async entry => {
    calls.push([entry.id, entry.api]);
    await assert.rejects(run("cloud-prepare"), /locked/);
    await assert.rejects(run("apply"), /locked/);
    await run("suspend", "south");
    return true;
  };
  await run("cloud-register");
  const before = routes();
  assert.deepEqual(before.map(row => [row.id, row.status]), [["south", "suspended"], ["north", "pending"]]);
  await run("cloud-register");
  assert.deepEqual(calls, [[north.id, north.api]]);
  assert.deepEqual(routes(), before);
});
