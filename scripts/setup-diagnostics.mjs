import { hash } from "node:crypto";
import { get } from "node:http";
import { readinessChecks } from "../apps/api/dist/readiness.js";
import { loopbackOrigin, pilotId } from "./company-stack.mjs";

const timeout = 10000;

// Do not forward Compose output, SQL results, network errors or responses to
// the terminal. Even a failed process may include private environment data.
function probe(compose, args, input) {
  try {
    return compose(args, { timeout, input });
  } catch {
    return undefined;
  }
}

function localJSON(state, path) {
  return new Promise((resolve) => {
    const req = get(
      loopbackOrigin(state.selfHost.port) + "/api-proxy/" + path,
      {
        headers: { host: state.host },
        signal: AbortSignal.timeout(5000),
        agent: false
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("error", () => resolve(null));
        res.on("data", (chunk) => {
          body += chunk;
          if (body.length > (path === "api/site" ? 2097152 : 16384)) res.destroy(new Error());
        });
        res.on("end", () => {
          try {
            resolve(res.statusCode === 200 ? JSON.parse(body) : null);
          } catch {
            resolve(null);
          }
        });
      }
    );
    req.on("error", () => resolve(null));
  });
}

export function matchesAPI(state, health) {
  return (
    health?.service === "ihatestubhub-api" &&
    health.status === "ok" &&
    health.dbDriver === "postgres" &&
    health.coordinator === "redis" &&
    health.demoSandboxMode === false &&
    health.paymentProvider === (state.selfHost.pilot ? "stripe" : "mock-psp")
  );
}

export function matchesPilot(state, pilot) {
  return pilot?.origin === "https://" + state.host && pilot.email === true && pilot.stripe === true;
}

export function pilotWalletEnabled(site) {
  return (site?.published ?? site?.defaults)?.features?.wallet === true;
}

export async function proxyReady(state) {
  if ((await localJSON(state, "ready"))?.status !== "ready") return false;
  if (!state.selfHost.pilot) return true;
  return (
    matchesAPI(state, await localJSON(state, "health")) &&
    matchesPilot(state, await localJSON(state, "api/pilot"))
  );
}

function pilotSettings(state, env, web, log) {
  const { pilot, mail } = state.selfHost;
  if (
    !["ORGANIZER_EMAIL", "OTP_DELIVERY_URL", "OTP_DELIVERY_TOKEN"].every(
      (key) => env[key]?.trim() && env[key] === mail?.[key]
    ) ||
    !["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"].every((key) => env[key] && env[key] === pilot[key])
  ) {
    log(
      "[FIX] Pilot settings — Restore the saved organizer, HTTPS relay and Stripe test credentials for this pilot."
    );
    return false;
  }
  // Only the single public configuration and its private route belong on the web service.
  const routes = JSON.stringify([{ id: state.id, host: state.host, api: state.api }]);
  if (
    state.hostingVersion !== undefined ||
    Object.keys(env).some((key) => key.startsWith("HOSTING_")) ||
    web?.COMPANY_ROUTES_JSON !== routes ||
    Object.keys(web).length !== 2 ||
    typeof web.SITE_CONFIG_JSON !== "string" ||
    web.SITE_CONFIG_JSON.replaceAll("$$", "$") !== env.SITE_CONFIG_JSON ||
    [env.STRIPE_SECRET_KEY, env.STRIPE_WEBHOOK_SECRET, env.OTP_DELIVERY_TOKEN].some(
      (value) => env.SITE_CONFIG_JSON.includes(JSON.stringify(value).slice(1, -1))
    )
  ) {
    log(
      "[FIX] Pilot isolation — Restore the self-host Compose files and remove private values from public site settings."
    );
    return false;
  }
  return true;
}

export function configuration(state, compose, log) {
  let services;
  try {
    services = JSON.parse(probe(compose, ["config", "--format", "json"])).services;
    if (
      !services.api.environment ||
      Object.values(services.api.environment).some((value) => typeof value !== "string") ||
      !services.web ||
      !services.postgres ||
      !services.redis
    )
      throw new Error();
  } catch {
    log("[FIX] Compose configuration — Check support for !reset and restore the project Compose files.");
    return;
  }
  const ports = services.web.ports;
  if (
    ["postgres", "redis", "api"].some((name) => services[name].ports?.length) ||
    ports?.length !== 1 ||
    ports[0]?.host_ip !== "127.0.0.1" ||
    String(ports[0].published) !== state.selfHost.port ||
    Number(ports[0].target) !== 3000
  ) {
    log(
      "[FIX] Port configuration — Restore the Compose files. Publish only the saved loopback port for the website."
    );
    return;
  }
  log("[PASS] Port configuration — Only the website is mapped to loopback.");
  // Compose escapes literal dollar signs in its serialized configuration so
  // it can be used as input again. The container receives the original values.
  const env = Object.fromEntries(
    Object.entries(services.api.environment).map(([key, value]) => [key, value.replaceAll("$$", "$")])
  );
  const pilot = !!state.selfHost.pilot;
  if (
    pilot !== (state.id === pilotId) ||
    env.PAYMENT_PROVIDER !== (pilot ? "stripe" : "mock") ||
    env.COMPANY_ID !== state.id ||
    env.WEB_ORIGIN !== "https://" + state.host
  ) {
    log(
      pilot
        ? "[FIX] Site binding — Check the isolated pilot directory, hostname, Stripe provider and Compose files."
        : "[FIX] Site binding — Restore the original free-event settings and Compose files for this installation."
    );
    return;
  }
  if (pilot && !pilotSettings(state, env, services.web.environment, log)) return;
  const checks = readinessChecks(env, pilot ? "pilot" : "launch");
  for (const { status, name, detail } of checks) {
    if (status !== "PASS") log("[" + status + "] " + name + " — " + detail);
  }
  if (checks.some((check) => check.status === "FIX")) return;
  log(
    pilot
      ? "[PASS] Saved settings — Isolated ticket pilot with Stripe test mode and HTTPS mail configuration."
      : "[PASS] Saved settings — Free events, production access and HTTPS mail configuration."
  );
  return env;
}

// Compare the saved plan with the API process environment. Only variable
// names enter the command. The fingerprints are never printed or persisted.
export function settingsMatch(compose, env) {
  const names = Object.keys(env).sort();
  const current = probe(
    compose,
    [
      "exec",
      "-T",
      "api",
      "node",
      "-e",
      'const names=JSON.parse(require("node:fs").readFileSync(0,"utf8"));' +
        'process.stdout.write(require("node:crypto").hash("sha256",JSON.stringify(names.map(k=>process.env[k]))));'
    ],
    JSON.stringify(names)
  );
  if (!current || !/^[0-9a-f]{64}$/.test(current)) return undefined;
  return current === hash("sha256", JSON.stringify(names.map((name) => env[name])));
}

const storageQuery = `SELECT company_id,
    EXISTS (SELECT 1 FROM identities WHERE role='ORGANIZER_ADMIN' AND NOT is_banned),
    EXISTS (SELECT 1 FROM auth_sessions s JOIN identities i ON i.id=s.identity_id
      WHERE i.role='ORGANIZER_ADMIN' AND NOT i.is_banned AND s.revoked_at IS NULL
      AND s.access_revision=i.access_revision AND s.expires_at>now())
  FROM installation_scope WHERE id=1;`;

export async function diagnose(state, compose, env, log, request = localJSON) {
  let passed = true;
  let retry = state.selfHost.pilot
    ? "Run npm run setup -- pilot start to reapply pilot settings."
    : "Run npm run setup to start or reapply settings.";
  function fix(name, detail) {
    passed = false;
    log("[FIX] " + name + " — " + detail);
  }
  const list = probe(compose, ["ps", "--status", "running", "--services"]);
  if (list === undefined) {
    fix("Service inventory", "Check Docker access with docker info and verify docker compose version.");
    return false;
  }
  const running = new Set(list.split(/\s+/));
  function up(service, name) {
    if (running.has(service)) return true;
    fix(name, "Service is not running. " + retry);
    return false;
  }
  let session;
  if (up("postgres", "PostgreSQL")) {
    const query = (input) => probe(
      compose,
      ["exec", "-T", "postgres", "psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", state.current],
      input
    );
    const result = query(storageQuery);
    const [company, admin, active] = result?.split("|") ?? [];
    if (result === undefined && state.initialized === false &&
        query("SELECT to_regclass('public.installation_scope') IS NULL;") === "t")
      fix("API initialization", "PostgreSQL answered but the site schema is missing. Check the API image build and startup, then retry setup. Keep the private directory and volume.");
    else if (result === undefined)
      fix("PostgreSQL", "Check database health, disk space and the original volume. Keep the existing data.");
    else if (company !== state.id) {
      retry = "Resolve the database binding first.";
      fix("Database binding", "Stop here. Recover the matching volume and private file before restarting.");
    } else if (!/^\S+\|[tf]\|[tf]$/.test(result))
      fix(
        "PostgreSQL",
        "Could not verify organizer access. Check the database schema and installed version."
      );
    else {
      log("[PASS] PostgreSQL — The database answered and belongs to this site.");
      if (admin !== "t")
        fix(
          "Organizer account",
          "Check the original administrator account and its access before signing in."
        );
      else {
        log("[PASS] Organizer account — An administrator has access.");
        session = active;
      }
    }
  }
  if (session === undefined) log("[SKIP] Organizer session — Verify the database and administrator first.");
  if (session === "t") log("[PASS] An organizer session is active.");
  if (up("redis", "Redis")) {
    if (probe(compose, ["exec", "-T", "redis", "redis-cli", "ping"]) === "PONG")
      log("[PASS] Redis — Responded to PING.");
    else fix("Redis", "Check Redis health and available memory. " + retry);
  }
  const api = up("api", "API");
  if (api) {
    const match = settingsMatch(compose, env);
    if (match === undefined)
      fix("API settings", "Check Docker access and whether the API container is restarting.");
    else if (match) log("[PASS] API settings — Running configuration matches the saved settings.");
    else fix("API settings", "Saved settings differ from the running API. Verify your edits. " + retry);
  }
  const web = up("web", "Website");
  if (web && api) {
    const [health, ready] = await Promise.all(
      ["health", "ready"].map((path) => request(state, path).catch(() => null))
    );
    if (!matchesAPI(state, health)) {
      fix("Website and API", "Check the saved hostname, loopback port and private API connection. " + retry);
    } else if (
      state.selfHost.pilot &&
      !matchesPilot(state, await request(state, "api/pilot").catch(() => null))
    ) {
      fix("Ticket pilot", "Check pilot routing, Stripe test mode and email delivery settings. " + retry);
    } else if (state.selfHost.pilot && !pilotWalletEnabled(await request(state, "api/site").catch(() => null))) {
      fix("Ticket wallet", "Check the site route and enable the wallet in the published website. Then run npm run setup -- pilot status.");
    } else {
      log(
        state.selfHost.pilot
          ? "[PASS] Website and API — The loopback proxy reached the configured ticket pilot."
          : "[PASS] Website and API — The loopback proxy reached the private free-event API."
      );
      if (ready?.status === "ready") log("[PASS] API dependencies — The API reached PostgreSQL and Redis.");
      else
        fix(
          "API dependencies",
          "Check PostgreSQL and Redis above, then verify the API can connect to both services."
        );
    }
  } else log("[SKIP] Website and API connection — Both services must be running.");
  if (!passed) return false;

  log(
    "[NEXT] Public HTTPS — Verify https://" +
      state.host +
      "/organizer in a browser. Forward to " +
      loopbackOrigin(state.selfHost.port) +
      " and preserve the Host header."
  );
  if (session === "f")
    log(
      "[NEXT] No active organizer session. Request a code at the organizer page, check your inbox and sign in."
    );
  return true;
}
