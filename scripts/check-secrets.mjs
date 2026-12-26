#!/usr/bin/env node
/**
 * Zero-dependency secret, token, private-key, and CWE-798 fallback-secret scanner.
 * Used by:
 *   - .githooks/pre-commit (`node scripts/check-secrets.mjs --staged`)
 *   - .githooks/pre-push   (files, alongside check-git-privacy.mjs --push)
 *   - GitHub Actions CI    (`npm run security:scan`)
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FORBIDDEN_FILE_PATTERNS = [
  /(^|\/)(?:hosting\/account\.json(?:\..*)?|hosting-\d{4}-\d{2}.*\.json)$/i,
  /(^|\/)(?:site|companies)\.local\.json(?:\..*)?$/i,
  /(?:\.registry-token(?:\..*)?|\.private\.json(?:\..*)?|\.dump(?:\.json)?|\.move)$/i,
  /(^|\/)\.env(\.(?!example$)[A-Za-z0-9._-]+)?$/,
  /\.(pem|key|p12|pfx|jks|keystore)$/i,
  /(^|\/)(?:terraform\.rc|credentials\.tfrc\.json|\.netrc|\.npmrc)$/i,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)$/,
  /(^|\/)service[-_]?account.*\.json$/i,
  /(^|\/)(?:application_default_)?credentials\.json$/i,
  /(^|\/)(?:\.aws|\.azure|\.config\/(?:gcloud|stripe)|\.stripe|\.terraform)\//,
  /\.(?:tfstate(?:\..*)?|tfvars(?:\.json)?|tfplan|terraformrc|tfbackend)$/i
];

const IGNORED_PATH_PREFIXES = ["node_modules/", ".git/", "dist/", ".next/", ".pglite/"];

/**
 * High-confidence secret/token regexes applied to every non-ignored file.
 */
export const SECRET_RULES = [
  { name: "Password embedded in URL", regex: /\b(?:postgres(?:ql)?|rediss?|https?):\/\/[^\s/:@]*:[^\s$@/]+@/i },
  { name: "Stripe Secret/Restricted Key", regex: /\b(?:[sr]k|rkcs)_(?:live|test)_[0-9A-Za-z]{16,}\b/ },
  { name: "Stripe Sandbox Claim Link", regex: /\bdashboard\.stripe\.com\/onboard_sandbox\/[^\s"'<>]+/i },
  { name: "Stripe Live Publishable Key", regex: /\bpk_live_[0-9A-Za-z]{16,}\b/ },
  { name: "Stripe Webhook Signing Secret", regex: /\bwhsec_[0-9A-Za-z]{20,}\b/ },
  { name: "Resend API Key", regex: /\bre_[0-9A-Za-z]{8,12}_[0-9A-Za-z_-]{20,}/ },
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
 * blocks a hardcoded default on a secret environment variable.
 */
export const FALLBACK_SECRET_RULE = {
  name: "CWE-798 Hardcoded Secret Fallback",
  regex:
    /process\.env\.[A-Z0-9_]*(?:SECRET|PEPPER|TOKEN|PRIVATE_KEY|API_KEY|PASSWORD)[A-Z0-9_]*\s*(?:\?\?|\|\|)\s*["'][^"']+["']/
};

function isIgnoredPath(filePath) {
  const normalized = filePath.replace(/\\/g, "/");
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

const configPath = /(?:^|\/)(?:Dockerfile(?:\..+)?|\.env\.example|[^/]+\.(?:ya?ml|toml|json|tf|hcl|tfvars\.example|ini|conf|config\.[cm]?[jt]s))$/i;
// Cover both direct assignments and name/value pairs in service definitions.
const credentialField = /(?:^|[_-])(?:secret(?:_key)?|password|token|pepper|api_key|stripe_test_key|private_key|access_key|partner_key|access_key_id|account_key|authkey|_authToken)$/i;
const literalValue = /^["']?(?!\$\{|(?:var|local|module|data|env|secret)\.)[^\s"'#,$}\]]/i;

function hasLiteralCredential(line, pendingField) {
  for (const [, key, value] of line.matchAll(/(?:^|[\s,"']|(?<!\$)\{)([\w-]+)["']?\s*[:=]\s*([^,}]*)/g)) {
    if ((credentialField.test(key) || (pendingField && key === "value")) && literalValue.test(value)) {
      return true;
    }
    if (key === "name" || key === "key") {
      pendingField = credentialField.test(value.replace(/["'\s]/g, ""));
    }
  }
  return false;
}

const homeDirectory = /(?:\/(?:Users|home)\/|[A-Z]:\\+Users\\+)[\w.-]+/i;
const configRules = [
  { name: "Email address in configuration", regex: /[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/i },
  { name: "Personal home directory", regex: homeDirectory },
  { name: "Personal metadata", regex: /["']?(?:author|maintainer|user_name|full_name)["']?\s*[:=]\s*["']?[\w]/i },
  { name: "Credential fallback in configuration", regex: /\$\{[\w-]*(?:SECRET|KEY|PASSWORD|TOKEN|PEPPER):?[-=][^}]+}/i }
];

// Read individual GitHub owners from the one file that needs their handles.
// Team references are organization-wide and don't identify individual reviewers.
const ownerFile = ".github/CODEOWNERS";
const handles = fs.existsSync(ownerFile)
  ? fs.readFileSync(ownerFile, "utf8").split(/\r?\n/)
      .flatMap(line => line.split("#")[0].trim().split(/\s+/).slice(1))
      .filter(owner => /^@[\w-]+$/.test(owner))
      .map(owner => new RegExp(`\\b${owner.slice(1)}\\b`, "i"))
  : [];

// A fixture may be delivered to a real person if it uses a routable domain.
// Config files retain the stricter ban on all email addresses.
function hasPrivateAddress(line) {
  for (const match of line.matchAll(/[\w.+%-]+@([\w.-]+\.[a-z]{2,})\b/gi)) {
    if (!/(?:^|\.)(?:example|test|invalid|localhost|example\.(?:org|com|net))$/i.test(match[1])) {
      return true;
    }
  }
  return false;
}

function scanLines(file, lines, metadata = false) {
  const findings = [];
  const rules = [...SECRET_RULES];
  if (!isTestFile(file)) rules.push(FALLBACK_SECRET_RULE);
  const isConfig = configPath.test(file);
  if (isConfig) rules.push(...configRules);
  let pendingField = false;
  for (const [index, line] of lines.entries()) {
    if (file !== ownerFile && handles.some(pattern => pattern.test(line))) {
      findings.push({ file, line: index + 1, rule: "Personal owner handle outside CODEOWNERS" });
    }
    if (isConfig) {
      const comment = /^\s*(?:#|\/\/|$)/.test(line);
      if (hasLiteralCredential(line, pendingField)) {
        findings.push({ file, line: index + 1, rule: "Literal credential in configuration" });
      }
      const field = line.match(/^\s*(?:-\s*)?["']?(?:name|key)["']?\s*[:=]\s*["']?([\w-]+)/i);
      if (!comment) pendingField = !!field && credentialField.test(field[1]);
    } else {
      if (homeDirectory.test(line)) findings.push({ file, line: index + 1, rule: "Personal home directory" });
      if (!metadata && hasPrivateAddress(line)) {
        findings.push({ file, line: index + 1, rule: "Non-example email address" });
      }
    }
    for (const rule of rules) {
      if (rule.regex.test(line)) findings.push({ file, line: index + 1, rule: rule.name });
    }
  }
  return findings;
}

export function scanMetadata(text) {
  return scanLines("git-metadata", text.split(/\r?\n/), true);
}

export function scanContent(filePath, content) {
  const file = filePath.replace(/\\/g, "/");
  if (hasPrivateAddress(file) || homeDirectory.test(file) || handles.some(pattern => pattern.test(file)) || SECRET_RULES.some(rule => rule.regex.test(file))) {
    return [{ file: "[redacted path]", line: 0, rule: "Sensitive file name" }];
  }
  if (FORBIDDEN_FILE_PATTERNS.some(pattern => pattern.test(file))) {
    return [{ file: "[redacted path]", line: 0, rule: "Forbidden Secret/Credential File" }];
  }
  if (isIgnoredPath(file)) return [];
  return scanLines(file, content.split(/\r?\n/));
}

function git(args) {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
}

function scanTrackedFiles() {
  const output = git(["ls-files", "--cached", "--others", "--exclude-standard", "-z"]);
  const files = output ? output.split("\0").filter(Boolean) : [];
  const findings = [];

  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) {
      findings.push(...scanContent(file, ""));
      continue;
    }
    const raw = fs.readFileSync(file);
    // Skip binary files containing null bytes
    if (raw.includes(0)) {
      findings.push(...scanContent(file, ""));
      continue;
    }
    findings.push(...scanContent(file, raw.toString("utf8")));
  }
  return findings;
}

function scanStagedFiles() {
  const output = git(["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"]);
  const files = output ? output.split("\0").filter(Boolean) : [];
  const findings = [];

  for (const file of files) {
    findings.push(...scanContent(file, git(["show", `:${file}`])));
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
  } else {
    findings = scanTrackedFiles();
    // Compatibility for older release instructions. The hook itself supplies
    // Git's actual update list to check-git-privacy.mjs --push.
    if (modePush || rangeIdx >= 0) {
      const historyArgs = modePush || explicitRange === "--all" ? ["--all"] : ["--range", explicitRange ?? ""];
      const scanner = fileURLToPath(new URL("./check-git-privacy.mjs", import.meta.url));
      const result = spawnSync(process.execPath, [scanner, ...historyArgs], { stdio: "inherit" });
      if (result.status !== 0) process.exit(1);
    }
  }

  if (findings.length > 0) {
    console.error("\n[security:scan] BLOCKED: Potential credential or personal information detected:\n");
    for (const f of findings) {
      const loc = f.line > 0 ? `${f.file}:${f.line}` : f.file;
      console.error(`  - [${f.rule}] ${loc}`);
    }
    console.error(
      "\nRemove the flagged value or replace it with a reference before committing or pushing.\n"
    );
    process.exit(1);
  }

  const label = modeStaged ? "staged files" : modePush ? "repository and Git history" : "repository";
  console.log(`[security:scan] PASS: no matches for credential or privacy rules in ${label}.`);
}

// Only execute CLI when invoked directly (allows importing scanContent in automated tests)
const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
const thisPath = fileURLToPath(import.meta.url);
if (invokedPath === thisPath) {
  runCli();
}
