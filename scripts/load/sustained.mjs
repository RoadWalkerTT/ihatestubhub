import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { TrialError } from "./metrics.mjs";

const durationMs = 60_000;
export const maxRounds = 120;

// Each lane starts a mix of 10 registrations, two buyers and one scanner.
// The driver alternates companies before passing the company-local index.
export async function sustained(h, size, { prepare, isolation, interrupted, now = () => performance.now() }) {
  const { entries, buyers, scanners } = size;
  const registrations = entries / scanners;
  const purchases = buyers / scanners;
  assert.ok(Number.isInteger(registrations) && Number.isInteger(purchases));
  const width = registrations + purchases + 1;
  const workers = entries + buyers + scanners;
  function checkInterrupt() {
    if (interrupted()) throw new TrialError("Interrupted");
  }

  // Pre-stage a finite supply of independent inventory so no fixture creation
  // or reconciliation can count towards the minute of continuous traffic.
  const fixtures = [];
  for (let round = 0; round < maxRounds; round++) {
    checkInterrupt();
    const jobs = new Map();
    for (const site of h.sites) jobs.set(site, await prepare(site, round));
    fixtures.push(jobs);
  }
  checkInterrupt();
  await isolation(h);

  let rounds = 0;
  const start = now();
  let elapsed = 0;
  do {
    checkInterrupt();
    const jobs = fixtures[rounds];
    if (!jobs) throw new TrialError("Ran out of fresh events before 60 seconds");
    await h.wave("sustained." + (rounds + 1), workers, (site, i) => {
      const { lottery, sale, gate } = jobs.get(site);
      const lane = Math.floor(i / width);
      const slot = i % width;
      if (slot < registrations) return lottery.enter(lane * registrations + slot, "sustained.enter");
      if (slot < width - 1) return sale.buy(lane * purchases + slot - registrations, "sustained");
      return gate.scan(lane, { metric: "sustained.scan" });
    });
    rounds++;
    elapsed = now() - start;
  } while (elapsed < durationMs);

  for (const jobs of fixtures.slice(0, rounds)) {
    checkInterrupt();
    for (const { lottery, sale, gate } of jobs.values()) {
      await lottery.verifyPending(entries / h.sites.length);
      await sale.verify();
      await gate.verify();
    }
  }
  return {
    targetSeconds: durationMs / 1000, seconds: +(elapsed / 1000).toFixed(3),
    preparedRounds: maxRounds, rounds, entries: rounds * entries, paid: rounds * buyers, admitted: rounds * scanners
  };
}

// A premature PAID response could skip the callback race while still passing
// an inventory check. Require every measured request path for every buyer.
export function verifySustainedRequests(rows, { entries, paid, admitted }) {
  const expected = {
    enter: entries, buy: paid, poll: paid, callback: paid, replay: paid, retry: paid, scan: admitted
  };
  for (const [operation, count] of Object.entries(expected)) {
    const samples = rows.filter(row => row.operation === "sustained." + operation && row.result === "ok");
    assert.equal(samples.reduce((n, sample) => n + sample.count, 0), count, "Incomplete sustained " + operation);
  }
}
