import { expect, it, vi } from "vitest";
import { Settlements } from "../services/settlements.js";

it("only shares in-flight work for the same company, checkout, session and payment", async () => {
  const first = new Settlements<number>();
  const second = new Settlements<number>();
  let count = 0;
  const settle = vi.fn(async () => ++count);
  const run = () => first.run("one", "session", "payment", settle);
  const results = await Promise.all([
    run(), run(),
    second.run("one", "session", "payment", settle),
    first.run("two", "session", "payment", settle),
    first.run("one", "other", "payment", settle),
    first.run("one", "session", "other", settle)
  ]);
  expect(results).toEqual([1, 1, 2, 3, 4, 5]);
  expect(await run()).toBe(6);
});

it("propagates failed work to every waiter and allows the next settlement attempt", async () => {
  const group = new Settlements<string>();
  const settle = vi.fn(async () => "paid").mockRejectedValueOnce(new Error("Interrupted"));
  const run = () => group.run("one", "session", "payment", settle);
  const results = await Promise.allSettled([run(), run()]);
  expect(results.map(r => r.status)).toEqual(["rejected", "rejected"]);
  expect(settle).toHaveBeenCalledTimes(1);
  expect(await run()).toBe("paid");
  expect(settle).toHaveBeenCalledTimes(2);
});
