// Only uses generated test directories, loopback ports and dedicated disposable Compose projects.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { administer, companyReady } from "./company-admin.mjs";

const temp = mkdtempSync(join(tmpdir(), "ticket-company-"));
const state = join(temp, "state");
const registry = join(temp, "registry", "companies.local.json");
mkdirSync(join(temp, "registry"), { mode: 0o700 });
mkdirSync(state, { mode: 0o700 });
process.env.COMPANY_STATE_DIR = state;
const proofs = new Map();
const checks = {
  txt: async (name) => [[proofs.get(name)]],
  expiry: async () => Date.now() + 86400000,
  ready: companyReady
};
const run = (...args) => administer(registry, args, checks);
const info = (id) => JSON.parse(readFileSync(join(state, id, "instance.private.json"), "utf8"));
const companies = ["north", "south"];
function project(id, ...args) {
  const { project } = info(id);
  assert.match(project, /^fairfirst-[a-f0-9]{24}$/);
  const ephemeral = randomBytes(32).toString("hex");
  const env = {
    ...process.env,
    POSTGRES_PASSWORD: ephemeral,
    IDENTITY_PEPPER: ephemeral,
    STRIPE_WEBHOOK_SECRET: ephemeral,
    EXTERNAL_ISSUER_WEBHOOK_SECRET: ephemeral,
    COMPANY_ID: id,
    COMPANY_PORT: "4000",
    SITE_CONFIG_JSON: "{}",
    DATABASE_URL: "postgres://postgres/tickets"
  };
  return execFileSync(
    "docker",
    ["compose", "--env-file", "/dev/null", "-f", "deploy/compose.company.yml", "-p", project, ...args],
    { env, encoding: "utf8", stdio: "pipe" }
  ).trim();
}
function sql(id, query, database = info(id).current) {
  return project(
    id,
    "exec",
    "-T",
    "postgres",
    "psql",
    "-XqAt",
    "-U",
    "postgres",
    "-d",
    database,
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    query
  );
}
async function newPort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = String(server.address().port);
  server.close();
  await once(server, "close");
  return port;
}
async function readSite(id) {
  const data = await fetch(info(id).api + "/companies/" + id + "/api/site");
  assert.equal(data.status, 200);
  return data.json();
}
async function prove(id) {
  const [host, , value] = (await run("challenge", id)).split(" ");
  proofs.set(host, value);
}

try {
  await run("init");
  const checkout = {
    IDENTITY_SMS_URL: "https://verify.example.invalid/start",
    IDENTITY_SMS_TOKEN: randomBytes(32).toString("hex"),
    PROVIDER_PILOT: "true",
    PAYMENT_PROVIDER: "stripe",
    STRIPE_SECRET_KEY: "sk_test_" + randomBytes(32).toString("hex"),
    STRIPE_WEBHOOK_SECRET: "whsec_" + randomBytes(32).toString("hex")
  };
  const batch = [];
  for (const id of companies) {
    mkdirSync(join(state, id), { mode: 0o700 });
    writeFileSync(join(state, id, "site.local.json"), JSON.stringify({ site: { title: "Venue " + id } }));
    writeFileSync(
      join(state, id, "settings.private.json"),
      JSON.stringify({ ORGANIZER_EMAIL: id + "@example.invalid", ...(id === "south" ? checkout : {}) }),
      { mode: 0o600 }
    );
    let port;
    do port = Number(await newPort());
    while (batch.some((row) => row.port === port));
    batch.push({ id, host: id + ".example.invalid", port });
  }
  writeFileSync(join(state, "provision.private.json"), JSON.stringify({ version: 1, companies: batch }), {
    mode: 0o600
  });
  const batchSteps = async (command) => JSON.parse(await run(command)).companies.map((row) => row.step);
  assert.deepEqual(await batchSteps("plan"), ["create", "create"]);
  console.log("Provisioning two independent stacks from the plan.");
  assert.deepEqual(await batchSteps("apply"), ["created", "created"]);
  const projects = companies.map((id) => info(id).project);
  assert.deepEqual(await batchSteps("apply"), ["keep", "keep"]);
  assert.deepEqual(companies.map((id) => info(id).project), projects);
  for (const id of companies) {
    assert.equal(statSync(join(state, id, "instance.private.json")).mode & 0o077, 0);
    assert.equal((await readSite(id)).defaults.site.title, "Venue " + id);
    const health = await (await fetch(info(id).api + "/health")).json();
    assert.equal(health.paymentProvider, id === "south" ? "stripe" : "mock-psp");
    assert.equal(health.hostedVerification, id === "south");
    const pilot = await fetch(info(id).api + "/companies/" + id + "/api/pilot");
    if (id === "south") {
      const subscription = JSON.parse(await run("subscribe", id, "community", "USD", "2500", "1", "0"));
      assert.equal(subscription.status, "past_due");
      assert.deepEqual(await pilot.json(), {
        origin: "https://south.example.invalid", stripe: true, email: false
      });
      assert.match(project(id, "exec", "-T", "api", "node", "scripts/check-readiness.mjs", "--pilot"),
        /Stripe configuration passed/);
      const base = info(id).api + "/companies/" + id;
      const proof = { runId: randomUUID(), sessionId: "cs_test", refundId: "re_test", intentId: "pi_test" };
      const body = JSON.stringify({
        id: "evt_" + randomUUID(), type: "checkout.session.expired", livemode: false,
        data: { object: { id: proof.sessionId, status: "expired", client_reference_id: "pilot_" + proof.runId } }
      });
      const timestamp = Math.floor(Date.now() / 1000);
      const digest = createHmac("sha256", checkout.STRIPE_WEBHOOK_SECRET).update(timestamp + "." + body).digest("hex");
      for (let attempt = 0; attempt < 2; attempt++) {
        const event = await fetch(base + "/webhooks/stripe", {
          method: "POST", body, headers: { "stripe-signature": "t=" + timestamp + ",v1=" + digest }
        });
        assert.equal((await event.json()).action, "PILOT_RECEIVED");
      }
      const receipts = await fetch(base + "/api/pilot/receipts", {
        method: "POST", body: JSON.stringify(proof), headers: { "content-type": "application/json" }
      });
      assert.deepEqual(await receipts.json(), { expiry: true, refund: false, dispute: false });
    } else {
      assert.equal(pilot.status, 404);
    }
    for (const key of [checkout.STRIPE_SECRET_KEY, checkout.STRIPE_WEBHOOK_SECRET, checkout.IDENTITY_SMS_URL, checkout.IDENTITY_SMS_TOKEN]) {
      assert.ok(!readFileSync(registry, "utf8").includes(key));
      assert.ok(!JSON.stringify(health).includes(key));
    }
    assert.equal(sql(id, "SELECT company_id FROM installation_scope"), id);
    assert.equal(sql(id, "SELECT rolsuper FROM pg_roles WHERE rolname='ticket_app'"), "f");
    assert.equal(sql(id, "SELECT count(*) FROM identities"), "1");
    assert.equal(await companyReady({ id: "another", api: info(id).api }), false);
    await prove(id);
    await run("verify", id);
    sql(
      id,
      `INSERT INTO site_state(id,published) VALUES(1,'{"site":{"title":"${id} first"}}');
      INSERT INTO auth_sessions(id,identity_id,token_hash,expires_at) SELECT 'session',id,'test',now()+interval '1 hour' FROM identities;
      INSERT INTO auth_challenges(id,identity_id,kind,code_hash,expires_at) SELECT 'challenge',id,'OTP','test',now()+interval '1 hour' FROM identities;`
    );
  }
  assert.notEqual(info("north").project, info("south").project);
  const accounts = JSON.parse(await run("bill-all"));
  assert.deepEqual(accounts.map(row => row.status), ["unsubscribed", "past_due"]);
  assert.ok(accounts.every(row => row.route === "active"));
  for (const id of companies)
    for (const value of Object.values(info(id).credentials))
      assert.ok(!readFileSync(registry, "utf8").includes(value));
  // Record a real admission in one database using the same services as the API.
  project(
    "north",
    "exec",
    "-T",
    "api",
    "node",
    "--input-type=module",
    "-e",
    `
    import assert from "node:assert/strict";
    import { createDatabase } from "./apps/api/dist/db/client.js";
    import { TicketingService } from "./apps/api/dist/services/ticketing.service.js";
    import { GateService } from "./apps/api/dist/services/gate.service.js";
    import { MockPaymentAdapter } from "./apps/api/dist/adapters/payment.js";
    import { DefaultIdentityAdapter } from "./apps/api/dist/adapters/identity.js";
    const store=await createDatabase({companyId:"north",databaseUrl:process.env.DATABASE_URL});
    try {
      const ticketing=new TicketingService(store.db,new MockPaymentAdapter(),new DefaultIdentityAdapter());
      const gate=new GateService(store.db);
      const guest=await ticketing.registerIdentity({email:"guest@example.invalid",displayName:"Guest",phoneNumber:"+14155550017"});
      const {event,tiers}=await ticketing.createEvent({
        name:"Local rehearsal",city:"London",venueName:"Test hall",slug:"rehearsal",startsAt:new Date(Date.now()+3600000),policyConfig:{},
        tiers:[{name:"General",faceValueCents:0,totalCapacity:10}]
      });
      const {tickets}=await ticketing.issuePrimaryOrder({eventId:event.id,tierId:tiers[0].id,identityId:guest.id,quantity:1});
      const pass=await gate.issueLiveFairPass({ticketId:tickets[0].id,ownerIdentityId:guest.id,bypassDelayForDemo:true});
      const result=await gate.checkInAtGate({eventId:event.id,token:pass.token,gateId:"WEST"});
      assert.equal(result.admitted,true);
    }finally{await store.close()}
  `
  );
  const key = await run("backup", "north");
  const archive = join(state, "north", key + ".dump");
  assert.equal(statSync(archive).mode & 0o077, 0);
  sql("north", `UPDATE site_state SET published='{"site":{"title":"north changed"}}'`);
  for (const ext of ["", ".json"]) copyFileSync(archive + ext, join(state, "south", key + ".dump" + ext));
  await assert.rejects(run("restore", "south", key), /restore failed/);
  assert.equal(await run("databases", "south"), "tickets (selected)");
  const recovered = await run("restore", "north", key);
  assert.match(recovered, /^recovery_[a-f0-9]{24}$/);
  assert.equal(sql("north", "SELECT count(*) FROM auth_sessions", recovered), "0");
  assert.equal(sql("north", "SELECT count(*) FROM auth_challenges", recovered), "0");
  assert.equal((await readSite("north")).published.site.title, "north changed");
  await assert.rejects(run("switch", "north", recovered), /Suspend/);
  await assert.rejects(run("stop", "north"), /Suspend/);
  // Simulate a pre-subscription installation and upgrade its API on retained storage.
  const legacy = info("north");
  delete legacy.hostingVersion;
  writeFileSync(join(state, "north", "instance.private.json"), JSON.stringify(legacy));
  renameSync(join(state, "north", "hosting"), join(state, "north", "previous"));
  assert.equal(JSON.parse(await run("accounts"))[0].status, "upgrade_required");
  await assert.rejects(run("enable-hosting", "north"), /pending or suspended/);
  await run("suspend", "north");
  await run("enable-hosting", "north");
  const invoice = JSON.parse(await run("subscribe", "north", "test", "JPY", "500", "5", "7")).invoices[0];
  assert.equal(JSON.parse(await run("settle", "north", invoice.id)).route, "suspended");
  await run("switch", "north", recovered);
  assert.equal(JSON.parse(await run("account", "north")).invoices[0].status, "paid");
  assert.equal((await readSite("north")).published.site.title, "north first");
  assert.equal(
    sql(
      "north",
      "SELECT count(*) FROM gate_checkins g JOIN tickets t ON t.id=g.ticket_id WHERE t.status='CHECKED_IN' AND g.gate_id='WEST'"
    ),
    "1"
  );
  assert.equal(sql("north", "SELECT count(*) FROM orders WHERE status='PAID'"), "1");
  assert.equal(sql("south", "SELECT count(*) FROM gate_checkins"), "0");
  assert.equal((await readSite("south")).published.site.title, "south first");
  assert.equal(sql("south", "SELECT count(*) FROM auth_sessions"), "1");
  assert.match(await run("list"), /north.*suspended/);
  await run("switch", "north", "tickets");
  assert.equal((await readSite("north")).published.site.title, "north changed");
  assert.equal(sql("north", "SELECT count(*) FROM auth_sessions"), "0");
  await run("stop", "north");
  assert.equal(await companyReady(info("south")), true);
  await run("start", "north");
  assert.equal((await readSite("north")).published.site.title, "north changed");
  await prove("north");
  await run("resume", "north");
  writeFileSync(archive, "corrupted");
  await assert.rejects(run("restore", "north", key), /restore failed/);
  assert.equal(await companyReady(info("north")), true);
  console.log(
    "Independent provisioning, recovery, rollback, restart, and rejection of mixed or corrupt backups passed."
  );
} finally {
  for (const id of companies) {
    if (existsSync(join(state, id, "instance.private.json"))) project(id, "down", "-v", "--rmi", "local");
  }
  rmSync(temp, { recursive: true, force: true });
}
