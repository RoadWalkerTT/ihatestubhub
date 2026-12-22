import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { stripeMode } from "../apps/api/dist/readiness.js";
import { pilotId, readPrivate } from "./company-stack.mjs";
import { SetupError } from "./setup-recovery.mjs";

const home = join(homedir(), ".local", "share", "fairfirst");
export const defaultFreeDirectory = join(home, "self-host");
export const pilotCommands = ["plan", "start", "status", "stop", "verify", "verify-public"];
export const pilotUsage = "Use npm run setup -- pilot " + pilotCommands.join(" | ") + ". See docs/PAID_SELF_HOSTING.md.";

export function paymentSettings(settings, mail) {
  const { STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET } = settings ?? {};
  if (typeof STRIPE_SECRET_KEY !== "string" || stripeMode(STRIPE_SECRET_KEY) !== "test")
    throw new SetupError("Supply a Stripe test API key for this ticket pilot. Live credentials are disabled.");
  if (typeof STRIPE_WEBHOOK_SECRET !== "string" || !/^whsec_[A-Za-z0-9]{16,}$/.test(STRIPE_WEBHOOK_SECRET))
    throw new SetupError("Supply the signing secret for this test site's /api-proxy/webhooks/stripe endpoint.");
  if ([STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET].includes(mail.OTP_DELIVERY_TOKEN))
    throw new SetupError("Use distinct credentials for the mail relay and Stripe.");
  return { STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET };
}

// Resolve existing parents too. A new path through a symlink must not create
// a pilot inside the free installation or the source tree.
function canonical(path) {
  if (!isAbsolute(path)) throw new SetupError("Use absolute paths for PILOT_DIR and SELF_HOST_DIR.");
  let current = resolve(path);
  const parts = [];
  while (!existsSync(current)) {
    parts.unshift(basename(current));
    current = dirname(current);
  }
  return join(realpathSync(current), ...parts);
}

function contains(parent, child) {
  const rel = relative(parent, child);
  return rel !== ".." && !rel.startsWith(".." + sep);
}

export function pilotLocation(env, root) {
  const path = env.PILOT_DIR ?? join(home, "ticket-pilot");
  const dir = canonical(path);
  const free = canonical(env.SELF_HOST_DIR ?? defaultFreeDirectory);
  if (contains(root, dir) || contains(free, dir) || contains(dir, free))
    throw new SetupError("Choose a separate PILOT_DIR outside the checkout and the free site directory.");
  return { path, free };
}

export function checkPilotIsolation(state, free, env) {
  if (state.id !== pilotId || !state.selfHost?.pilot || state.hostingVersion || state.move)
    throw new SetupError("Choose an isolated ticket pilot. Hosting moves and shared storage are disabled.");
  const conflicts = (host, port) => host === state.host || port === state.selfHost.port;
  if (conflicts(URL.parse(env.SELF_HOST_ORIGIN ?? "")?.hostname, env.SELF_HOST_PORT))
    throw new SetupError("Choose a different HTTPS hostname and loopback port from the free site.");
  const file = join(free, "instance.private.json");
  if (!existsSync(file)) return;
  let other;
  try {
    other = readPrivate(file);
    if (!other?.selfHost?.port || !other.host || !other.project) throw new Error();
  } catch {
    throw new SetupError("Check the free site's private file and permissions before preparing the pilot.");
  }
  if (conflicts(other.host, other.selfHost.port) || other.project === state.project)
    throw new SetupError("Keep the pilot hostname, loopback port and Docker project separate from the free site.");
}

export function pilotNext(log) {
  log("[NEXT] Use the pilot HTTPS hostname for /api-proxy/webhooks/stripe. Keep live sales disabled.");
  log("[NEXT] Run npm run setup -- pilot verify after connecting HTTPS.");
  log("[NEXT] Complete the separate P0.4 inbox, signed callback and order checks in docs/PAID_SELF_HOSTING.md.");
}
