import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const scanner = fileURLToPath(new URL("./check-git-privacy.mjs", import.meta.url));
const project = "ihatestubhub Project";
const mailbox = "project@ihatestubhub.invalid";
const owner = "synthetic-reviewer";
const privateName = "Synthetic Individual";
const privateEmail = "private-contact" + "@example.org";
const credential = "sk_" + "test_" + "fixtureX".repeat(4);
const zero = "0".repeat(40);

function repository(t) {
  const cwd = mkdtempSync(join(tmpdir(), "git-privacy-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  // These tests also run from a Git hook. Never inherit its repository, index or identity.
  const env = {
    PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: join(cwd, "absent-config"), LC_ALL: "C"
  };
  const git = (args, overrides = {}) => execFileSync("git", args, {
    cwd, env: { ...env, ...overrides }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"]
  }).trim();
  const write = (path, value) => writeFileSync(join(cwd, path), value);
  const commit = (message, overrides) => {
    git(["add", "-A"]);
    git(["commit", "-qm", message, "--allow-empty"], overrides);
    return git(["rev-parse", "HEAD"]);
  };
  const check = (args, allowed, { input = "", overrides = {} } = {}) => {
    const result = spawnSync(process.execPath, [scanner, ...args], {
      cwd, input, env: { ...env, ...overrides }, encoding: "utf8"
    });
    assert.ifError(result.error);
    const output = result.stdout + result.stderr;
    for (const value of [owner, privateName, privateEmail, credential]) {
      assert.ok(!output.includes(value), "scan output exposed a sensitive field");
    }
    assert.equal(result.status, allowed ? 0 : 1, args[0]);
    if (!allowed) assert.match(output, /BLOCKED/);
  };
  git(["init", "-q", "--template=", "--initial-branch=main", "--object-format=sha1"]);
  git(["config", "user.name", project]);
  git(["config", "user.email", mailbox]);
  mkdirSync(join(cwd, ".github"));
  write(".github/CODEOWNERS", "* @" + owner + "\n");
  const root = commit("Public baseline");
  return { cwd, git, check, write, commit, root };
}

function update(oid, ref = "refs/heads/main", old = zero) {
  return [ref, oid, ref, old].join(" ") + "\n";
}

test("preflight checks the effective author and committer, including environment overrides", t => {
  const { check } = repository(t);
  check(["--identity"], true);
  for (const overrides of [
    { GIT_AUTHOR_NAME: privateName }, { GIT_AUTHOR_EMAIL: privateEmail },
    { GIT_COMMITTER_NAME: privateName }, { GIT_COMMITTER_EMAIL: privateEmail }
  ]) check(["--identity"], false, { overrides });
});

test("commit messages cannot disclose a personal address, reviewer or credential", t => {
  const { write, check } = repository(t);
  write("message", "Publish a new event\n");
  check(["--message", "message"], true);
  check(["--message", "message"], false, { overrides: { GIT_COMMITTER_EMAIL: privateEmail } });
  for (const text of [privateEmail, owner, credential]) {
    write("message", "Update defaults\n\nDetails: " + text + "\n");
    check(["--message", "message"], false);
  }
  check(["--message", "absent"], false);
});

test("a project commit with an allowed platform committer passes range and push scans", t => {
  const { check, commit, root } = repository(t);
  const tip = commit("Integrate changes", {
    GIT_COMMITTER_NAME: "GitHub", GIT_COMMITTER_EMAIL: "noreply" + "@github.com"
  });
  check(["--range", root + ".." + tip], true);
  check(["--push"], true, { input: update(tip, "refs/heads/main", root) });
});

test("a mailmap cannot hide author or committer data on a new branch", t => {
  const { cwd, write, git, check, commit, root } = repository(t);
  for (const [field, format] of [["GIT_AUTHOR_EMAIL", "%aE"], ["GIT_COMMITTER_EMAIL", "%cE"]]) {
    git(["reset", "--hard", root]);
    const oid = commit("Mapped identity", { [field]: privateEmail });
    // Keep the mapping itself out of the tree to isolate the identity check.
    write(".mailmap", project + " <" + mailbox + "> <" + privateEmail + ">\n");
    assert.equal(git(["show", "-s", "--format=" + format, oid]), mailbox);
    check(["--push"], false, { input: update(oid, "refs/heads/new") });
    check(["--all"], false);
    rmSync(join(cwd, ".mailmap"));
  }
});

test("checks old messages even after a clean commit and catches unmerged branches", t => {
  const { git, check, commit, root } = repository(t);
  git(["switch", "-qc", "topic"]);
  commit("Release notes\n\n" + privateEmail);
  const tip = commit("Follow-up");
  git(["switch", "-q", "main"]);
  check(["--push"], true, { input: update(root) });
  check(["--push"], false, { input: update(root) + update(tip, "refs/heads/topic") });
  check(["--all"], false);
});

test("replacement objects and shallow boundaries cannot conceal original metadata", t => {
  const { git, check, write, commit, root } = repository(t);
  const exposed = commit("Archived message " + privateEmail);
  const tip = commit("Follow-up");
  git(["replace", exposed, root]);
  check(["--push"], false, { input: update(tip) });
  git(["replace", "-d", exposed]);
  write(".git/shallow", tip + "\n");
  check(["--push"], false, { input: update(tip) });
  check(["--all"], false);
});

test("a merged branch cannot hide a secret removed before merge", t => {
  const { git, write, check, commit, root } = repository(t);
  git(["switch", "-qc", "topic"]);
  write("notes.md", credential);
  commit("Add notes");
  write("notes.md", "Public");
  commit("Edit notes");
  git(["switch", "-q", "main"]);
  git(["merge", "--no-ff", "-qm", "Integrate notes", "topic"]);
  git(["branch", "-D", "topic"]);
  const tip = git(["rev-parse", "HEAD"]);
  check(["--push"], false, { input: update(tip, "refs/heads/main", root) });
  check(["--range", root + ".." + tip], false);
});

test("the owner exception is limited to the CODEOWNERS path, even for identical blobs", t => {
  const { cwd, write, check, commit, root } = repository(t);
  check(["--all"], true);
  rmSync(join(cwd, ".github/CODEOWNERS"));
  write("README.md", "* @" + owner + "\n");
  const tip = commit("Move instructions");
  check(["--push"], false, { input: update(tip, "refs/heads/main", root) });
  check(["--all"], false);
});

test("CODEOWNERS does not exempt credentials and private paths or refs stay blocked", t => {
  const { git, write, check, commit, root } = repository(t);
  check(["--push"], false, { input: update(root, "refs/heads/" + owner) });
  write(owner + ".md", "Public notes");
  commit("Add file");
  check(["--all"], false);
  git(["reset", "--hard", root]);
  write(".github/CODEOWNERS", "* @" + owner + "\n# " + credential);
  commit("Update owners");
  check(["--all"], false);
});

test("tag-only pushes check the tagger and messages of every nested annotation", t => {
  const { git, check } = repository(t);
  const tag = (name, message, overrides, target = "HEAD") => {
    git(["tag", "-a", name, "-m", message, target], overrides);
    return update(git(["rev-parse", "refs/tags/" + name]), "refs/tags/" + name);
  };
  check(["--push"], true, { input: tag("release", "Release notes") });
  check(["--push"], false, { input: tag("contact", privateEmail) });
  check(["--push"], false, { input: tag("signer", "Notes", { GIT_COMMITTER_EMAIL: privateEmail }) });
  check(["--push"], false, { input: tag("outer", "Notes", {}, "signer") });
  check(["--all"], false);
});

test("deletion is allowed but invalid or incomplete ref input fails closed", t => {
  const { check, root } = repository(t);
  check(["--push"], true, { input: "(delete) " + zero + " refs/heads/old " + root + "\n" });
  check(["--push"], true, { input: "" });
  for (const input of ["\n", "malformed\n", update("f".repeat(40)), update(root) + "truncated"]) {
    check(["--push"], false, { input });
  }
  check(["--range", "--help"], false);
});
