// Every operation runs under the existing local installer or registry lock.
// Never open another server's state directory or connect to a remote database.
import { existsSync, mkdtempSync, rmSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { companyId } from "@ihatestubhub/core";
import {
  adoptCopy,
  backup,
  checkScope,
  clearSignIn,
  directoryFor,
  dockerFor,
  identityPepper,
  openState,
  readPrivate,
  restoreDump,
  saveInstance,
  startStack
} from "./company-stack.mjs";
import { defaults, inventory, requireStopped, validateInstallation } from "./hosting-migration.mjs";
import { managedMail } from "./managed-hosting.mjs";
import {
  PackageError,
  checkRequest,
  createRequest,
  digest,
  readTransfer,
  seal,
  unseal,
  writeTransfer
} from "./move-package.mjs";
import { checkRelayCA } from "./setup.mjs";
import { SetupError } from "./setup-recovery.mjs";

const failed =
  "Migration failed. Keep traffic paused. Check private transfer files, original storage, disk space and Docker.";
const mismatch =
  "Migration state or records changed. Keep both sites closed and reconcile writes before proceeding.";
const order = "Check the transfer ID and migration step. Keep both sites closed.";
const requestFile = (dir, id) => join(dir, id + ".request.private.json");
const releaseFile = (dir, id) => join(dir, id + ".release.private.json");
const bundle = (dir, id) => join(dir, id + ".move");

function requireMove(ok, message = order) {
  if (!ok) throw new SetupError(message);
}

function snapshot({ state, compose }, database, omitPasskeys = false) {
  requireMove(state.databases.includes(database), mismatch);
  checkScope(compose, database, state.id);
  return digest(
    JSON.stringify([
      state.project,
      database,
      identityPepper({ ...state, current: database }),
      inventory(compose, database, omitPasskeys)
    ])
  );
}

function verify(site) {
  const { state } = site;
  const { phase, previous, before, candidate, after } = state.move;
  requireMove(state.current === (phase === "active" ? candidate : previous), mismatch);
  requireMove(snapshot(site, previous, phase === "sent") === before, mismatch);
  if (phase === "staged" || phase === "active") requireMove(snapshot(site, candidate) === after, mismatch);
}

function prepare(site, binding) {
  const { state, dir } = site;
  requireMove(!state.move);
  const { request, release } = createRequest(state.project, !!state.selfHost, binding);
  const { id } = request;
  const json = JSON.stringify(request);
  state.move = {
    id,
    phase: "prepared",
    binding,
    release,
    requestHash: digest(json),
    previous: state.current,
    before: snapshot(site, state.current)
  };
  writeTransfer(requestFile(dir, id), json);
  saveInstance(dir, state);
  return "Prepared " + id + ". Send only its private request to the trusted source within 24 hours.";
}

async function pack(site, request) {
  const { dir, state, compose } = site;
  const { id } = request;
  requireMove(!state.move && request.project !== state.project && request.guided !== !!state.selfHost);
  const before = snapshot(site, state.current, true);
  const rows = digest(inventory(compose, state.current));
  const key = await backup(compose, state, dir);
  const file = join(dir, key + ".dump");
  const metadata = {
    source: state.id,
    project: state.project,
    guided: !!state.selfHost,
    rows,
    pepper: identityPepper(state)
  };
  const bytes = seal(request, metadata, file, readPrivate(file + ".json").digest);
  requireMove(digest(inventory(compose, state.current)) === rows, mismatch);
  // Fence ordinary starts before making the encrypted copy available.
  state.move = {
    id,
    phase: "sent",
    binding: request.site,
    previous: state.current,
    before,
    releaseHash: request.releaseHash
  };
  saveInstance(dir, state);
  writeTransfer(bundle(dir, id), bytes);
  unlinkSync(requestFile(dir, id));
  return (
    "Packed " +
    id +
    ". Private source backup " +
    key +
    ". Send only the .move file. Keep this server stopped."
  );
}

function stage(site, request, inbox) {
  const { dir, state, compose } = site;
  const { id } = request;
  requireMove(
    state.move?.phase === "prepared" &&
      state.move.id === id &&
      state.move.requestHash === digest(JSON.stringify(request)) &&
      request.project === state.project &&
      request.guided === !!state.selfHost
  );
  verify(site);
  const { metadata: from, dump } = unseal(request, bundle(dir, id));
  requireMove(
    companyId(from.source) &&
      /^fairfirst-[a-f0-9]{24}$/.test(from.project) &&
      from.project !== state.project &&
      from.guided === !request.guided &&
      /^[a-f0-9]{64}$/.test(from.pepper)
  );
  const tmp = mkdtempSync(join(dir, "restore-"));
  try {
    const file = join(tmp, "copy.dump");
    writeTransfer(file, dump);
    const candidate = restoreDump(compose, from.source, file);
    requireMove(digest(inventory(compose, candidate)) === from.rows, mismatch);
    adoptCopy(site, from.source, from.pepper, candidate);
    validateInstallation({ compose, state: { ...state, current: candidate } }, inbox);
    state.move = { ...state.move, phase: "staged", candidate, after: snapshot(site, candidate) };
    saveInstance(dir, state);
    unlinkSync(requestFile(dir, id));
    return (
      "Staged " +
      candidate +
      ". Both applications remain stopped. Activate or roll back with the same transfer ID."
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// Start only the checked selection. Persist it only after readiness and a second
// inventory comparison. A failed attempt leaves the previous selection on disk.
async function startVerified(site, reopen) {
  const { state, dir, ready } = site;
  const next = reopen
    ? { ...state, move: undefined }
    : { ...state, current: state.move.candidate, move: { ...state.move, phase: "active" } };
  const compose = dockerFor(next, dir);
  clearSignIn(compose, next.current);
  try {
    await startStack(next, dir, ready, {
      compose,
      verifyCutover: () => verify(reopen ? site : { ...site, state: next, compose })
    });
  } catch (error) {
    compose(["stop", ...(state.selfHost ? ["web", "api"] : ["api"])]);
    throw error;
  }
  return (
    (reopen ? "Verified and reopened source " : "Verified and activated destination ") +
    next.current +
    ". Keep routing paused until the operator checks are complete."
  );
}

function releaseCopy(dir, receipt) {
  const path = releaseFile(dir, receipt.id);
  const json = JSON.stringify(receipt);
  if (existsSync(path)) requireMove(readTransfer(path).toString() === json);
  else writeTransfer(path, json);
  return "Rollback verified. Destination stopped. Return the private release file to the original source.";
}

function rollback(site) {
  const { state, dir } = site;
  const { candidate, previous, id, release } = state.move;
  verify(site);
  // Remove the abandoned copy from the switch list. Preserve the database
  // itself for operator-controlled retention and incident investigation.
  if (candidate) {
    state.databases = state.databases.filter((db) => db !== candidate);
    if (state.identityPeppers) delete state.identityPeppers[candidate];
    if (state.builds) delete state.builds[candidate];
  }
  state.current = previous;
  state.lastRelease = { id, release };
  delete state.move;
  saveInstance(dir, state);
  // A crash here can be retried from lastRelease. No proof leaves this server
  // until the staged selection is durably disabled.
  if (existsSync(requestFile(dir, id))) unlinkSync(requestFile(dir, id));
  return releaseCopy(dir, state.lastRelease);
}

export async function move(site, command, id) {
  const { state, dir } = site;
  try {
    requireMove(state.initialized && (command === "move-prepare" || /^[a-f0-9]{24}$/.test(id)));
    const inbox = (state.selfHost?.mail ?? managedMail(dir)).ORGANIZER_EMAIL;
    const binding = digest(JSON.stringify([state.host, inbox, defaults(dir)]));
    checkRelayCA(dir);
    if (command !== "move-finish") requireStopped(site);
    validateInstallation(site, inbox);
    if (command === "move-prepare") return prepare(site, binding);
    if (command === "move-pack" || command === "move-stage") {
      requireMove(
        command === "move-pack" ? !state.move : state.move?.phase === "prepared" && state.move.id === id
      );
      const request = JSON.parse(readTransfer(requestFile(dir, id)));
      checkRequest(request, id, binding);
      return command === "move-pack" ? await pack(site, request) : stage(site, request, inbox);
    }
    if (command === "move-rollback" && !state.move && state.lastRelease?.id === id)
      return releaseCopy(dir, state.lastRelease);
    requireMove(state.move?.id === id && state.move.binding === binding);
    const { phase, releaseHash } = state.move;
    if (command === "move-rollback") {
      requireMove(["prepared", "staged", "active"].includes(phase));
      return rollback(site);
    }
    if (command === "move-reopen") {
      requireMove(phase === "sent");
      const path = releaseFile(dir, id);
      requireMove(existsSync(path), "A verified destination rollback release is required before reopening.");
      const receipt = JSON.parse(readTransfer(path));
      requireMove(receipt.id === id && digest(receipt.release) === releaseHash, "Invalid rollback release.");
      verify(site);
      return await startVerified(site, true);
    }
    if (command === "move-activate") {
      requireMove(phase === "staged" || phase === "active");
      verify(site);
      if (site.barrier && !existsSync(site.barrier)) writeTransfer(site.barrier, "closed");
      return await startVerified(site, false);
    }
    requireMove(command === "move-finish" && phase === "active");
    requireMove(
      state.current === state.move.candidate && (await site.ready(state)),
      "Check destination readiness before finishing."
    );
    delete state.move;
    state.lastFinished = id;
    saveInstance(dir, state);
    return "Destination committed. Automatic rollback is closed. Keep the source stopped and verify public routing.";
  } catch (error) {
    if (error instanceof SetupError) throw error;
    if (error instanceof PackageError) throw new SetupError(error.message);
    throw new SetupError(failed);
  }
}

export async function moveCompany(file, entry, command, id, ready, barrier) {
  requireMove(["pending", "suspended"].includes(entry.status), "Suspend the managed route first.");
  try {
    const dir = directoryFor(file, entry.id, false);
    const state = openState(dir, entry, false);
    // Allow retry after interruption between saving the selection and
    // releasing the routing barrier. Only this company's lock holder writes it.
    const finished = command === "move-finish" && !state.move && state.lastFinished === id;
    const message = finished
      ? "Destination committed."
      : await move({ dir, state, compose: dockerFor(state, dir), ready, barrier }, command, id);
    if (["move-rollback", "move-finish"].includes(command) && existsSync(barrier)) unlinkSync(barrier);
    return message;
  } catch (error) {
    if (error instanceof SetupError) throw error;
    throw new SetupError(failed);
  }
}
