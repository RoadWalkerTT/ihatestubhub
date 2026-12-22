import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { administer } from "./company-admin.mjs";
import { compareCosts } from "./hosting-costs.mjs";
import { stackUsage, usageReport } from "./managed-hosting.mjs";

const example = () => JSON.parse(readFileSync(new URL("../examples/hosting-costs.json", import.meta.url)));

test("company usage exports the same CPU, memory and storage as the single-sample estimate", async () => {
  const stats = [
    { CPUPerc: "130.00%", MemUsage: "1GiB / 8GiB" },
    { CPUPerc: "19.5%", MemUsage: "512MiB / 8GiB" },
    { CPUPerc: "0.5%", MemUsage: "524288KiB / 8GiB" }
  ];
  const bytes = String(3 * 2 ** 30);
  const usage = stackUsage(stats, bytes);
  assert.deepEqual(usage, { cores: 1.5, ramGiB: 2, diskGiB: 3 });
  const input = example();
  for (const row of input.companies[0].samples) Object.assign(row, usage);
  const { modeledHosting } = compareCosts(input).companies[0];
  assert.equal(modeledHosting, 29);
  assert.match(usageReport(stats, bytes, JSON.stringify(input.rates)), /USD 29\.00/);
  assert.throws(() => stackUsage(stats, "9".repeat(400)));
  for (const phase of ["idle", "sale", "entry"])
    await assert.rejects(administer(undefined, ["usage", "harbor", "--sample", phase]), /COMPANY_ROUTES_FILE/);
  for (const invalid of [["sale"], ["--sample"], ["--sample", "unknown"], ["--other", "idle"]])
    await assert.rejects(administer(undefined, ["usage", "harbor", ...invalid]), /Usage/);
});

test("window averages use time weights, keep observed peaks and add shared costs once per company", () => {
  const report = compareCosts(example());
  const [first, second] = report.companies;
  assert.equal(report.source, "synthetic");
  assert.equal(report.complete, true);
  assert.deepEqual(first.windows.sale, {
    minutes: 2880, samples: 2, mean: { cores: 1.6, ramGiB: 2, diskGiB: 2 }, peak: { cores: 2, ramGiB: 3, diskGiB: 2 }
  });
  assert.deepEqual(first.monthlyUsage, { cores: 0.22, ramGiB: 0.65, diskGiB: 2 });
  assert.deepEqual(second.monthlyUsage, { cores: 0.5, ramGiB: 1.3, diskGiB: 3.3 });
  assert.equal(first.modeledHosting, 9.8);
  assert.equal(first.hostingMinusModel, -0.3);
  assert.equal(second.hostingMinusModel, 1.5);
  assert.deepEqual(report.totals, {
    modeledHosting: 26.3, actualHosting: 27.5, actualSupport: 5.5, actualTotal: 33, hostingMinusModel: 1.2
  });
});

test("unknown samples, time or expenses suppress affected comparisons and the aggregate, explicit zero is valid", () => {
  const data = example();
  const [company, other] = data.companies;
  company.samples.pop();
  delete company.actual.support;
  delete other.minutes.idle;
  other.actual.network = null;
  const { complete, companies: [first, second], totals } = compareCosts(data);
  assert.equal(complete, false);
  assert.equal(totals, null);
  assert.deepEqual(first.missing, ["samples.entry", "actual.support"]);
  assert.equal(first.windows.entry.mean, null);
  assert.equal(first.modeledHosting, null);
  assert.equal(first.actualHosting, 9.5);
  assert.equal(first.actualSupport, null);
  assert.equal(first.actualTotal, null);
  assert.deepEqual(second.missing, ["minutes.idle", "month coverage", "actual.network"]);
  assert.equal(second.actualHosting, null);
  assert.equal(second.hostingMinusModel, null);
  const zero = example();
  zero.companies[0].actual.support = 0;
  assert.equal(compareCosts(zero).companies[0].actualTotal, 9.5);
});

test("the calendar month includes leap day and rejects double-counted minutes", () => {
  const data = JSON.parse(JSON.stringify(example()).replaceAll("2026-09", "2028-02"));
  data.companies = [data.companies[0]];
  const { minutes } = data.companies[0];
  assert.throws(() => compareCosts(data), /exceed/);
  minutes.idle -= 1440;
  assert.equal(compareCosts(data).complete, true);
  minutes.idle--;
  assert.deepEqual(compareCosts(data).companies[0].missing, ["month coverage"]);
});

test("mixed scopes, replayed samples, invalid units, malformed dates and overflow fail closed", () => {
  for (const change of [
    (data, c) => data.companies.push(c),
    (_, c) => c.samples.push({ ...c.samples[0], phase: "sale" }),
    (_, c) => c.actual.currency = "EUR",
    (_, c, row) => row.id = "arena",
    (_, c, row) => row.at = "2026-10-01T00:00:00.000Z",
    (_, c, row) => row.at = "2026-09-31T00:00:00.000Z",
    (_, c, row) => row.cores = Infinity,
    (_, c, row) => delete row.diskGiB,
    (_, c) => c.minutes.sale = 3.5,
    (_, c) => c.actual.host = -2,
    (_, c) => c.actual.support = "0",
    data => data.rates.core = 1e100,
    data => delete data.source
  ]) {
    const data = example();
    change(data, data.companies[0], data.companies[0].samples[0]);
    assert.throws(() => compareCosts(data));
  }
});

test("offline stdin reports complete, partial and invalid status without echoing private input", () => {
  const run = input => spawnSync(process.execPath, ["scripts/hosting-costs.mjs"], { input, encoding: "utf8", env: {} });
  const data = example();
  data.source = "operator";
  const full = run(JSON.stringify(data));
  assert.equal(full.status, 0);
  assert.deepEqual(JSON.parse(full.stdout), compareCosts(data));
  data.companies[0].actual.email = null;
  assert.equal(run(JSON.stringify(data)).status, 2);
  const privateValue = "do-not-echo";
  for (const invalid of [privateValue, JSON.stringify({ ...data, privateValue })]) {
    const result = run(invalid);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr && !result.stderr.includes(privateValue));
  }
});
