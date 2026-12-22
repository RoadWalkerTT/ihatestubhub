// Start through the normal installer with a fresh private pilot directory.
// The four production containers and their data are owned by this run only.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dockerFor, localDocker, pilotId, readPrivate } from "./company-stack.mjs";
import { certificate, portNumber, removeBuilds, startRelay } from "./install-fixture.mjs";

async function line(relay) {
  let timer;
  try {
    const item = await Promise.race([
      relay.lines.next(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Mail relay timeout.")), 20000); })
    ]);
    if (item.done) throw new Error("Mail relay stopped.");
    return item.value;
  } finally {
    clearTimeout(timer);
  }
}

export async function withDeployment({ origin, key, secret, email, mail, stage }, run) {
  const docker = localDocker();
  const port = await portNumber();
  const root = mkdtempSync(join(realpathSync(tmpdir()), "ticket-deployment-"));
  const dir = join(root, "pilot");
  const env = { ...docker, PILOT_DIR: dir, SELF_HOST_DIR: join(root, "free") };
  const filename = join(dir, "instance.private.json");
  const cert = join(dir, "relay-ca.pem"), pem = join(root, "key.pem");
  const token = randomUUID(), name = "ticket-relay-" + randomUUID();
  let relay;
  function installer(command, inputs = {}) {
    const result = spawnSync(process.execPath, ["scripts/setup.mjs", "pilot", command], {
      env: { ...env, ...inputs }, stdio: ["ignore", "pipe", "pipe"], timeout: 420000
    });
    if (result.status !== 0) throw new Error("Deployment " + command + " failed.");
  }
  function pilot() {
    const state = readPrivate(filename);
    if (state.id !== pilotId || !state.selfHost?.pilot || !/^fairfirst-[a-f0-9]{24}$/.test(state.project) ||
        state.host !== new URL(origin).hostname || state.selfHost.port !== String(port))
      throw new Error("Unexpected installation scope.");
    return state;
  }
  try {
    stage("production self-hosted pilot installation");
    mkdirSync(dir, { mode: 0o700 });
    if (!mail) certificate("relay", pem, cert);
    installer("start", {
      PILOT_WEB_ORIGIN: origin, PILOT_PORT: String(port),
      PILOT_ORGANIZER_EMAIL: randomUUID() + "@example.invalid",
      PILOT_OTP_DELIVERY_URL: mail ? mail.url : "https://relay:8443/send",
      PILOT_OTP_DELIVERY_TOKEN: mail ? mail.token : token,
      PILOT_STRIPE_SECRET_KEY: key, PILOT_STRIPE_WEBHOOK_SECRET: secret
    });
    const state = pilot(), compose = dockerFor(state, dir);
    if (!mail) {
      stage("private single-recipient HTTPS relay");
      relay = startRelay({
        name, image: compose(["images", "-q", "api"]), project: state.project,
        docker, email, staffInbox: email, token, key: pem, cert
      });
      if (await line(relay) !== "ready") throw new Error("Relay unavailable.");
    }
    installer("status");
    return await run({
      port, compose,
      // Only the local test relay bridges to a caller-supplied delivery
      // method. With an operator relay the browser waits for the real inbox.
      receive: relay ? () => line(relay) : undefined,
      restart() {
        compose(["restart", "api", "web"], { timeout: 90000 });
        compose(["up", "-d", "--no-build", "--no-recreate", "--wait", "api", "web"], { timeout: 120000 });
        installer("status");
      }
    });
  } finally {
    let relayStopped = !relay;
    if (relay) {
      const stopped = spawnSync("docker", ["rm", "-f", name], { env: docker, stdio: "pipe", timeout: 30000 });
      // Always attempt stack teardown, even if removing the relay failed.
      relayStopped = stopped.status === 0;
    }
    try {
      if (existsSync(filename)) {
        const state = pilot();
        dockerFor(state, dir)(["down", "-v", "--rmi", "local"], { timeout: 120000 });
        removeBuilds(state.project, docker);
      }
      rmSync(root, { recursive: true, force: true });
      if (!relayStopped) throw new Error();
    } catch {
      stage("unconfirmed temporary Docker cleanup");
      throw new Error("Inspect the disposable deployment before retrying.");
    }
  }
}
