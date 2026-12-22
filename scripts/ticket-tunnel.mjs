import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

// Accept one complete origin from the Quick Tunnel banner. Never forward
// process output, even on failure. It includes the temporary public address.
const banner = /(?:^|[\s|])(https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.trycloudflare\.com)(?=[\s|]|$)/;

async function waitForOrigin(child, signal, timeout) {
  let timer, fail;
  try {
    return await new Promise((resolve, reject) => {
      fail = () => reject(new Error("Temporary HTTPS tunnel unavailable."));
      timer = setTimeout(fail, timeout);
      child.once("exit", fail);
      child.once("close", fail);
      child.on("error", fail);
      signal?.addEventListener("abort", fail, { once: true });
      for (const stream of [child.stdout, child.stderr]) {
        const lines = createInterface({ input: stream });
        lines.on("error", fail);
        lines.on("line", text => {
          const match = banner.exec(text);
          if (match) resolve(match[1]);
        });
      }
    });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", fail);
  }
}

export async function withQuickTunnel({
  port, stage, signal, binary = "cloudflared", launch = spawn, startupTimeout = 60000
}, run) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid local port.");
  stage("temporary public HTTPS tunnel");
  const dir = await mkdtemp(join(tmpdir(), "ticket-tunnel-"));
  let child, finished, stopped = false;
  try {
    let origin;
    try {
      if (signal?.aborted) throw new Error();
      child = launch(binary, [
        "tunnel", "--no-autoupdate", "--protocol", "http2", "--url", "http://127.0.0.1:" + port
      ], {
        cwd: dir, stdio: ["ignore", "pipe", "pipe"],
        env: { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, XDG_CONFIG_HOME: dir }
      });
      finished = new Promise(resolve => {
        const done = () => { stopped = true; resolve(); };
        child.once("exit", done);
        child.once("close", done);
      });
      origin = await waitForOrigin(child, signal, startupTimeout);
      if (stopped || signal?.aborted) throw new Error();
    } catch {
      throw new Error("Temporary HTTPS tunnel unavailable.");
    }
    // The caller owns Stripe cleanup. Never abandon that work on tunnel loss.
    const result = await run(origin);
    if (stopped || signal?.aborted) throw new Error("Temporary HTTPS tunnel interrupted.");
    return result;
  } finally {
    try {
      if (child && !stopped) {
        child.kill("SIGTERM");
        const force = setTimeout(() => {
          if (!stopped) child.kill("SIGKILL");
        }, 3000);
        await finished;
        clearTimeout(force);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}
