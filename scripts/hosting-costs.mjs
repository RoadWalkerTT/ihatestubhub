// Offline capacity planning. No access to the registry, Docker, customer
// records or the billing ledger. The operator supplies one month's inputs.
import { pathToFileURL } from "node:url";
import { companyId } from "@ihatestubhub/core";
import { z } from "zod";

const phases = ["idle", "sale", "entry"];
const resources = ["cores", "ramGiB", "diskGiB"];
const infrastructure = ["host", "disk", "backup", "network", "email"];
const fields = (keys, map) => Object.fromEntries(keys.map(key => [key, map(key)]));
const sum = (rows, value) => rows.reduce((total, row) => total + value(row), 0);
const amount = z.number().nonnegative();
const currency = z.string().regex(/^[A-Z]{3}$/);
const id = z.string().min(1).refine(value => companyId(value) === value);

export const hostingRates = z.strictObject({ currency, core: amount, ramGiB: amount, diskGiB: amount, shared: amount });
const sample = z.strictObject({
  id, phase: z.enum(phases), at: z.iso.datetime({ precision: 3 }), ...fields(resources, () => amount)
});
const input = z.strictObject({
  source: z.enum(["synthetic", "operator"]),
  month: z.string().regex(/^[1-9][0-9]{3}-(0[1-9]|1[0-2])$/),
  rates: hostingRates,
  companies: z.array(z.strictObject({
    id,
    minutes: z.strictObject(fields(phases, () => z.int().nonnegative().nullish())),
    samples: z.array(sample),
    actual: z.strictObject({ currency, ...fields([...infrastructure, "support"], () => amount.nullish()) })
  })).min(1)
});

export function monthlyEstimate({ cores, ramGiB, diskGiB }, rates) {
  const estimate = cores * rates.core + ramGiB * rates.ramGiB + diskGiB * rates.diskGiB + rates.shared;
  if (!Number.isFinite(estimate)) throw new Error("Check monthly usage and rate magnitudes.");
  return estimate;
}

class InputError extends Error {}
function check(ok, message) {
  if (!ok) throw new InputError(message);
}

// Report capacity and estimated costs to six decimal places, in major
// currency units. Keep full precision while combining the windows.
function rounded(n) {
  check(Number.isSafeInteger(Math.round(n * 1e6)), "Measurement or cost exceeds the report's precision.");
  return Number(n.toFixed(6));
}

function compare(company, month, rates, totalMinutes) {
  const { id, minutes, samples, actual } = company;
  check(actual.currency === rates.currency, "Use one currency for rates and all actual costs.");
  check(samples.every(s => s.id === id && s.at.startsWith(month + "-")),
    "Every sample must match its company and UTC month.");
  check(new Set(samples.map(s => s.at)).size === samples.length, "Duplicate timestamp within a company.");

  const missing = [];
  const weighted = fields(resources, () => 0);
  const windows = fields(phases, phase => {
    const rows = samples.filter(s => s.phase === phase);
    const duration = minutes[phase] ?? null;
    if (!duration) missing.push("minutes." + phase);
    if (!rows.length) missing.push("samples." + phase);
    const window = { minutes: duration, samples: rows.length };
    if (!rows.length) return { ...window, mean: null, peak: null };
    const mean = fields(resources, key => {
      const average = sum(rows, row => row[key]) / rows.length;
      if (duration) weighted[key] += average * (duration / totalMinutes);
      return rounded(average);
    });
    const peak = fields(resources, key => rounded(rows.reduce((max, row) => Math.max(max, row[key]), 0)));
    return { ...window, mean, peak };
  });
  const coverage = sum(phases, phase => minutes[phase] ?? 0);
  check(coverage <= totalMinutes, "Window minutes exceed the UTC calendar month.");
  if (coverage !== totalMinutes) missing.push("month coverage");
  const monthlyUsage = missing.length ? null : fields(resources, key => rounded(weighted[key]));
  const model = monthlyUsage ? rounded(monthlyEstimate(weighted, rates)) : null;
  for (const key of [...infrastructure, "support"]) {
    if (actual[key] == null) missing.push("actual." + key);
  }
  const hosting = infrastructure.every(key => actual[key] != null) ? rounded(sum(infrastructure, key => actual[key])) : null;
  const support = actual.support == null ? null : rounded(actual.support);
  const total = hosting !== null && support !== null ? rounded(hosting + support) : null;
  return {
    id, missing, windows, monthlyUsage, modeledHosting: model, actualHosting: hosting,
    actualSupport: support, actualTotal: total,
    hostingMinusModel: hosting !== null && model !== null ? rounded(hosting - model) : null
  };
}

export function compareCosts(raw) {
  let parsed;
  try {
    parsed = input.parse(raw);
  } catch {
    throw new InputError("Check the month, company IDs, samples, rates and actual cost fields in docs/MANAGED_HOSTING.md.");
  }
  const { source, month, rates, companies } = parsed;
  check(new Set(companies.map(c => c.id)).size === companies.length, "Duplicate company in the same month.");
  const [year, number] = month.split("-").map(Number);
  const totalMinutes = new Date(Date.UTC(year, number, 0)).getUTCDate() * 1440;
  const rows = companies.map(company => compare(company, month, rates, totalMinutes));
  const complete = rows.every(row => row.missing.length === 0);
  const totals = complete
    ? fields(["modeledHosting", "actualHosting", "actualSupport", "actualTotal", "hostingMinusModel"],
        key => rounded(sum(rows, row => row[key])))
    : null;
  return { source, month, currency: rates.currency, complete, companies: rows, totals };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    check(process.argv.length === 2 && !process.stdin.isTTY,
      "Use npm run --silent hosting:compare < private-input.json");
    let size = 0;
    const parts = [];
    for await (const chunk of process.stdin) {
      size += chunk.length;
      check(size <= 16 * 1024 * 1024, "Supply at most 16 MiB of monthly data.");
      parts.push(chunk);
    }
    const report = compareCosts(JSON.parse(Buffer.concat(parts).toString("utf8")));
    console.log(JSON.stringify(report, null, 2));
    if (!report.complete) process.exitCode = 2;
  } catch (error) {
    console.error(error instanceof InputError ? error.message : "Invalid hosting cost input.");
    process.exitCode = 1;
  }
}
