#!/usr/bin/env node
// Inspect raw Git objects. A clean checkout or a mailmap cannot prove clean history.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { scanContent, scanMetadata } from "./check-secrets.mjs";

const identities = new Set([
  "ihatestubhub Project <project@ihatestubhub.invalid>",
  "Project Contributor <contributor@ihatestubhub.invalid>",
  "GitHub <noreply" + "@github.com>",
  "dependabot[bot] <49699333+dependabot[bot]@users.noreply.github.com>",
  "github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com>"
]);
const contacts = new Set([...identities].map(value => value.split("<")[1].slice(0, -1)));
contacts.add("support" + "@github.com"); // Dependabot's Signed-off-by trailer.
const ownerPath = ".github/CODEOWNERS";
const oidPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const zero = /^0+$/;

// Only these controlled diagnostics may reach hook output. Git errors can contain
// submitted values, ref names, file names or local paths.
class Blocked extends Error {}
function requireSafe(ok, reason = "Invalid or incomplete Git data") {
  if (!ok) throw new Blocked(reason);
}

function git(args, input) {
  return execFileSync("git", ["--no-replace-objects", ...args], {
    input, maxBuffer: 256 * 1024 * 1024, stdio: ["pipe", "pipe", "pipe"]
  });
}

function identity(value, role) {
  const id = value.match(/^([^\n]+ <[^<>]+>) -?\d+ [+-]\d{4}$/);
  requireSafe(id && identities.has(id[1]), "Unapproved Git " + role + " identity");
}

function addOwners(patterns, text) {
  for (const line of text.split("\n")) {
    for (const item of line.split("#")[0].trim().split(/\s+/).slice(1)) {
      if (/^@[\w-]+$/.test(item)) patterns.set(item, new RegExp("\\b" + item.slice(1) + "\\b", "i"));
    }
  }
}

function checkOwners(text, owners) {
  for (const pattern of owners.values()) {
    requireSafe(!pattern.test(text), "Personal owner handle outside CODEOWNERS");
  }
}

function checkContacts(text) {
  // Dependabot includes [@scope/package] and package@1.2.3 in release notes.
  for (const contact of text.match(/[\w.+%-]+(?:\[bot\])?@[\w-]+(?:\.[\w-]+)*/gi) ?? []) {
    if (/@\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(contact)) continue;
    requireSafe(contacts.has(contact), "Unapproved email in Git metadata");
  }
  requireSafe(!/(?:\/(?:Users|home)\/|[a-z]:\\+Users\\+)[^/\\\s]+/i.test(text), "Private path in Git metadata");
}

function metadata(text, owners) {
  checkOwners(text, owners);
  checkContacts(text);
  const findings = scanMetadata(text);
  requireSafe(!findings.length, "Sensitive Git metadata");
}

// Use all input lines from Git, including tag-only and multi-ref pushes. Avoid
// upstream heuristics, which miss force updates and commits on other branches.
function tips(args, stdin) {
  const ids = new Set();
  const names = new Set();
  if (args.length === 1 && args[0] === "--push") {
    const records = stdin ?? readFileSync(0, "utf8");
    if (records === "") return { ids, names }; // Git has no outgoing updates.
    for (const record of records.trimEnd().split("\n")) {
      const fields = record.split(" ");
      const [src, id, dst, old] = fields;
      requireSafe(fields.length === 4 && src && dst?.startsWith("refs/") &&
        oidPattern.test(id) && oidPattern.test(old) && id.length === old.length,
        "Invalid pre-push input");
      if (zero.test(id)) {
        requireSafe(src === "(delete)" && !zero.test(old), "Invalid ref deletion");
        continue;
      }
      ids.add(id);
      names.add(src);
      names.add(dst);
    }
  } else if (args.length === 1 && args[0] === "--all") {
    const refs = git(["for-each-ref", "--format=%(objectname) %(refname)"]).toString().trim();
    for (const ref of refs.split("\n").filter(Boolean)) {
      const [id, name] = ref.split(" ");
      ids.add(id);
      names.add(name);
    }
    // Include a detached checkout. Bare mirrors can have an unborn HEAD.
    if (git(["rev-parse", "--is-bare-repository"]).toString().trim() === "false") {
      ids.add(git(["rev-parse", "--verify", "HEAD"]).toString().trim());
    }
    requireSafe(ids.size, "No Git refs to check");
  } else if (args.length === 2 && args[0] === "--range") {
    // Inspect the full ancestry of the proposed revision, even for a range.
    const revisions = args[1].split("..");
    requireSafe(revisions.length <= 2 && revisions.every(ref => ref && !/^[-.]/.test(ref)));
    const rev = revisions.at(-1);
    names.add(rev);
    ids.add(git(["rev-parse", "--verify", "--end-of-options", rev]).toString().trim());
  } else {
    throw new Blocked("Expected --identity, --message FILE, --push, --all or --range REV");
  }
  for (const id of ids) requireSafe(oidPattern.test(id));
  return { ids, names };
}

// rev-list chooses the reachable object set. Read length-delimited raw objects
// in one batch so hostile contents cannot be mistaken for paths or headers.
function objectsFor(ids) {
  requireSafe(git(["rev-parse", "--is-shallow-repository"]).toString().trim() === "false",
    "Full Git history required");
  const objectIds = git(["rev-list", "--objects", "--no-object-names", "--stdin"], [...ids].join("\n") + "\n");
  const raw = git(["cat-file", "--batch"], objectIds);
  const objects = new Map();
  let offset = 0;
  while (offset < raw.length) {
    const end = raw.indexOf(10, offset);
    requireSafe(end > offset);
    const [id, kind, size] = raw.toString("ascii", offset, end).split(" ");
    offset = end + 1;
    const data = raw.subarray(offset, offset + Number(size));
    offset += Number(size);
    requireSafe(oidPattern.test(id) && raw[offset++] === 10);
    objects.set(id, { kind, data });
  }
  for (const id of ids) requireSafe(["commit", "tag"].includes(objects.get(id)?.kind), "Unsupported Git target");
  return objects;
}

// rev-list can report just one name per blob. Walk every tree path, so a file
// copied from CODEOWNERS to another path loses its exception even if unchanged.
function snapshots(objects) {
  const files = new Map();
  const visited = new Set();
  function visit(id, path) {
    const object = objects.get(id);
    requireSafe(object);
    if (object.kind === "blob") {
      if (!files.has(id)) files.set(id, new Set());
      files.get(id).add(path);
      return;
    }
    requireSafe(object.kind === "tree");
    if (visited.has(id + path)) return;
    visited.add(id + path);
    const { data } = object;
    for (let pos = 0; pos < data.length;) {
      const space = data.indexOf(32, pos);
      const nul = data.indexOf(0, space + 1);
      requireSafe(space > pos && nul > space + 1);
      const name = data.toString("utf8", space + 1, nul);
      pos = nul + 1 + id.length / 2;
      visit(data.toString("hex", nul + 1, pos), path ? path + "/" + name : name);
    }
  }
  for (const { kind, data } of objects.values()) {
    if (kind === "commit") {
      const tree = data.toString("ascii", 0, data.indexOf(10)).slice(5);
      requireSafe(objects.get(tree)?.kind === "tree");
      visit(tree, "");
    }
  }
  return files;
}

function checkHeader(kind, data, owners, objects) {
  const raw = data.toString("utf8");
  const end = raw.indexOf("\n\n");
  requireSafe(end > 0);
  const headers = raw.slice(0, end).split("\n");
  const roles = kind === "tag" ? ["tagger"] : ["author", "committer"];
  for (const role of roles) {
    const fields = headers.filter(line => line.startsWith(role + " "));
    requireSafe(fields.length === 1, "Missing or duplicate Git identity");
    identity(fields[0].slice(role.length + 1), role);
  }
  if (kind === "tag") {
    const target = headers[0].slice(7);
    requireSafe(["commit", "tag"].includes(objects.get(target)?.kind), "Unsupported tag target");
  }
  for (const header of headers) {
    if (header.startsWith("parent ")) requireSafe(objects.get(header.slice(7))?.kind === "commit");
  }
  metadata(raw, owners);
}

export function checkGitPrivacy(args, stdin) {
  const owners = new Map();
  if (existsSync(ownerPath)) addOwners(owners, readFileSync(ownerPath, "utf8"));
  if ((args.length === 1 && args[0] === "--identity") || (args.length === 2 && args[0] === "--message")) {
    for (const role of ["author", "committer"]) {
      identity(git(["var", "GIT_" + role.toUpperCase() + "_IDENT"]).toString().trimEnd(), role);
    }
    if (args[0] === "--message") metadata(readFileSync(args[1], "utf8"), owners);
    return;
  }

  const { ids, names } = tips(args, stdin);
  if (!ids.size) return; // All updates are deletions.
  const objects = objectsFor(ids);
  const files = snapshots(objects);
  for (const [id, paths] of files) {
    if (paths.has(ownerPath)) addOwners(owners, objects.get(id).data.toString("utf8"));
  }
  for (const name of names) metadata(name, owners);
  for (const { kind, data } of objects.values()) {
    if (kind === "commit" || kind === "tag") checkHeader(kind, data, owners, objects);
  }
  for (const [id, paths] of files) {
    const content = objects.get(id).data.toString("utf8");
    for (const path of paths) {
      metadata(path, owners);
      if (path === ownerPath) checkContacts(content);
      else checkOwners(content, owners);
      // Tracked artifacts must still be checked under normally ignored roots.
      const findings = scanContent(path === ownerPath ? path : "./" + path, content);
      requireSafe(!findings.length, "Sensitive file in Git history " + id.slice(0, 10) + " (" + findings[0]?.rule + ")");
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    checkGitPrivacy(process.argv.slice(2));
    console.log("[security:git] PASS");
  } catch (error) {
    console.error("[security:git] BLOCKED: " + (error instanceof Blocked ? error.message : "Unable to verify Git data"));
    process.exitCode = 1;
  }
}
