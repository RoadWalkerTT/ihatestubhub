import assert from "node:assert/strict";
import { test } from "node:test";
import { Metrics, summary } from "./metrics.mjs";

test("latency uses nearest-rank percentiles and throughput uses the request time span", () => {
  const measured = summary(Array.from({ length: 20 }, (_, i) => ({ ms: 20 - i, end: 100 })));
  assert.deepEqual(measured, { count: 20, seconds: 0.02, perSecond: 1000, p50: 10, p95: 19, max: 20 });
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
