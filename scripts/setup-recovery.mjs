import { backup, checkScope, clearSignIn, dockerFor, restore, sql, startStack } from "./company-stack.mjs";
import { configuration, diagnose, proxyReady } from "./setup-diagnostics.mjs";

// Only fixed operator instructions may reach the terminal. Database output,
// Docker errors and the contents of backup manifests stay private.
export class SetupError extends Error {}

export function maintenanceArgs(command, args) {
  if (command === "restore") return args.length === 2 && /^[a-f0-9]{24}$/.test(args[1]);
  if (command === "switch") return args.length === 2 && /^(tickets|recovery_[a-f0-9]{24})$/.test(args[1]);
  return args.length === 1 && ["backup", "upgrade", "databases"].includes(command);
}

function requireStopped(compose) {
  const states = compose(["ps", "--all", "--format", "{{.State}}", "web", "api"], { timeout: 10000 });
  if (states.split(/\s+/).some((value) => value && !["exited", "created"].includes(value)))
    throw new SetupError(
      "Pause public traffic and sync all scanners. Run npm run setup -- stop before upgrading or switching."
    );
}

// Compare stable fields, independent of row order or added schema columns.
// PostgreSQL computes a bounded summary, so no customer data needs to leave it.
// This checks for accidental migration changes on the same PostgreSQL server.
const records = `SELECT
  (SELECT count(published) FROM site_state),
  (SELECT count(*) FROM tickets),
  (SELECT count(*) FROM gate_checkins),
  (SELECT coalesce(sum(hashtextextended(published::text,0)),0) FROM site_state),
  (SELECT coalesce(sum(hashtextextended(jsonb_build_array(id,event_id,tier_id,order_id,
    owner_identity_id,seat_label,status,credential_version)::text,0)),0) FROM tickets),
  (SELECT coalesce(sum(hashtextextended(jsonb_build_array(id,ticket_id,event_id,gate_id,
    owner_hash,receipt_signature_hex,checked_in_at)::text,0)),0) FROM gate_checkins);`;

function inventory(compose, database, log) {
  const result = sql(compose, database, records);
  if (!/^\d+\|\d+\|\d+\|-?\d+\|-?\d+\|-?\d+$/.test(result))
    throw new SetupError(
      "Cannot check the published site, tickets and admissions. Verify the database schema."
    );
  const [published, tickets, admissions] = result.split("|");
  log(
    `[PASS] ${database} — Published settings ${published}, issued tickets ${tickets}, admissions ${admissions}.`
  );
  return result;
}

async function takeBackup(compose, state, dir, log) {
  const key = await backup(compose, state, dir);
  log(
    "[PASS] Backup " +
      key +
      " from " +
      state.current +
      ". Keep both private dump files and the instance file."
  );
  return key;
}

export async function maintenance(command, argument, state, dir, compose, log) {
  if (!state.initialized) throw new SetupError("Finish the initial installation with npm run setup first.");
  if (command === "databases") {
    for (const db of state.databases) log(db + (db === state.current ? " (selected)" : ""));
    return;
  }
  if (command === "switch" && (argument === state.current || !state.databases.includes(argument)))
    throw new SetupError("Choose a different database listed by npm run setup -- databases.");

  let phase = "Check the original PostgreSQL container, database binding and Docker access.";
  try {
    if (command === "upgrade" || command === "switch") requireStopped(compose);
    // Start only an existing storage container. Never create a replacement volume here.
    compose(["start", "--wait", "postgres"]);
    checkScope(compose, state.current, state.id);
    let expected;
    const next = structuredClone(state);
    if (command === "backup" || command === "upgrade") {
      phase = "Backup failed. Check disk space, private directory permissions and PostgreSQL.";
      argument = await takeBackup(compose, state, dir, log);
      if (command === "backup") {
        log("Rehearse separately with npm run setup -- restore " + argument + ".");
        return;
      }
      log("Restoring the upgrade snapshot into a separate database.");
      expected = inventory(compose, state.current, log);
    }
    if (command === "restore" || command === "upgrade") {
      phase =
        "Restore failed. Check the backup ID, matching private dump and manifest, permissions, storage and checksum.";
      next.current = await restore(compose, next, dir, argument, {
        upgrade: command === "upgrade",
        verify(database) {
          const restored = inventory(compose, database, log);
          if (command === "upgrade" && expected !== restored)
            throw new SetupError(
              "Restored records differ from the stopped source. Keep the original database selected."
            );
        }
      });
      if (command === "restore") {
        log("[PASS] Restored " + next.current + " separately. " + state.current + " remains selected.");
        log("Review the snapshot before switching. See docs/SELF_HOSTING.md for the maintenance steps.");
        return;
      }
    } else {
      next.current = argument;
      checkScope(compose, next.current, state.id);
      expected = inventory(compose, next.current, log);
    }

    phase = "Check the saved settings, local images and Compose files.";
    const candidate = dockerFor(next, dir);
    const plan = configuration(next, candidate, log);
    if (!plan) throw new SetupError("Correct the configuration above before retrying.");
    if (command === "upgrade") {
      log("Building the API and website from this checkout. Retaining the previous images.");
      phase = "Build failed. Check the checkout, Docker build and free disk space.";
      candidate(["build", "api", "web"]);
    } else {
      // A historical database may contain credentials revoked since the snapshot.
      phase = "Could not clear prior access. Check the selected recovery database.";
      clearSignIn(compose, next.current);
    }
    phase = "Startup or verification failed. Check the local images, database migration and service health.";
    try {
      await startStack(next, dir, proxyReady, {
        compose: candidate,
        async verifyCutover() {
          if (inventory(candidate, next.current, log) !== expected)
            throw new SetupError(
              "Published settings, tickets or admissions changed during startup. Review the migration."
            );
          if (!(await diagnose(next, candidate, plan, log)))
            throw new SetupError("Resolve the readiness failures before retrying.");
        }
      });
    } catch (error) {
      try {
        candidate(["stop", "web", "api"]);
      } catch {
        throw new SetupError(
          "Could not stop the candidate. Keep public traffic blocked. Run npm run setup -- stop and verify Docker before resuming."
        );
      }
      throw error;
    }
    log("[PASS] Selected " + next.current + ". Published settings, tickets and admission history checked.");
    log(
      "Previous database retained. To roll back during maintenance, stop first, then run npm run setup -- switch " +
        state.current +
        "."
    );
    log("Sign in again and review access and gate records before reopening. Run npm run setup -- status.");
  } catch (error) {
    if (error instanceof SetupError) throw error;
    throw new SetupError(phase + " The previous selection is unchanged.");
  }
}
