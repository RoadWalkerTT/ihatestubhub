// Synthetic company, PGlite venue and disposable loopback relay. Do not inherit
// the operator's registry, credentials, provider settings or relay trust store.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync
} from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { POLICY_PRESETS } from "@ihatestubhub/core";
import { createApp } from "../apps/api/dist/app.js";
import { createDatabase } from "../apps/api/dist/db/client.js";
import { provisionOperator } from "../apps/api/dist/services/staff.service.js";
import { DefaultIdentityAdapter } from "../apps/api/dist/adapters/identity.js";
import { MockPaymentAdapter } from "../apps/api/dist/adapters/payment.js";
import { administer } from "./company-admin.mjs";
import { directoryFor, hostingDirectory, openState, saveInstance, writePrivate } from "./company-stack.mjs";
import { prepareTimer } from "./billing-timer.mjs";

const timed = process.argv[2] === "--timer";
if (process.argv.length !== (timed ? 3 : 2)) throw new Error("Use only the optional --timer flag.");
const run = promisify(execFile);
const company = "venue";
const root = mkdtempSync(join(realpathSync(tmpdir()), "billing-trial-"));
const registry = join(root, "routes", "companies.local.json");
const state = join(root, "state");
const cert = join(root, "relay.pem");
const key = join(root, "key.pem");
const recipient = randomUUID() + "@example.invalid";
const token = randomUUID();
const inbox = new Map();
let attempts = 0;
let timer, overlapRejected = false;

function relay() {
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-keyout",
      key,
      "-out",
      cert
    ],
    { stdio: "pipe" }
  );
  return createServer({ key: readFileSync(key), cert: readFileSync(cert) }, async (req, res) => {
    try {
      let body = "";
      for await (const chunk of req) body += chunk;
      const note = JSON.parse(body);
      const id = note.invoice.id;
      if (
        req.method !== "POST" ||
        req.url !== "/invoices" ||
        req.headers.authorization !== "Bearer " + token ||
        req.headers["idempotency-key"] !== id ||
        note.to !== recipient ||
        note.company !== company ||
        !note.text.includes(id) ||
        !note.text.includes("19.00 USD")
      )
        throw new Error();
      if (inbox.has(id)) assert.deepEqual(inbox.get(id), note);
      inbox.set(id, note);
      // The relay accepted a message, but the sender never got the first reply.
      if (++attempts === 1) {
        if (timer) {
          await assert.rejects(timer.launch(), error =>
            error.stderr?.includes("Registry is locked") && !error.stderr.includes(token) &&
            !error.stderr.includes(recipient));
          overlapRejected = true;
        }
        return res.destroy();
      }
      res.writeHead(202).end();
    } catch {
      res.writeHead(400).end();
    }
  });
}

async function venue(db, source) {
  const { app, services } = createApp({
    db,
    hosting: source,
    identityAdapter: new DefaultIdentityAdapter(randomUUID()),
    paymentAdapter: new MockPaymentAdapter()
  });
  const admin = await provisionOperator(db, "admin@example.invalid", "ORGANIZER_ADMIN");
  const fan = await services.ticketing.registerIdentity({
    email: "guest@example.invalid",
    displayName: "Guest",
    phoneNumber: "+14155550017"
  });
  const { event, tiers } = await services.ticketing.createEvent({
    slug: "community-day",
    name: "Community day",
    city: "Test City",
    venueName: "Hall",
    startsAt: new Date(Date.now() + 3600000),
    policyConfig: POLICY_PRESETS.STRICT_FACE_VALUE,
    tiers: [{ name: "General", faceValueCents: 0, totalCapacity: 10 }]
  });
  const { tickets } = await services.ticketing.issuePrimaryOrder({
    eventId: event.id,
    tierId: tiers[0].id,
    identityId: fan.id,
    quantity: 1
  });
  const login = async (who) => (await services.auth.mintSession(who.id)).sessionToken;
  const organizer = await login(admin);
  const buyer = await login(fan);
  const api = (path, body, session = organizer) =>
    app.request("/companies/" + company + "/api/" + path, {
      method: body ? "POST" : "GET",
      headers: { authorization: "Bearer " + session, "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined
    });
  return {
    hosting: () => api("organizer/hosting"),
    async scan() {
      assert.equal((await api("wallet", undefined, buyer)).status, 200);
      const pass = await services.gate.issueLiveFairPass({
        ticketId: tickets[0].id,
        ownerIdentityId: fan.id,
        bypassDelayForDemo: true
      });
      const path = "events/" + event.id + "/gate/";
      const scan = {
        gateId: "WEST",
        token: pass.token,
        scannedAtUnixSec: pass.payload.iat,
        scanId: randomUUID()
      };
      assert.equal((await api(path + "checkin", scan)).status, 200);
      return async () => {
        const sync = await api(path + "sync-batch", { scans: [scan] });
        assert.equal((await sync.json()).conflictCount, 1);
        const bundle = await (await api(path + "bundle")).json();
        assert.deepEqual(bundle.checkedInTicketIds, [tickets[0].id]);
        assert.equal((await api("organizer/finance")).status, 200);
      };
    }
  };
}

async function rehearse(db, url) {
  mkdirSync(join(root, "routes"), { mode: 0o700 });
  mkdirSync(state, { mode: 0o700 });
  if (timed) timer = prepareTimer({ root, state, registry, cert });
  process.env.COMPANY_STATE_DIR = state;
  const entry = { id: company, host: "venue.example.invalid", api: "http://127.0.0.1:4000" };
  const local = (...args) => administer(registry, args);
  await local("init");
  const proof = await local("register", company, entry.host, entry.api);
  await administer(registry, ["verify", company], {
    txt: async () => [[proof.split(" ")[2]]],
    expiry: async () => Date.now() + 86400000,
    ready: async () => true
  });
  const routes = readFileSync(registry, "utf8");
  const dir = directoryFor(registry, company);
  const instance = openState(dir, entry, true);
  const account = join(hostingDirectory(dir, instance), "account.json");
  saveInstance(dir, { ...instance, initialized: true, hostingVersion: 1 });
  const site = await venue(db, { project: instance.project, file: account });
  writePrivate(join(dir, "billing-delivery.private.json"), { company, recipient, url, token });
  async function command(...args) {
    const { stdout } = timer && args[0] === "billing-run"
      ? await timer.launch()
      : await run(process.execPath, ["scripts/company-admin.mjs", ...args], {
          env: { COMPANY_STATE_DIR: state, COMPANY_ROUTES_FILE: registry, NODE_EXTRA_CA_CERTS: cert },
          timeout: 20000
        });
    assert.ok(!stdout.includes(recipient) && !stdout.includes(token));
    return JSON.parse(stdout);
  }
  const today = new Date();
  const boundary = (offset) => Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + offset, 1);
  await administer(registry, ["subscribe", company, "community", "USD", "1900", "4", "0"], {
    now: () => boundary(-2)
  });
  await assert.rejects(
    command("billing-run"),
    (error) =>
      error.stderr?.includes("Billing incomplete") &&
      !error.stderr.includes(token) &&
      !error.stderr.includes(recipient)
  );
  assert.equal(inbox.size, 1);
  if (timer) assert.equal(overlapRejected, true);
  const [retry] = await command("billing-run");
  assert.equal(retry.issued, 0);
  assert.equal(retry.accepted, 3);
  assert.equal(attempts, 4);
  assert.equal(inbox.size, 3);
  const report = await command("account", company);
  assert.equal(report.status, "past_due");
  assert.equal(report.invoices.length, 3);
  for (const row of report.invoices) {
    const notice = inbox.get(row.id).invoice;
    for (const field of ["id", "period", "amountMinor", "currency", "dueAt"])
      assert.equal(notice[field], row[field]);
    assert.ok(row.relayAcceptedAt);
  }
  const [first, second, third] = report.invoices;
  const path = join(dir, "receipt.private.json");
  const payment = {
    company,
    invoiceId: first.id,
    amountMinor: 1900,
    currency: "USD",
    reference: randomUUID()
  };
  writePrivate(path, { ...payment, amountMinor: 1899 });
  await assert.rejects(local("reconcile", company, first.id), /Receipt not matched/);
  writePrivate(path, payment);
  await command("reconcile", company, first.id);
  writePrivate(path, { ...payment, invoiceId: second.id });
  await assert.rejects(local("reconcile", company, second.id), /Receipt not matched/);
  writePrivate(path, { ...payment, invoiceId: second.id, reference: randomUUID() });
  await command("reconcile", company, second.id);
  await command("void-invoice", company, third.id);
  const before = await command("cancel-plan", company);
  assert.equal(before.status, "active");
  assert.equal(before.renewal, null);
  assert.equal(before.invoices.filter((row) => row.receiptMatched).length, 2);
  const { revision } = await command("billing-backup", company);
  const snapshot = join(dir, "billing-" + revision + ".private.json");
  const protectedCopy = join(root, "backup", "snapshot.private.json");
  mkdirSync(join(root, "backup"), { mode: 0o700 });
  copyFileSync(snapshot, protectedCopy);
  const original = readFileSync(account, "utf8");
  // Lose both the mounted projection and local snapshot. The independent
  // copy must match the retained operator pointer before we can republish.
  unlinkSync(account);
  unlinkSync(snapshot);
  assert.equal((await site.hosting()).status, 503);
  await assert.rejects(local("billing-restore", company), /Restore refused/);
  await assert.rejects(command("billing-run"), error => error.stderr?.includes("Billing incomplete"));
  const verifyEntry = await site.scan();
  copyFileSync(protectedCopy, snapshot);
  const recovered = await command("billing-restore", company);
  assert.deepEqual(recovered, before);
  assert.equal(readFileSync(account, "utf8"), original);
  assert.equal((await site.hosting()).status, 200);
  await verifyEntry();
  if (timer) {
    const [restored] = await command("billing-run");
    assert.deepEqual(restored, { company, issued: 0, accepted: 0, status: "ok" });
    unlinkSync(join(dir, "billing-delivery.private.json"));
    const [disabled] = await command("billing-run");
    assert.deepEqual(disabled, { company, issued: 0, accepted: 0, status: "skipped" });
    writePrivate(join(dir, "billing-delivery.private.json"), { company, recipient, url, token });
  }
  const [next] = JSON.parse(await administer(registry, ["billing-run"], { now: () => boundary(1) }));
  assert.equal(next.issued, 0);
  assert.equal(next.accepted, 0);
  assert.equal(attempts, 4);
  assert.equal(readFileSync(registry, "utf8"), routes);
  return {
    mode: "local-https",
    ...(timer && { timer: { ...timer.details, overlapRejected, optedOut: true } }),
    result: "passed",
    invoices: 3,
    relayAttempts: attempts,
    uniqueMessages: inbox.size,
    matchedReceipts: 2,
    voided: 1,
    renewalsAfterCancellation: next.issued,
    admissions: 1,
    duplicateAdmissions: 0
  };
}

let server, handle;
try {
  server = relay();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  handle = await createDatabase({ companyId: company });
  const report = await rehearse(handle.db, "https://127.0.0.1:" + server.address().port + "/invoices");
  console.log("Billing trial " + JSON.stringify(report));
} finally {
  if (server) server.close();
  await handle?.close();
  rmSync(root, { force: true, recursive: true });
}
