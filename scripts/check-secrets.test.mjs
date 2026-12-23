import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { scanContent } from "./check-secrets.mjs";

test("blocks forbidden secret files like .env and PEM keys", () => {
  assert.ok(scanContent(".env", "PORT=4000").length > 0);
  assert.ok(scanContent(".env.production", "PORT=4000").length > 0);
  assert.ok(scanContent("certs/server.pem", "data").length > 0);
  assert.equal(scanContent(".env.example", "STRIPE_SECRET_KEY=").length, 0);
});

test("detects real-shaped Stripe, GitHub, AWS, and PEM secret patterns", () => {
  // Construct synthetic test patterns via concatenation so this test file itself stays clean
  const fakeStripe = "sk_" + "live_" + "51AbCdEfGhIjKlMnOpQrStUv";
  const fakeGh = "gh" + "o_" + "1234567890abcdefghij123456";
  const fakeAws = "AK" + "IA" + "IOSFODNN7EXAMPLE";
  const fakePem = "-----BEGIN " + "PRIVATE KEY-----";

  assert.equal(scanContent("src/a.ts", `const k = "${fakeStripe}";`)[0]?.rule, "Stripe Secret/Restricted Key");
  assert.equal(scanContent("src/b.ts", `const t = "${fakeGh}";`)[0]?.rule, "GitHub Personal/OAuth Token");
  assert.equal(scanContent("src/c.ts", `const a = "${fakeAws}";`)[0]?.rule, "AWS Access Key ID");
  assert.equal(scanContent("src/d.ts", fakePem)[0]?.rule, "PEM Private Key Block");
});

test("blocks Resend keys without retaining their values or flagging setup examples", () => {
  const key = "re_" + "Ab9X".repeat(2) + "_" + "4azR-7c_".repeat(4);
  for (const [file, content] of [
    ["relay.mjs", `const mailer = new Resend("${key}");`],
    ["trial.md", "Authorization: Bearer " + key]
  ]) {
    assert.deepEqual(scanContent(file, "\n" + content), [{ file, line: 2, rule: "Resend API Key" }]);
  }
  assert.deepEqual(scanContent(".env.example", "RESEND_API_KEY="), []);
  assert.deepEqual(scanContent("relay.mjs", "new Resend(process.env.RESEND_API_KEY)"), []);
  assert.deepEqual(scanContent("trial.md", "re_12345678_example"), []);
});

test("keeps temporary Stripe sandbox keys, claim links and CLI profiles out of source control", () => {
  const key = "rkcs_" + "test_" + "x".repeat(32);
  const claim = "https://dashboard.stripe.com/" + "onboard_sandbox/" + "x".repeat(32);
  for (const [value, rule] of [
    [key, "Stripe Secret/Restricted Key"],
    [claim, "Stripe Sandbox Claim Link"]
  ]) {
    assert.deepEqual(scanContent("trial.md", value), [{ file: "trial.md", line: 1, rule }]);
  }
  for (const path of [".config/stripe/config.toml", "tmp/.stripe/state"]) {
    assert.equal(scanContent(path, "")[0]?.rule, "Forbidden Secret/Credential File");
  }
  assert.equal(scanContent("deploy.yml", "HOSTING_STRIPE_TEST_KEY: fixture")[0]?.rule,
    "Literal credential in configuration");
  assert.deepEqual(scanContent("deploy.yml", "HOSTING_STRIPE_TEST_KEY: ${HOSTING_STRIPE_TEST_KEY}"), []);
});

test("blocks CWE-798 hardcoded fallback secrets in production source even with an inline opt-out", () => {
  const prodFinding = scanContent(
    "apps/api/src/config.ts",
    'const s = process.env.STRIPE_WEBHOOK_SECRET ?? "dev-fallback";'
  );
  assert.equal(prodFinding[0]?.rule, "CWE-798 Hardcoded Secret Fallback");

  const override = scanContent(
    "apps/api/src/config.ts",
    'const s = process.env.STRIPE_WEBHOOK_SECRET ?? "dev-fallback"; // secret-scan:allow'
  );
  assert.equal(override[0]?.rule, "CWE-798 Hardcoded Secret Fallback");
});

test("flags personal config and literal credentials without retaining the matched text", () => {
  for (const [file, line] of [
    ["environment.tf", 'author = "Example"'],
    ["compose.yml", "POSTGRES_PASSWORD: " + "fixture"],
    [".env.example", "STRIPE_SECRET_KEY=" + "fixture"],
    ["deploy.json", JSON.stringify({ email: "contact" + "@example.invalid" })],
    ["Dockerfile", "COPY /Users/" + "example/file ."],
    ["readme.md", "redis://" + ":fixture@localhost"],
    ["compose.yml", "password: ${PASSWORD:-fixture}"]
  ]) {
    const [match] = scanContent(file, "\n" + line);
    assert.equal(match?.line, 2, file);
    assert.deepEqual(Object.keys(match).sort(), ["file", "line", "rule"]);
  }
  assert.deepEqual(scanContent("docker-compose.yml", "POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?required}"), []);
  assert.deepEqual(scanContent("deploy.tf", "token = var.token"), []);
});

test("rejects cloud state and local credential paths even if force-added", () => {
  for (const path of ["site.local.json", "companies.local.json", "web.registry-token", "secrets/web.registry-token.bak", "north/instance.private.json", "settings.private.json",
    "state/north/hosting/account.json", "hosting/account.json.tmp", "hosting-2028-04.json", "hosting-2028-04 (1).json",
    "archive.move", "archive.dump", "archive.dump.json", "prod.tfvars", "local.tfvars.json", "env.tfstate.backup", "out.tfplan",
    "deploy/.terraform/providers/file", ".aws/credentials", ".azure/config", "application_default_credentials.json"]) {
    assert.equal(scanContent(path, "")[0]?.rule, "Forbidden Secret/Credential File", path);
  }
});

test("only CODEOWNERS may reference an individual reviewer", () => {
  const file = ".github/CODEOWNERS";
  if (!fs.existsSync(file)) return;
  const handle = fs.readFileSync(file, "utf8").match(/(?:^|\s)@([\w-]+)(?=\s|$)/)?.[1];
  if (!handle) return;
  assert.deepEqual(scanContent(file, "* @" + handle), []);
  for (const path of ["README.md", "config.json", "app.tsx"]) {
    assert.equal(scanContent(path, "https://github.com/" + handle + "/project")[0]?.rule,
      "Personal owner handle outside CODEOWNERS");
  }
});

test("checks split service variables and accepts secret references", () => {
  for (const [file, field, assignment] of [
    ["render.yaml", "- key: STRIPE_WEBHOOK_SECRET", "  value: "],
    ["main.tf", 'name = "IDENTITY_PEPPER"', "value = "],
    ["task.json", '"name": "EXAMPLE_TOKEN",', '"value": ']
  ]) {
    const content = field + "\n" + assignment + JSON.stringify("fixture");
    assert.deepEqual(scanContent(file, content), [
      { file, line: 2, rule: "Literal credential in configuration" }
    ]);
  }
  assert.equal(scanContent("task.json", JSON.stringify({ name: "API_KEY", value: "fixture" })).length, 1);
  assert.deepEqual(scanContent("render.yaml", "- key: IDENTITY_PEPPER\n  generateValue: true"), []);
  assert.deepEqual(scanContent("main.tf", 'name = "EXAMPLE_TOKEN"\nvalue = var.token'), []);
  assert.deepEqual(scanContent("workflow.yml", "API_KEY: ${{ secrets.API_KEY }}"), []);
});

test("blocks non-example contacts and home paths in ordinary files, including CODEOWNERS", () => {
  const contact = "person" + "@" + "unreserved" + ".org";
  for (const file of ["README.md", "src/view.ts", ".github/CODEOWNERS", "git-metadata"]) {
    assert.equal(scanContent(file, contact)[0]?.rule, "Non-example email address");
    assert.equal(scanContent(file, "/home/" + "fixture/private")[0]?.rule, "Personal home directory");
  }
  assert.equal(scanContent(contact + ".txt", "")[0]?.file, "[redacted path]");
  assert.equal(scanContent(contact + ".pem", "")[0]?.file, "[redacted path]");
  assert.deepEqual(scanContent("tests/case.ts", "user@unit.example.org"), []);
  assert.deepEqual(scanContent("tests/case.ts", "user@unit.invalid"), []);
  assert.ok(scanContent(".env.example", "CONTACT=user@unit.invalid").length);
});
