import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { setImmediate as next } from "node:timers/promises";
import { withQuickTunnel } from "./ticket-tunnel.mjs";

const origin = "https://ticket-test-12.trycloudflare.com";

function fixture(start) {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
  const cancel = new AbortController();
  const kills = [], stages = [];
  let command;
  child.kill = signal => {
    kills.push(signal);
    setImmediate(() => child.emit("exit", null, signal));
  };
  const launch = (binary, args, options) => {
    command = { binary, args, options };
    setImmediate(() => start(child, cancel));
    return child;
  };
  const check = (run, overrides) => withQuickTunnel({
    port: 4567, stage: label => stages.push(label), signal: cancel.signal, launch, ...overrides
  }, run);
  return { check, child, cancel, command: () => command, kills, stages };
}

test("the tunnel forwards only its loopback port and keeps its profile and address private", async () => {
  const site = fixture(child => {
    child.stderr.write("INF | " + origin.slice(0, 18));
    child.stderr.write(origin.slice(18) + "   |\n");
  });
  const value = await site.check(async location => {
    assert.equal(location, origin);
    const { binary, args, options } = site.command();
    assert.equal(binary, "cloudflared");
    assert.deepEqual(args, ["tunnel", "--no-autoupdate", "--protocol", "http2", "--url", "http://127.0.0.1:4567"]);
    const dir = options.cwd;
    assert.ok(existsSync(dir));
    assert.deepEqual(options.env, { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, XDG_CONFIG_HOME: dir });
    assert.deepEqual(options.stdio, ["ignore", "pipe", "pipe"]);
    return "complete";
  });
  assert.equal(value, "complete");
  assert.deepEqual(site.kills, ["SIGTERM"]);
  assert.equal(existsSync(site.command().options.cwd), false);
  assert.ok(!site.stages.join(" ").includes(origin));
});

test("a different domain, credentials, suffix, path or port cannot become the public origin", async () => {
  const site = fixture(child => {
    for (const invalid of [
      origin.replace("https:", "http:"), origin.replace("//", "//name@"), origin + ".invalid",
      origin + "/page", origin + ":8443", origin + "?option", origin + "#trailing", origin + "@example.org",
      "https://other.site.trycloudflare.com", "https://-leading.trycloudflare.com"
    ]) child.stdout.write(invalid + "\n");
    child.stdout.write(origin + "\n");
  });
  await site.check(async found => {
    assert.equal(found, origin);
    assert.equal(site.command().binary, "/tools/cloudflared");
  }, { binary: "/tools/cloudflared" });
});

test("invalid ports or an existing cancellation never launch a tunnel", async () => {
  const site = fixture(assert.fail);
  for (const port of [0, 65536, 80.5, "80", "80/other"]) {
    await assert.rejects(site.check(assert.fail, { port }), /Invalid local port/);
  }
  site.cancel.abort();
  await assert.rejects(site.check(assert.fail), /tunnel unavailable/);
  assert.equal(site.command(), undefined);
});

test("startup error, timeout, early exit and cancellation keep logs private and clean up", async () => {
  for (const failure of ["error", "timeout", "exit", "cancel"]) {
    const site = fixture((child, cancel) => {
      if (failure === "error") child.emit("error", new Error(origin));
      if (failure === "exit") child.emit("exit", 1);
      if (failure === "cancel") cancel.abort(new Error(origin));
    });
    await assert.rejects(site.check(assert.fail, { startupTimeout: failure === "timeout" ? 15 : 1000 }),
      { message: "Temporary HTTPS tunnel unavailable." });
    assert.deepEqual(site.kills, failure === "exit" ? [] : ["SIGTERM"]);
    assert.equal(existsSync(site.command().options.cwd), false);
  }
});

test("tunnel loss does not interrupt the caller's endpoint cleanup", async () => {
  const site = fixture(child => child.stdout.write(origin + "\n"));
  let cleaned = false;
  await assert.rejects(site.check(async () => {
    site.child.emit("exit", 1);
    await next();
    assert.ok(existsSync(site.command().options.cwd));
    cleaned = true;
  }), /tunnel interrupted/);
  assert.ok(cleaned);
  assert.equal(existsSync(site.command().options.cwd), false);
});

test("when the caller aborts or fails the process closes after its cleanup", async () => {
  const site = fixture(child => child.stdout.write(origin + "\n"));
  await assert.rejects(site.check(async () => {
    site.cancel.abort();
    await next();
    assert.deepEqual(site.kills, []);
    throw new Error("caller failed");
  }), /caller failed/);
  assert.deepEqual(site.kills, ["SIGTERM"]);
  assert.equal(existsSync(site.command().options.cwd), false);
});
