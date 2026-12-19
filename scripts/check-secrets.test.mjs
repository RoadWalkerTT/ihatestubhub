import assert from "node:assert/strict";
import test from "node:test";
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

test("blocks CWE-798 hardcoded fallback secrets in production source but allows explicit test vectors", () => {
  const prodFinding = scanContent(
    "apps/api/src/config.ts",
    'const s = process.env.STRIPE_WEBHOOK_SECRET ?? "dev-fallback";'
  );
  assert.equal(prodFinding[0]?.rule, "CWE-798 Hardcoded Secret Fallback");

  const allowedLine = scanContent(
    "apps/api/src/config.ts",
    'const s = process.env.STRIPE_WEBHOOK_SECRET ?? "dev-fallback"; // secret-scan:allow'
  );
  assert.equal(allowedLine.length, 0);
});
