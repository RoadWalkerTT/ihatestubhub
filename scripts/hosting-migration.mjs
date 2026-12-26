// Same-host, same-domain transfer between two operator-controlled installations.
// The company CLI already holds the registry lock. Take the installer lock second.
import { closeSync, existsSync, openSync, readFileSync, realpathSync, unlinkSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { parseSiteConfig } from "@ihatestubhub/core";
import { checkScope, copyInstallation, directoryFor, dockerFor, openState, sql } from "./company-stack.mjs";
import { managedMail } from "./managed-hosting.mjs";
import { checkRelayCA, existing, privateDirectory } from "./setup.mjs";
import { SetupError } from "./setup-recovery.mjs";

export function defaults(dir) {
  const file = join(dir, "site.local.json");
  return JSON.stringify(parseSiteConfig(existsSync(file) ? readFileSync(file, "utf8") : undefined));
}

export function requireStopped({ state, compose }, id) {
  const services = state.selfHost ? ["api", "web"] : ["api"];
  const states = compose(["ps", "--all", "--format", "{{.State}}", ...services]).split(/\s+/);
  if (states.length !== services.length || states.some((s) => s !== "exited"))
    throw new SetupError(
      id
        ? "Stop both installations first with npm run setup -- stop and npm run company -- stop " + id + "."
        : "Stop the local installation and pause all traffic before continuing."
    );
}

// This path supports the free-event installer. Provider callbacks and identity
// verification records are bound to their original company and need a separate migration.
const portable = `SELECT
  NOT EXISTS (SELECT 1 FROM ticket_tiers WHERE face_value_cents <> 0)
  AND NOT EXISTS (SELECT 1 FROM orders WHERE total_charged_cents <> 0)
  AND NOT EXISTS (SELECT 1 FROM events WHERE external_issuer_webhook_url IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM direct_sales WHERE amount_cents <> 0)
  AND NOT EXISTS (SELECT 1 FROM hosted_checkouts)
  AND NOT EXISTS (SELECT 1 FROM exchange_payments)
  AND NOT EXISTS (SELECT 1 FROM exchange_charge_attempts)
  AND NOT EXISTS (SELECT 1 FROM exchange_listings WHERE status = 'SETTLING')
  AND NOT EXISTS (SELECT 1 FROM payment_rechecks)
  AND NOT EXISTS (SELECT 1 FROM pending_stripe_disputes)
  AND NOT EXISTS (SELECT 1 FROM pending_settlements)
  AND NOT EXISTS (SELECT 1 FROM identity_checks);`;

// Compare full rows on the two PostgreSQL 17 instances before clearing credentials.
// Only bounded aggregate values cross the database boundary.
const tables = [
  "identities",
  "events",
  "ticket_tiers",
  "lottery_entries",
  "orders",
  "direct_sales",
  "tickets",
  "exchange_listings",
  "waitlist_entries",
  "ticket_transfers",
  "gate_checkins",
  "ticket_audit_events",
  "gate_assignments",
  "gate_reports",
  "site_state",
  "site_images",
  "identity_checks",
  "hosted_checkouts",
  "exchange_payments",
  "exchange_charge_attempts",
  "payment_rechecks",
  "pending_stripe_disputes",
  "pending_settlements"
];
function fingerprint(omitPasskeys) {
  return tables
    .map((table) => {
      const row =
        table === "identities" && omitPasskeys
          ? "(to_jsonb(r)-'passkey_registered'-'passkey_public_key_hex')"
          : "to_jsonb(r)";
      return `SELECT count(*), coalesce(sum(hashtextextended(${row}::text,0)),0) FROM ${table} r;`;
    })
    .join("\n");
}

export function inventory(compose, database, omitPasskeys = false) {
  const result = sql(compose, database, fingerprint(omitPasskeys));
  if (result.split("\n").length !== tables.length) throw new Error();
  return result;
}

export function validateInstallation({ state, compose }, inbox) {
  compose(["start", "--wait", "postgres"]);
  checkScope(compose, state.current, state.id);
  const query = (statement) => sql(compose, state.current, statement);
  if (query("SELECT email FROM identities WHERE role='ORGANIZER_ADMIN' AND NOT is_banned;") !== inbox)
    throw new SetupError("Check the original organizer account on both installations.");
  if (
    query(
      "SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='gate_reports' AND column_name='retired_at';"
    ) !== "1"
  )
    throw new SetupError("Upgrade both installations to the scanner retirement release before migrating.");
  if (
    query(`SELECT NOT EXISTS (SELECT 1 FROM gate_assignments WHERE accepted_at IS NOT NULL AND revoked_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM gate_reports WHERE retired_at IS NULL OR pending <> 0 OR conflicts <> '[]'::jsonb);`) !==
    "t"
  )
    throw new SetupError(
      "Reconcile and retire every scanner and close accepted assignments. See docs/VENUE_SCANNING.md."
    );
  if (query(portable) !== "t")
    throw new SetupError(
      "The guided migration only accepts free-event sites without provider or external issuer records."
    );
}

export async function stageMove(file, entry, command) {
  if (!["stage-managed", "stage-self-host"].includes(command))
    throw new SetupError("Choose a migration direction.");
  if (!["pending", "suspended"].includes(entry.status))
    throw new SetupError("Suspend the managed route and stop both installations before staging a copy.");
  if (!process.env.SELF_HOST_DIR)
    throw new SetupError("Set SELF_HOST_DIR explicitly to the guided installation.");
  let fd;
  let lock;
  try {
    const dir = privateDirectory(process.env.SELF_HOST_DIR, false);
    const routes = realpathSync(dirname(file));
    if (dir === routes || dir.startsWith(routes + sep))
      throw new SetupError("Keep the guided installation outside the web registry directory.");
    lock = join(dir, "setup.lock");
    try {
      fd = openSync(lock, "wx", 0o600);
    } catch {
      throw new SetupError("Setup is locked or unavailable. Check the guided installation before retrying.");
    }
    const local = { dir, state: existing(dir) };
    const managedDir = directoryFor(file, entry.id, false);
    const hosted = { dir: managedDir, state: openState(managedDir, entry, false) };
    const inbox = managedMail(managedDir).ORGANIZER_EMAIL;
    if (
      local.state.move ||
      hosted.state.move ||
      !local.state.initialized ||
      !hosted.state.initialized ||
      local.state.host !== entry.host ||
      local.state.selfHost.mail.ORGANIZER_EMAIL !== inbox ||
      defaults(dir) !== defaults(managedDir) ||
      local.state.project === hosted.state.project
    )
      throw new SetupError(
        "Use two initialized, separate installations with the same hostname, organizer inbox and site defaults."
      );
    const [source, target] = command === "stage-managed" ? [local, hosted] : [hosted, local];
    for (const site of [source, target]) {
      checkRelayCA(site.dir);
      site.compose = dockerFor(site.state, site.dir);
      requireStopped(site, entry.id);
    }
    for (const site of [source, target]) validateInstallation(site, inbox);
    const expected = inventory(source.compose, source.state.current);
    const { key, database } = await copyInstallation(source, target, (database) => {
      if (inventory(target.compose, database) !== expected)
        throw new SetupError("The restored records differ. Both original databases remain selected.");
    });
    const switchCommand = target.state.selfHost ? "setup -- switch " : "company -- switch " + entry.id + " ";
    return [
      "Source backup " + key + ". Copied and checked the website, roles, orders, tickets and admissions.",
      "Staged " +
        database +
        ". Both applications remain stopped. Previous destination " +
        target.state.current +
        ".",
      "Keep traffic paused. Review the copy, then run npm run " + switchCommand + database + ".",
      "Review access and arrange HTTPS routing before reopening. Keep the source stopped."
    ].join("\n");
  } catch (error) {
    if (error instanceof SetupError) throw error;
    throw new Error(
      "Staging failed. Check the private directories, original storage, Docker and available disk space. The selected databases are unchanged."
    );
  } finally {
    if (fd !== undefined) {
      closeSync(fd);
      unlinkSync(lock);
    }
  }
}
