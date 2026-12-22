import assert from "node:assert/strict";
import { test } from "node:test";
import { Metrics, summary } from "./metrics.mjs";
import { maxRounds, sustained, verifySustainedRequests } from "./sustained.mjs";

test("latency uses nearest-rank percentiles and throughput uses the request time span", () => {
  const measured = summary(Array.from({ length: 20 }, (_, i) => ({ ms: 20 - i, end: 100 })));
  assert.deepEqual(measured, { count: 20, seconds: 0.02, perSecond: 1000, p50: 10, p95: 19, max: 20 });
});

test("large runs retain the exact nearest rank, even at the latency threshold", () => {
  const m = new Metrics();
  const samples = Array.from({ length: 200000 }, (_, i) => ({ ms: i < 10000 ? 501 : 499, end: i + 501 }));
  m.groups.set("sustained.enter ok 201", samples);
  const { requests: [row], api } = m.report();
  assert.deepEqual(api.aboveTarget, []);
  assert.deepEqual([row.seconds, row.p95, row.max], [200.5, 499, 501]);
  samples[10000].ms = 499.1;
  assert.deepEqual(m.report().api.aboveTarget, ["sustained.enter"]);
});

test("expected rejections, homepage rendering and injected faults stay outside API p95", () => {
  const m = new Metrics();
  const start = performance.now() - 600;
  m.record("catalog", 200, true, start);
  m.record("homepage", 200, true, start);
  m.record("registry.slow", 200, true, start);
  m.record("race", 409, true, start);
  m.record("catalog", 503, false, start);
  m.record("catalog", 0, false, start);
  const report = m.report();
  assert.deepEqual(report.api.aboveTarget, ["catalog"]);
  assert.equal(report.unexpected, 2);
  assert.equal(report.requests.find(r => r.operation === "race").result, "expected");
});

test("the API target requires a reported p95 strictly under 500 ms for each operation", () => {
  const m = new Metrics();
  m.groups.set("lottery.enter ok 201", [{ ms: 499, end: 600 }]);
  m.groups.set("direct.poll ok 200", [{ ms: 500, end: 600 }]);
  m.groups.set("direct.poll ok 202", [{ ms: 501, end: 600 }]);
  assert.deepEqual(m.report().api, { targetP95: 500, aboveTarget: ["direct.poll"] });
});

test("a failed burst waits for every worker and counts failed operations separately", async () => {
  const m = new Metrics();
  let finished = false;
  await assert.rejects(m.burst("mixed", 2, async i => {
    if (i === 0) throw new Error("failed");
    await new Promise(resolve => setImmediate(resolve));
    finished = true;
  }), /failed/);
  assert.equal(finished, true);
  assert.equal(m.waves[0].failed, 1);
});

const size = { entries: 500, buyers: 100, scanners: 50 };

test("a full minute of consecutive mixed waves uses fresh inventory and verifies both companies", async () => {
  let time = 0;
  let prepared = 0;
  let checked = 0;
  let waves = 0;
  const h = {
    sites: ["north", "south"],
    async wave(name, n, work) {
      assert.equal(prepared, 2 * maxRounds);
      assert.equal(checked, 0);
      assert.equal(n, 650);
      assert.equal(name, "sustained." + (waves + 1));
      for (let i = 0; i < n; i++) await work(this.sites[i % 2], Math.floor(i / 2));
      waves++;
      time += 29999.9;
    }
  };
  const result = await sustained(h, size, {
    interrupted: () => false, now: () => time,
    isolation: async () => { time += 90000; },
    prepare: async (site, round) => {
      prepared++;
      const record = (name, count) => {
        const seen = new Set();
        return {
          run(i, metric) {
            assert.equal(waves, round);
            assert.equal(metric, name);
            assert.ok(i >= 0 && i < count);
            seen.add(i);
          },
          verify() {
            assert.equal(waves, 3);
            assert.equal(seen.size, count);
            checked++;
          }
        };
      };
      const entries = record("sustained.enter", 250);
      const sales = record("sustained", 50);
      const scans = record("sustained.scan", 25);
      return {
        lottery: { enter: entries.run, verifyPending: entries.verify },
        sale: { buy: sales.run, verify: sales.verify },
        gate: { scan: (i, { metric }) => scans.run(i, metric), verify: scans.verify }
      };
    }
  });
  assert.equal(checked, 3 * 3 * 2);
  assert.deepEqual(result, {
    targetSeconds: 60, seconds: 90, preparedRounds: maxRounds, rounds: 3, entries: 1500, paid: 300, admitted: 150
  });
});

test("interruption, exhaustion of fixtures and reconciliation errors cannot yield a passing run", async () => {
  let waves = 0;
  const h = { sites: [0, 1], wave: async () => { waves++; } };
  const options = {
    prepare: async () => ({ lottery: { verifyPending() { throw new Error("wrong owner"); } } }),
    isolation: async () => {}, interrupted: () => false, now: () => waves * 10
  };
  await assert.rejects(sustained(h, size, { ...options, interrupted: () => waves === 1 }), /Interrupted/);
  await assert.rejects(sustained(h, size, options), /fresh events/);
  assert.equal(waves, maxRounds + 1);
  await assert.rejects(sustained(h, size, { ...options, now: () => waves * 60000 }), /wrong owner/);
});

test("a skipped buyer callback or replay fails the sustained coverage check", () => {
  const result = { entries: 10, paid: 2, admitted: 1 };
  const rows = ["enter", "buy", "poll", "retry", "scan", "callback", "replay"].map(name => ({
    operation: "sustained." + name, count: name === "enter" ? 10 : name === "scan" ? 1 : 2, result: "ok"
  }));
  verifySustainedRequests(rows, result);
  rows.at(-1).result = "error";
  assert.throws(() => verifySustainedRequests(rows, result), /replay/);
  rows.pop();
  rows.at(-1).count = 1;
  assert.throws(() => verifySustainedRequests(rows, result), /callback/);
});
