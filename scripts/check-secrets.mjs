#!/usr/bin/env node
/**
 * Zero-dependency secret, token, private-key, and CWE-798 fallback-secret scanner.
 * Used by:
 *   - .githooks/pre-commit (`node scripts/check-secrets.mjs --staged`)
 *   - .githooks/pre-push   (`node scripts/check-secrets.mjs --push`)
 *   - GitHub Actions CI    (`npm run security:scan`)
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const FORBIDDEN_FILE_PATTERNS = [
  /(^|\/)\.env(\.(?!example$)[A-Za-z0-9._-]+)?$/,
  /\.(pem|key|p12|pfx|jks|keystore)$/i,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)$/,
  /(^|\/)service[-_]?account.*\.json$/i,
  /(^|\/)credentials\.json$/i
];

const IGNORED_PATH_PREFIXES = ["node_modules/", ".git/", "dist/", ".next/", ".pglite/"];
const IGNORED_FILES = new Set(["package-lock.json", "scripts/check-secrets.mjs"]);

/**
 * High-confidence secret/token regexes applied to every non-ignored file.
 */
export const SECRET_RULES = [
  { name: "Stripe Secret/Restricted Key", regex: /\b[sr]k_(?:live|test)_[0-9A-Za-z]{16,}\b/ },
  { name: "Stripe Live Publishable Key", regex: /\bpk_live_[0-9A-Za-z]{16,}\b/ },
  { name: "Stripe Webhook Signing Secret", regex: /\bwhsec_[0-9A-Za-z]{20,}\b/ },
  { name: "GitHub Personal/OAuth Token", regex: /\b(?:ghp|gho|ghu|ghs)_[0-9A-Za-z]{20,}\b/ },
  { name: "GitHub Fine-Grained PAT", regex: /\bgithub_pat_[0-9A-Za-z_]{30,}\b/ },
  { name: "AWS Access Key ID", regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: "Google/Firebase API Key", regex: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: "Slack Token", regex: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/ },
  { name: "OpenAI/Anthropic API Key", regex: /\bsk-(?:proj|ant)-[0-9A-Za-z_-]{20,}\b/ },
  { name: "PEM Private Key Block", regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  {
    name: "Hardcoded Bearer Token Literal",
    regex: /Authorization["']?\s*[:=]\s*["']Bearer\s+[0-9A-Za-z._-]{24,}["']/i
  }
];

/**
 * CWE-798 guardrail for non-test production source code:
 * blocks silent hardcoded fallback secrets like `process.env.SECRET ?? "dev-secret"`.
 */
export const FALLBACK_SECRET_RULE = {
  name: "CWE-798 Hardcoded Secret Fallback",
  regex:
    /process\.env\.[A-Z0-9_]*(?:SECRET|PEPPER|TOKEN|PRIVATE_KEY|API_KEY|PASSWORD)[A-Z0-9_]*\s*(?:\?\?|\|\|)\s*["'][^"']+["']/
};

function isIgnoredPath(filePath) {
  const normalized = filePath.replace(/\\/g, "/");
  if (IGNORED_FILES.has(normalized)) return true;
  if (IGNORED_PATH_PREFIXES.some((prefix) => normalized.startsWith(prefix))) return true;
  return false;
}

function isTestFile(filePath) {
  const normalized = filePath.replace(/\\/g, "/");
  return (
    normalized.includes("/__tests__/") ||
    normalized.endsWith(".test.ts") ||
    normalized.endsWith(".test.mjs") ||
    normalized.endsWith(".spec.ts")
  );
}

export function scanContent(filePath, content) {
  const findings = [];
  const normalized = filePath.replace(/\\/g, "/");

  for (const pat of FORBIDDEN_FILE_PATTERNS) {
    if (pat.test(normalized)) {
      findings.push({
        file: normalized,
        line: 0,
        rule: "Forbidden Secret/Credential File",
        snippet: normalized
      });
    }
  }

  if (isIgnoredPath(normalized)) return findings;

  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line.includes("secret-scan:allow")) continue;

    for (const rule of SECRET_RULES) {
      if (rule.regex.test(line)) {
        findings.push({
          file: normalized,
          line: i + 1,
          rule: rule.name,
          snippet: line.trim().slice(0, 120)
        });
      }
    }

    if (!isTestFile(normalized) && FALLBACK_SECRET_RULE.regex.test(line)) {
      findings.push({
        file: normalized,
        line: i + 1,
        rule: FALLBACK_SECRET_RULE.name,
        snippet: line.trim().slice(0, 120)
      });
    }
  }

  return findings;
}

function git(args) {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 20 * 1024 * 1024 }).trim();
}

function scanTrackedFiles() {
  const output = git(["ls-files"]);
  const files = output ? output.split("\n").filter(Boolean) : [];
  const findings = [];

  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) continue;
    const raw = fs.readFileSync(file);
    // Skip binary files containing null bytes
    if (raw.includes(0)) continue;
    findings.push(...scanContent(file, raw.toString("utf8")));
  }
  return findings;
}

function scanStagedFiles() {
  const output = git(["diff", "--cached", "--name-only", "--diff-filter=ACM"]);
  const files = output ? output.split("\n").filter(Boolean) : [];
  const findings = [];

  for (const file of files) {
    for (const pat of FORBIDDEN_FILE_PATTERNS) {
      if (pat.test(file.replace(/\\/g, "/"))) {
        findings.push({
          file,
          line: 0,
          rule: "Forbidden Secret/Credential File",
          snippet: file
        });
      }
    }
    if (isIgnoredPath(file)) continue;
    try {
      const stagedContent = git(["show", `:${file}`]);
      findings.push(...scanContent(file, stagedContent));
    } catch {
      // Ignore deleted or unreadable entries
    }
  }
  return findings;
}

function scanCommitDiffRange(rangeExpr) {
  let diffText = "";
  try {
    diffText = git(["log", "-p", "--unified=0", rangeExpr, "--", ".", ":!package-lock.json"]);
  } catch {
    return [];
  }

  const findings = [];
  let currentFile = "<commit-diff>";

  for (const line of diffText.split(/\r?\n/)) {
    if (line.startsWith("+++ b/")) {
      currentFile = line.slice(6);
      for (const pat of FORBIDDEN_FILE_PATTERNS) {
        if (pat.test(currentFile)) {
          findings.push({
            file: `${currentFile} (in commit range ${rangeExpr})`,
            line: 0,
            rule: "Forbidden Secret/Credential File in Commit History",
            snippet: currentFile
          });
        }
      }
      continue;
    }

    if (!line.startsWith("+") || line.startsWith("+++")) continue;
    if (isIgnoredPath(currentFile)) continue;

    const addedLine = line.slice(1);
    if (addedLine.includes("secret-scan:allow")) continue;

    for (const rule of SECRET_RULES) {
      if (rule.regex.test(addedLine)) {
        findings.push({
          file: `${currentFile} (in commit range ${rangeExpr})`,
          line: 0,
          rule: rule.name,
          snippet: addedLine.trim().slice(0, 120)
        });
      }
    }

    if (!isTestFile(currentFile) && FALLBACK_SECRET_RULE.regex.test(addedLine)) {
      findings.push({
        file: `${currentFile} (in commit range ${rangeExpr})`,
        line: 0,
        rule: FALLBACK_SECRET_RULE.name,
        snippet: addedLine.trim().slice(0, 120)
      });
    }
  }

  return findings;
}

function runCli() {
  const args = process.argv.slice(2);
  const modeStaged = args.includes("--staged");
  const modePush = args.includes("--push");
  const rangeIdx = args.indexOf("--range");
  const explicitRange = rangeIdx >= 0 ? args[rangeIdx + 1] : undefined;

  let findings = [];

  if (modeStaged) {
    findings = scanStagedFiles();
  } else if (modePush) {
    findings.push(...scanTrackedFiles());
    // Also inspect all commits not yet on upstream so deleted-in-later-commit secrets cannot slip out
    let upstreamRange = "HEAD";
    try {
      const upstream = git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
      if (upstream) upstreamRange = `${upstream}..HEAD`;
    } catch {
      upstreamRange = "HEAD";
    }
    if (upstreamRange !== "HEAD") {
      findings.push(...scanCommitDiffRange(upstreamRange));
    }
  } else {
    findings.push(...scanTrackedFiles());
    if (explicitRange) {
      findings.push(...scanCommitDiffRange(explicitRange));
    }
  }

  if (findings.length > 0) {
    console.error("\n[security:scan] BLOCKED: Potential secret or hardcoded credential detected:\n");
    for (const f of findings) {
      const loc = f.line > 0 ? `${f.file}:${f.line}` : f.file;
      console.error(`  - [${f.rule}] ${loc}`);
      console.error(`    ${f.snippet}`);
    }
    console.error(
      "\nRemove the secret before committing/pushing. If this is a verified public test vector, append `// secret-scan:allow` on that line.\n"
    );
    process.exit(1);
  }

  const label = modeStaged ? "staged files" : modePush ? "tracked files + unpushed commits" : "repository";
  console.log(`[security:scan] PASS: zero secrets or CWE-798 hardcoded fallbacks found in ${label}.`);
}

// Only execute CLI when invoked directly (allows importing scanContent in automated tests)
const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
const thisPath = new URL(import.meta.url).pathname;
if (invokedPath === thisPath) {
  runCli();
}
