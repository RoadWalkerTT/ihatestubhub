// Disposable local environments only. Never accept an arbitrary target URL.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { Agent } from "node:http";
import { arch, cpus, platform, totalmem } from "node:os";
import { environment } from "./load/environment.mjs";
import { gates, prepareGate } from "./load/gates.mjs";
import { lottery, prepareLottery } from "./load/lottery.mjs";
import { Metrics, TrialError } from "./load/metrics.mjs";
import { prepareSale, sales } from "./load/sales.mjs";
import { maxRounds, sustained, verifySustainedRequests } from "./load/sustained.mjs";

const args = process.argv.slice(2);
const longRun = args.includes("--sustained");
if ((longRun && !args.includes("--stress")) ||
    args.some(arg => !["--stress", "--sustained", "--json", "--cold", "--check-p95"].includes(arg))) {
  console.error("Usage: npm run trial:load -- [--stress [--sustained]] [--json] [--cold] [--check-p95]");
  process.exit(2);
}
const cold = args.includes("--cold");
const stress = args.includes("--stress");
const size = stress
  ? { visitors: 1000, entries: 500, buyers: 100, scanners: 50 }
  : { visitors: 20, entries: 20, buyers: 8, scanners: 4 };
const metrics = new Metrics();
const cleanup = [];
const checks = {};
const started = Date.now();
let stage = "setup";

async function catalog(site, metric, replica, agent) {
  const { events } = await site.call("/api/events", { metric, replica, agent });
  const markers = events.filter(e => e.slug === "shared");
  assert.ok(markers.length === 1 && markers[0].name === site.title && markers[0].id === site.marker);
  const ids = new Set(events.map(e => e.id));
  assert.ok(ids.size === events.length && ids.size === site.expectedIds.size);
  assert.ok(events.every(e => site.expectedIds.has(e.id)));
  assert.ok(events.every(e => e.tiers.every(t => t.allocatedCount + (t.heldCount ?? 0) <= t.totalCapacity)));
}

async function isolation(h) {
  for (const [i, site] of h.sites.entries()) {
    const other = h.sites[1 - i];
    site.expectedIds = new Set((await site.services.ticketing.listEvents()).map(e => e.id));
    for (const replica of [0, 1]) {
      await catalog(site, undefined, replica);
      const { defaults } = await site.call("/api/site", { replica });
      assert.equal(defaults.site.title, site.title);
      await site.call("/api/organizer/site", { replica, token: other.admin, expected: 401 });
      await site.call("/api/wallet", { replica, token: other.fans[0].token, expected: 401 });
      await site.call("/api/organizer/hosting", { replica, token: other.admin, expected: 401 });
      const { draft } = await site.call("/api/organizer/site", { replica, token: site.admin });
      const { hosting } = await site.call("/api/organizer/hosting", { replica, token: site.admin });
      assert.equal(draft.site.title, site.id + " private");
      assert.ok(hosting.invoices.length === 1 && hosting.invoices[0].id === site.invoice);
    }
  }
}

async function browse(h, count) {
  // One connection per visitor. Separate TCP admission from simultaneous
  // requests on established connections. --cold also stresses the listen queue.
  const visitors = Array.from({ length: count }, (_, i) => ({
    site: h.sites[i % 2], replica: Math.floor(i / 2) % 2,
    agent: new Agent({ keepAlive: true, maxSockets: 1, timeout: 15000 })
  }));
  try {
    if (!cold) {
      for (let i = 0; i < count; i += 100) {
        await Promise.all(visitors.slice(i, i + 100).map(async ({ site, replica, agent }) => {
          const health = await site.call("/health", { replica, agent });
          assert.ok(health.dbDriver === "postgres" && health.coordinator === "redis");
        }));
      }
    }
    await metrics.burst("homepage", count, async i => {
      const { site, agent, replica } = visitors[i];
      const html = await site.call("/", { metric: "homepage", agent, replica });
      assert.ok(html.includes(site.title) && !html.includes(h.sites.find(s => s !== site).title));
    });
    await metrics.burst("catalog", count, async i => {
      const { site, agent, replica } = visitors[i];
      await catalog(site, "catalog", replica, agent);
    });
    return { pages: count, catalogs: count };
  } finally {
    for (const { agent } of visitors) agent.destroy();
  }
}

async function combined(h, { buyers, scanners }, outage) {
  const jobs = new Map();
  for (const site of h.sites) {
    jobs.set(site, {
      sale: await prepareSale(site, buyers / 2), gate: await prepareGate(site, scanners / 2)
    });
  }
  const phase = outage ? "recovery" : "mixed";
  const burst = (name, work) => h.wave(name, buyers + scanners, (site, i) => {
    const { sale, gate } = jobs.get(site);
    return i < buyers / 2 ? work(sale, null, i, site) : work(null, gate, i - buyers / 2, site);
  });
  const verify = async n => {
    for (const { sale, gate } of jobs.values()) {
      await sale.verify(n);
      await gate.verify(n);
    }
  };
  if (outage) {
    await isolation(h);
    h.reader.delay(100);
    await h.wave("registry.slow", buyers, async site => { await catalog(site, "registry.slow"); });
    h.reader.delay(0);
    h.reader.suspend("north");
    await h.wave("registry.suspended", buyers, async site => {
      if (site.id === "north") await site.call("/api/events", { expected: 421, metric: "registry.blocked" });
      else await catalog(site, "registry.active");
    });
    await h.reader.stop();
    await burst("registry.down", (sale, gate, i, site) => {
      if (gate) return gate.scan(i, { expected: 503, metric: "registry.scan" });
      const { path, token, body } = sale.request(i);
      return site.call(path, {
        token, body, expected: 503, metric: "registry.buy"
      });
    });
    await h.reader.restart();
    for (const replica of [0, 1]) {
      await h.sites[0].call("/api/events", { expected: 421, replica });
      await catalog(h.sites[1], undefined, replica);
    }
    h.reader.suspend();
    await verify(0);
  }
  await burst(phase, (sale, gate, i) =>
    sale ? sale.buy(i, phase) : gate.scan(i, { metric: phase + ".scan" })
  );
  await verify();
  if (outage) {
    await burst("recovery.replay", (sale, gate, i) =>
      sale ? sale.buy(i, "recovery.again") : gate.scan(i, { expected: 409, metric: "recovery.repeat" })
    );
    await verify();
  }
  return { paid: buyers, admitted: scanners };
}

async function sustainedStress(h) {
  const result = await sustained(h, size, {
    interrupted: () => interrupted, isolation,
    async prepare(site, round) {
      const count = size.buyers / h.sites.length;
      return {
        lottery: await prepareLottery(site, "sustained-lottery-" + round, count),
        sale: await prepareSale(site, count),
        gate: await prepareGate(site, size.scanners / h.sites.length, false, "sustained-gate-" + round)
      };
    }
  });
  verifySustainedRequests(metrics.report().requests, result);
  return result;
}

function where(error) {
  if (error instanceof TrialError) return error.message;
  const frame = error.stack?.match(/(?:scripts\/load\/|scripts\/)([a-z-]+\.mjs:\d+)/);
  return "Check failed at " + (frame?.[1] ?? stage);
}

function revision() {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: "pipe" }).trim();
  try {
    return { revision: git("rev-parse", "--short", "HEAD"), dirty: !!git("status", "--porcelain") };
  } catch {
    return { revision: "unavailable" };
  }
}

const report = {
  profile: longRun ? "sustained" : stress ? "stress" : "control", cold, size, ...revision(),
  host: { os: platform(), arch: arch(), cpu: cpus()[0].model, threads: cpus().length,
    memoryGiB: Math.round(totalmem() / 2 ** 30), node: process.version },
  checks
};
let interrupted = false;
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => { interrupted = true; });
try {
  const monthlyEvents = 100 + (longRun ? 3 * maxRounds : 0);
  const h = await environment(metrics, size.entries / 2, cleanup, monthlyEvents);
  const stages = [
    ["lottery", () => lottery(h, size.entries, size.buyers)],
    ["direct", () => sales(h, size.buyers)],
    ["gate", () => gates(h, size.scanners)],
    ["mixed", () => combined(h, size, false)],
    ["recovery", () => combined(h, size, true)],
    ["browse", () => browse(h, size.visitors)]
  ];
  if (longRun) stages.push(["sustained", () => sustainedStress(h)]);
  for (const [name, run] of stages) {
    if (interrupted) throw new TrialError("Interrupted");
    stage = name;
    console.error("Checking " + name);
    await isolation(h);
    const result = await run();
    await isolation(h);
    if (interrupted) throw new TrialError("Interrupted");
    checks[name] = result;
  }
} catch (error) {
  report.failure = stage + ": " + where(error);
  process.exitCode = 1;
} finally {
  metrics.agent.destroy();
  report.cleaned = true;
  for (const dispose of cleanup.reverse()) {
    try { await dispose(); } catch { report.cleaned = false; process.exitCode = 1; }
  }
  Object.assign(report, metrics.report(), { elapsedSeconds: (Date.now() - started) / 1000 });
  if (args.includes("--check-p95") && report.api.aboveTarget.length) process.exitCode = 1;
  if (args.includes("--json")) console.log(JSON.stringify(report));
  else {
    const { waves, requests, ...overview } = report;
    console.log(overview);
    console.table(waves);
    console.table(requests);
  }
}
