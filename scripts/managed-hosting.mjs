// Private operator commands. No control-plane write access is exposed to the web service.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  checkScope,
  directoryFor,
  dockerFor,
  manageStack,
  openState,
  readPrivate,
  sql
} from "./company-stack.mjs";
import { checkRelayCA, guidedEntry, mailSettings } from "./setup.mjs";
import { settingsMatch } from "./setup-diagnostics.mjs";
import { SetupError } from "./setup-recovery.mjs";
import { hostingRates, monthlyEstimate } from "./hosting-costs.mjs";

export function managedMail(dir) {
  const saved = readPrivate(join(dir, "settings.private.json"));
  const mail = mailSettings(saved);
  if (Object.keys(saved).some((key) => !Object.hasOwn(mail, key)))
    throw new SetupError(
      "Use mail-only settings for guided free-event hosting. See docs/MANAGED_HOSTING.md."
    );
  return mail;
}

export async function onboard(file, entry, ready, env = process.env) {
  try {
    const dir = directoryFor(file, entry.id);
    const path = join(dir, "settings.private.json");
    checkRelayCA(dir);
    if (!existsSync(path)) {
      if (existsSync(join(dir, "instance.private.json")))
        throw new SetupError("Recover the original settings.private.json before retrying.");
      const mail = await guidedEntry(env, true);
      writeFileSync(path, JSON.stringify(mail) + "\n", { mode: 0o600, flag: "wx" });
    }
    // A retry always uses the saved inbox and relay. Do not silently grant a new administrator.
    managedMail(dir);
    await manageStack(file, entry, "provision", undefined, ready);
  } catch (error) {
    if (error instanceof SetupError) throw error;
    throw new Error(
      "Onboarding failed. Check the private company directory, original settings, port and Docker. Retry with the same ID, host and port."
    );
  }
}

export function nextStep(entry) {
  const command = "npm run company -- ";
  if (entry.status === "suspended")
    return (
      "Suspended. Review access and reconcile changes before using " + command + "resume " + entry.id + "."
    );
  if (entry.status === "pending" || entry.expiresAt <= Date.now())
    return (
      (entry.status === "pending" ? "Pending" : "Expired") +
      ". Check DNS with " +
      command +
      "challenge " +
      entry.id +
      ", configure HTTPS and run " +
      command +
      "verify " +
      entry.id +
      "."
    );
  return (
    "Active until " +
    new Date(entry.expiresAt).toISOString() +
    ". Confirm public sign-in at https://" +
    entry.host +
    "/organizer and use Get started."
  );
}

function memoryBytes(value) {
  const match = /^([0-9]+(?:\.[0-9]+)?)\s*(B|KiB|MiB|GiB|TiB)\s*\//.exec(value);
  if (!match) throw new Error();
  return Number(match[1]) * 1024 ** ["B", "KiB", "MiB", "GiB", "TiB"].indexOf(match[2]);
}

// Docker samples and rates remain local. This is a capacity estimate, never a bill.
export function stackUsage(samples, bytes) {
  if (!/^\d+$/.test(bytes) || samples.length !== 3) throw new Error();
  let cores = 0;
  let memory = 0;
  for (const sample of samples) {
    if (!/^\d+(?:\.\d+)?%$/.test(sample.CPUPerc)) throw new Error();
    cores += parseFloat(sample.CPUPerc) / 100;
    memory += memoryBytes(sample.MemUsage);
  }
  if (!Number.isSafeInteger(Number(bytes)) || !Number.isFinite(cores) || !Number.isFinite(memory)) throw new Error();
  return { cores, ramGiB: memory / 2 ** 30, diskGiB: Number(bytes) / 2 ** 30 };
}

export function usageReport(samples, bytes, rawRates) {
  const measured = stackUsage(samples, bytes);
  const { cores, ramGiB: ram, diskGiB: storage } = measured;
  const lines = [
    "One sample across API, PostgreSQL and Redis.",
    `CPU cores ${cores.toFixed(4)} · RAM GiB ${ram.toFixed(4)} · PostgreSQL GiB ${storage.toFixed(4)}`
  ];
  if (rawRates) {
    let rates;
    try {
      rates = hostingRates.parse(JSON.parse(rawRates));
    } catch {
      throw new SetupError(
        "Check HOSTING_RATES_JSON. Supply currency and nonnegative monthly core, ramGiB, diskGiB and shared rates."
      );
    }
    const estimate = monthlyEstimate(measured, rates);
    lines.push(
      `If held for a month at supplied rates, estimated ${rates.currency} ${estimate.toFixed(2)} including shared costs.`
    );
  } else lines.push("Set HOSTING_RATES_JSON for a monthly estimate using your own rates.");
  return lines.join("\n");
}

export async function inspectCompany(file, entry, command, ready, phase) {
  try {
    const dir = directoryFor(file, entry.id, false);
    const state = openState(dir, entry, false);
    const compose = dockerFor(state, dir);
    const services = compose(["ps", "--status", "running", "--services"]).split(/\s+/);
    if (!["api", "redis", "postgres"].every((service) => services.includes(service)))
      throw new SetupError(
        "Stack is stopped or incomplete. Check storage and run npm run company -- start " + entry.id + "."
      );
    if (command === "usage") {
      checkScope(compose, state.current, state.id);
      const data = compose(["stats", "--no-stream", "--format", "json"], {
        timeout: 20000
      });
      const samples = data.startsWith("[")
        ? JSON.parse(data)
        : data.split("\n").map((line) => JSON.parse(line));
      const bytes = sql(
        compose,
        "postgres",
        "SELECT sum(pg_database_size(datname)) FROM pg_database WHERE NOT datistemplate AND datname <> 'postgres';"
      );
      if (phase) return JSON.stringify({ id: entry.id, phase, at: new Date().toISOString(), ...stackUsage(samples, bytes) });
      return entry.id + " · " + usageReport(samples, bytes, process.env.HOSTING_RATES_JSON);
    }
    const binding = sql(
      compose,
      state.current,
      `SELECT company_id,
      EXISTS (SELECT 1 FROM identities WHERE role='ORGANIZER_ADMIN' AND NOT is_banned),
      EXISTS (SELECT 1 FROM site_state WHERE published IS NOT NULL),
      (SELECT count(*) FROM events),
      (SELECT count(*) FROM gate_assignments WHERE revoked_at IS NULL AND (accepted_at IS NOT NULL OR expires_at > now()))
      FROM installation_scope WHERE id=1;`
    );
    if (!/^[a-z0-9-]+\|[tf]\|[tf]\|\d+\|\d+$/.test(binding)) throw new Error();
    const [company, admin, published, events, gates] = binding.split("|");
    if (company !== entry.id || !(await ready(entry)))
      throw new SetupError(
        "Check the company database binding and private API readiness before routing traffic."
      );
    const { environment } = JSON.parse(compose(["config", "--format", "json"])).services.api;
    const env = Object.fromEntries(Object.entries(environment).map(([k, v]) => [k, v.replaceAll("$$", "$")]));
    if (!settingsMatch(compose, env))
      throw new SetupError(
        "Running settings differ. Check private settings and run npm run company -- start " + entry.id + "."
      );
    if (admin !== "t" || !env.OTP_DELIVERY_TOKEN || !env.OTP_DELIVERY_URL)
      throw new SetupError(
        "Check the administrator and mail relay in settings.private.json before inviting the organizer."
      );
    return [
      entry.id + " · " + entry.host,
      "Private API ready. Storage, organizer and relay settings checked.",
      `Website published ${published === "t" ? "yes" : "no"} · Events ${events} · Gate assignments ${gates}`,
      state.move
        ? "Migration in progress. Keep the route closed until move-finish or move-rollback."
        : nextStep(entry)
    ].join("\n");
  } catch (error) {
    if (error instanceof SetupError) throw error;
    throw new Error(
      "Cannot read company " + command + ". Check the registered stack, local Docker and private settings."
    );
  }
}
