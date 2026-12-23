// Run after npm run build. The API and mail receiver both use loopback HTTPS.
// Use a child process so its trust store and environment cannot affect other tests.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { administer, certificateExpiry, companyReady, runCertificateHook } from "./company-admin.mjs";
import { verifyInbox } from "./provider-checks.mjs";
import { createResendRelay } from "./resend-relay.mjs";
import { staffMailTrial } from "./role-mail-trial.mjs";
import { createStaffMailSite } from "./staff-mail-site.mjs";
import { pilotId } from "./company-stack.mjs";
import { publicSiteAgent } from "./setup-public.mjs";
import { siteProbe } from "./setup-verify.mjs";
import { teamRoles } from "@ihatestubhub/core";
import { getRequestListener } from "@hono/node-server";
import { deliveryFromEnvironment } from "../apps/api/dist/adapters/code-delivery.js";
import { verificationFromEnvironment } from "../apps/api/dist/adapters/hosted-identity.js";
import { DefaultIdentityAdapter } from "../apps/api/dist/adapters/identity.js";
import { MockPaymentAdapter } from "../apps/api/dist/adapters/payment.js";
import { createApp } from "../apps/api/dist/app.js";
import { createDatabase } from "../apps/api/dist/db/client.js";
import { authChallenges } from "../apps/api/dist/db/schema.js";
import { provisionOperator } from "../apps/api/dist/services/staff.service.js";

if (process.argv[2] === "--worker") {
  await exerciseSignIn(process.argv[3]);
} else {
  const dir = mkdtempSync(join(tmpdir(), "ticketing-signin-"));
  const trust = join(dir, "ca.pem");
  try {
    for (const prefix of ["", "renewed-"]) {
      execFileSync(
        "openssl",
        [
          "req",
          "-x509",
          "-newkey",
          "rsa:2048",
          "-nodes",
          "-days",
          prefix ? "60" : "1",
          "-subj",
          "/CN=" + prefix + "localhost",
          "-addext",
          "subjectAltName=IP:127.0.0.1,DNS:hall.example.invalid",
          "-keyout",
          join(dir, prefix + "key.pem"),
          "-out",
          join(dir, prefix + "cert.pem")
        ],
        { stdio: "pipe" }
      );
    }
    writeFileSync(
      trust,
      Buffer.concat([readFileSync(join(dir, "cert.pem")), readFileSync(join(dir, "renewed-cert.pem"))])
    );
    execFileSync(process.execPath, [fileURLToPath(import.meta.url), "--worker", dir], {
      stdio: "inherit",
      timeout: 45000,
      env: { NODE_ENV: "production", NODE_EXTRA_CA_CERTS: trust }
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function exerciseSignIn(dir) {
  const tls = { key: readFileSync(join(dir, "key.pem")), cert: readFileSync(join(dir, "cert.pem")) };
  const servers = [];
  async function listen(handler) {
    const server = createServer(tls, handler);
    servers.push(server);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return "https://127.0.0.1:" + server.address().port;
  }
  const handle = await createDatabase();
  try {
    const probe = await listen((request, response) => {
      if (request.url === "/companies/hall/ready") {
        response.writeHead(200).end(JSON.stringify({ status: "ready" }));
      } else {
        response.writeHead(302, { location: "/companies/hall/ready" }).end();
      }
    });
    const port = Number(new URL(probe).port);
    assert.ok((await certificateExpiry("hall.example.invalid", port, "127.0.0.1")) > Date.now());
    await assert.rejects(certificateExpiry("other.example.invalid", port, "127.0.0.1"), {
      code: "ERR_TLS_CERT_ALTNAME_INVALID"
    });
    assert.equal(await companyReady({ api: probe, id: "hall" }), true);
    await assert.rejects(companyReady({ api: probe, id: "wrong" }));
    // The worker trusts the fixture through NODE_EXTRA_CA_CERTS. Public mode
    // must reject that same chain even when the local trust store accepts it.
    const publicAgent = await publicSiteAgent("hall.example.org", {
      resolve4: async () => ["1.1.1.1"],
      resolve6: async () => []
    });
    try {
      await assert.rejects(siteProbe(new URL("/organizer", probe), publicAgent), {
        code: "DEPTH_ZERO_SELF_SIGNED_CERT"
      });
    } finally {
      publicAgent.destroy();
    }
    const registry = join(dir, "companies.local.json");
    const domain = "hall.example.invalid";
    await administer(registry, ["init"]);
    const record = await administer(registry, ["register", "hall", domain, probe]);
    const hook = join(dir, "issue.sh");
    writeFileSync(
      hook,
      '#!/bin/sh\n[ "$#" = 1 ] && [ "$1" = "hall.example.invalid" ] && [ -z "$COMPANY_CERTIFICATE_HOOK" ]\n',
      { mode: 0o700 }
    );
    process.env.COMPANY_CERTIFICATE_HOOK = hook;
    let installed = false;
    const checks = {
      txt: async (name) => (name === "_fairfirst." + domain ? [[record.split(" ")[2]]] : []),
      ready: companyReady,
      expiry: (host) => certificateExpiry(host, port, "127.0.0.1"),
      issue: async (host) => {
        await runCertificateHook(host);
        servers[0].setSecureContext({
          cert: readFileSync(join(dir, "renewed-cert.pem")),
          key: readFileSync(join(dir, "renewed-key.pem"))
        });
        installed = true;
      }
    };
    await administer(registry, ["verify", "hall"], checks);
    const previous = await checks.expiry(domain);
    assert.match(await administer(registry, ["renew"], checks), /Updated hall/);
    assert.ok(installed);
    const actual = await checks.expiry(domain);
    assert.ok(actual > previous);
    assert.equal(JSON.parse(readFileSync(registry, "utf8")).companies[0].expiresAt, actual);
    assert.match(await administer(registry, ["renew"], checks), /No certificates due/);
    console.log("Local certificate rotation, hostname and scoped API redirect checks passed.");

    const email = randomUUID() + "@example.invalid";
    const secret = randomUUID();
    let status = 202;
    let calls = 0;
    let message;
    const relay = await listen(async (request, response) => {
      calls++;
      if (
        request.url !== "/deliver" ||
        request.method !== "POST" ||
        request.headers.authorization !== "Bearer " + secret ||
        request.headers["content-type"] !== "application/json"
      ) {
        response.writeHead(403).end();
        return;
      }
      let body = "";
      for await (const part of request) body += part;
      message = JSON.parse(body);
      if (status === 307) response.setHeader("location", "/redirect-target");
      response.writeHead(status).end("private relay detail");
    });
    process.env.OTP_DELIVERY_URL = relay + "/deliver";
    process.env.OTP_DELIVERY_TOKEN = secret;
    const loginApp = () => createApp({
      db: handle.db,
      paymentAdapter: new MockPaymentAdapter(),
      identityAdapter: new DefaultIdentityAdapter(randomUUID()),
      webhookSecret: randomUUID(),
      demoSandboxMode: false,
      deliverCode: deliveryFromEnvironment()
    });
    const { app } = loginApp();
    const origin = await listen(getRequestListener(app.fetch));
    const post = (base, path, data, source = base) =>
      fetch(base + "/api/auth/" + path, {
        method: "POST",
        headers: { origin: source, "content-type": "application/json" },
        body: JSON.stringify(data),
        redirect: "error"
      });
    assert.equal((await post(origin, "otp/request", { email }, "https://other.example.invalid")).status, 403);
    assert.equal(calls, 0);
    const challengeCount = async () =>
      (await handle.db.select({ id: authChallenges.id }).from(authChallenges)).length;
    async function failDelivery(base, path, address) {
      const count = await challengeCount();
      for (const failure of [503, 307]) {
        status = failure;
        message = undefined;
        const before = calls;
        const response = await post(base, path, { email: address });
        assert.equal(response.status, 400);
        assert.equal(response.headers.get("cache-control"), "no-store");
        assert.ok(!response.headers.has("set-cookie"));
        assert.equal(calls, before + 1);
        assert.ok(message?.email === address);
        const body = await response.json();
        assert.ok(
          Object.keys(body).length === 1 &&
            body.error === "Sign-in code delivery is unavailable. Contact the organizer."
        );
        assert.equal(await challengeCount(), count);
      }
      // Require a fresh delivery to the same address on the recovered relay.
      message = undefined;
      status = 202;
    }
    const roles = ["ORGANIZER_ADMIN", "GATE_STAFF", ...teamRoles];
    const addresses = new Map(
      roles.map((role) => [role, role === "ORGANIZER_ADMIN" ? email : randomUUID() + "@example.invalid"])
    );
    for (const role of roles) {
      const address = addresses.get(role);
      if (!teamRoles.includes(role)) await provisionOperator(handle.db, address, role);
      await failDelivery(origin, "otp/request", address);
      const before = calls;
      const response = await post(origin, "otp/request", { email: address });
      assert.equal(response.status, 201);
      assert.equal(response.headers.get("cache-control"), "no-store");
      const challenge = await response.json();
      assert.deepEqual(Object.keys(challenge).sort(), ["challengeId", "expiresAt"]);
      assert.equal(calls, before + 1);
      assert.ok(message?.email === address && /^\d{6}$/.test(message.code));
      assert.ok(message.expiresAt === challenge.expiresAt && Date.parse(message.expiresAt) > Date.now());
      const credentials = { challengeId: challenge.challengeId, code: message.code };
      const verified = await post(origin, "otp/verify", credentials);
      assert.equal(verified.status, 200);
      const cookie = verified.headers.get("set-cookie");
      assert.ok(cookie?.includes("HttpOnly") && cookie.includes("Secure") && cookie.includes("SameSite=Lax"));
      const headers = { cookie: cookie.split(";")[0] };
      const session = async () => (await fetch(origin + "/api/auth/session", { headers })).json();
      const { identity } = await session();
      assert.equal(identity.role, role);
      assert.ok(identity.email === address);
      if (role === "ORGANIZER_ADMIN") {
        for (const delegated of teamRoles) {
          const grant = await fetch(origin + "/api/organizer/members", {
            method: "POST",
            headers: { ...headers, origin, "content-type": "application/json" },
            body: JSON.stringify({ email: addresses.get(delegated), role: delegated })
          });
          assert.equal(grant.status, 201);
          await grant.body.cancel();
        }
      }
      assert.equal((await post(origin, "otp/verify", credentials)).status, 400);
      const logout = await fetch(origin + "/api/auth/logout", {
        method: "POST",
        headers: { ...headers, origin }
      });
      assert.equal(logout.status, 200);
      assert.ok((await session()).identity === null);
    }

    // Give the customer checks a separate per-client rate limit. Failures and
    // their retries always hit the same app and use the same address.
    const { app: fanApp, services } = loginApp();
    const fanOrigin = await listen(getRequestListener(fanApp.fetch));
    for (const expected of ["EMAIL_ONLY", "SMS_CARRIER_VERIFIED", "GOV_ID_KYC"]) {
      const address = randomUUID() + "@example.invalid";
      if (expected !== "EMAIL_ONLY") {
        await services.ticketing.registerIdentity({
          email: address,
          displayName: "Fan",
          phoneNumber: expected === "GOV_ID_KYC" ? "+12025550102" : "+12025550101",
          govIdToken: expected === "GOV_ID_KYC" ? randomUUID() : undefined
        });
      }
      await failDelivery(fanOrigin, "fan/request", address);
      const before = calls;
      await verifyInbox({
        base: fanOrigin,
        address,
        expected,
        readCode: () => {
          assert.ok(calls === before + 1 && message.email === address);
          return message.code;
        }
      });
    }
    console.log("Mail relay failure, redirect rejection and recovery passed for all six staff roles and three customer verification levels.");
    await verifyHostedIdentity(handle.db, listen);
    await verifyStaffDelivery(listen);
    console.log(
      "Local HTTPS sign-in passed for organizer, delegated roles, gate staff and customers. Replay, logout, relay failure and redirect checks passed."
    );
  } finally {
    for (const server of servers) {
      server.close();
      server.closeAllConnections();
    }
    await handle.close();
  }
}

async function verifyStaffDelivery(listen) {
  const roles = ["ORGANIZER_ADMIN", ...teamRoles, "GATE_STAFF"];
  const addresses = Object.fromEntries(roles.map(role => [role, randomUUID() + "@example.invalid"]));
  const token = randomUUID();
  const recipients = Object.values(addresses);
  const inboxes = new Map(), accepted = [];
  const relay = createResendRelay({
    token, from: "trial@example.invalid", recipients, apiKey: "re_" + randomUUID(),
    onAccepted: ({ recipientIndex }) => accepted.push(recipientIndex),
    async fetchImpl(_, options) {
      const { to, text } = JSON.parse(options.body);
      assert.equal(to.length, 1);
      assert.ok(recipients.includes(to[0]) && !inboxes.has(to[0]));
      inboxes.set(to[0], text.match(/code is (\d{6})\./)?.[1]);
      return Response.json({ id: randomUUID() });
    }
  });
  const relayUrl = await listen(relay.handler) + "/send";
  let handler;
  const origin = await listen((req, res) => handler(req, res));
  const site = await createStaffMailSite({ origin, roles, addresses, relayUrl, relayToken: token });
  try {
    handler = getRequestListener(site.fetch);
    await assert.rejects(site.verify());
    const result = await staffMailTrial({
      origin, roles, addresses, eventId: site.eventId, proof: site.proof,
      stage() {}, setMode: relay.setMode,
      readCode: role => inboxes.get(addresses[role]),
      request(path, options) {
        assert.ok(path.startsWith("/api-proxy/api/"));
        return fetch(origin + "/companies/" + pilotId + path.slice("/api-proxy".length), options);
      }
    });
    assert.equal(result.accepted, true);
    assert.deepEqual(accepted, roles.map((_, index) => index));
    assert.deepEqual(await site.verify(), { roles: 6, consumed: 6, revoked: 6, acceptedGates: 1 });
    console.log("Staff HTTPS rehearsal passed with six simulated inboxes, one gate invitation and six revoked sessions.");
  } finally {
    await site.close();
  }
}

// Use a separate private app so the additional sign-in does not share the
// per-client rate limit with the staff and delivery-failure checks above.
async function verifyHostedIdentity(db, listen) {
  const secret = randomUUID();
  let pending;
  const relay = await listen(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/start" || req.headers.authorization !== "Bearer " + secret) {
      res.writeHead(403).end();
      return;
    }
    let body = "";
    for await (const part of req) body += part;
    pending = JSON.parse(body);
    res.writeHead(201, { "content-type": "application/json" }).end(
      JSON.stringify({
        checkId: pending.checkId,
        url: relay + "/hosted"
      })
    );
  });
  const pepper = randomUUID();
  const { app, services } = createApp({
    db,
    paymentAdapter: new MockPaymentAdapter(),
    identityAdapter: new DefaultIdentityAdapter(pepper),
    verification: verificationFromEnvironment({
      IDENTITY_PEPPER: pepper,
      IDENTITY_SMS_URL: relay + "/start",
      IDENTITY_SMS_TOKEN: secret,
      IDENTITY_KYC_URL: relay + "/start",
      IDENTITY_KYC_TOKEN: secret
    }),
    webhookSecret: randomUUID()
  });
  const origin = await listen(getRequestListener(app.fetch));
  const fan = (await services.ticketing.listIdentities()).find(
    (i) => i.role === "FAN" && i.verificationLevel === "EMAIL_ONLY"
  );
  const { sessionToken } = await services.auth.mintSession(fan.id);
  const call = (path, bearer, payload) =>
    fetch(origin + path, {
      method: payload ? "POST" : "GET",
      headers: { authorization: "Bearer " + bearer, "content-type": "application/json" },
      redirect: "error",
      body: JSON.stringify(payload)
    });
  const path = "/api/auth/verification";
  for (const [method, level] of [
    ["sms", "SMS_CARRIER_VERIFIED"],
    ["kyc", "GOV_ID_KYC"]
  ]) {
    const start = await call(path, sessionToken, { method });
    assert.equal(start.status, 201);
    assert.ok((await start.json()).url === relay + "/hosted");
    assert.equal(pending.method, method);
    assert.deepEqual(Object.keys(pending).sort(), ["callbackToken", "checkId", "expiresAt", "method"]);
    const answer = await call("/webhooks/identity", pending.callbackToken, {
      method,
      checkId: pending.checkId,
      status: "verified",
      subject: randomUUID(),
      validUntil: new Date(Date.now() + 3600000).toISOString()
    });
    assert.equal(answer.status, 200);
    assert.equal((await (await call(path, sessionToken)).json()).identity.verificationLevel, level);
  }
  const revoked = await call("/webhooks/identity", pending.callbackToken, {
    method: pending.method,
    checkId: pending.checkId,
    status: "revoked"
  });
  assert.equal(revoked.status, 200);
  assert.equal((await (await call(path, sessionToken)).json()).identity.verificationLevel, "EMAIL_ONLY");
  console.log("Local HTTPS provider handoff, SMS and ID callbacks, and revocation passed.");
}
