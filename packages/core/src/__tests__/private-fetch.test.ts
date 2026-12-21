import { afterEach, expect, it, vi } from "vitest";
import { fetchPrivate } from "../registry-client.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("bounds requests per origin and releases queued calls on upstream failure without replay", async () => {
  const pending: (() => void)[] = [];
  const send = vi.fn(async (url: string) => {
    if (url.includes("second")) return new Response("other");
    await new Promise<void>(resolve => pending.push(resolve));
    if (url.endsWith("/0")) throw new Error("upstream stopped");
    return new Response(url);
  });
  vi.stubGlobal("fetch", send);
  const base = "https://first.example.invalid/";
  const work = Promise.allSettled(Array.from({ length: 25 }, (_, i) =>
    fetchPrivate(base + i, { method: "POST" })
  ));
  expect(pending).toHaveLength(24);
  const other = await fetchPrivate("https://second.example.invalid/site", {});
  expect(await other.text()).toBe("other");
  pending.shift()!();
  await vi.waitFor(() => expect(pending).toHaveLength(24));
  for (const finish of pending) finish();
  const results = await work;
  expect(results[0]?.status).toBe("rejected");
  expect(results.filter(r => r.status === "fulfilled")).toHaveLength(24);
  expect(send).toHaveBeenCalledTimes(26);
  expect(new Set(send.mock.calls.map(([url]) => url)).size).toBe(26);
});

it("never sends a queued write after the waiting deadline or caller cancellation", async () => {
  vi.useFakeTimers();
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const send = vi.fn(async () => { await hold; return new Response(); });
  vi.stubGlobal("fetch", send);
  const base = "https://busy.example.invalid/";
  const work = Array.from({ length: 24 }, () => fetchPrivate(base, {}));
  const timeout = expect(fetchPrivate(base, { method: "POST" })).rejects.toThrow(/busy/);
  await vi.advanceTimersByTimeAsync(3000);
  await timeout;
  const controller = new AbortController();
  const canceled = expect(fetchPrivate(base, { signal: controller.signal, method: "POST" })).rejects.toThrow();
  controller.abort();
  release();
  await Promise.all([...work, canceled]);
  expect(send).toHaveBeenCalledTimes(24);
});
