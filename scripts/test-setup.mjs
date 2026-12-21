// Exercise the actual installer in a fresh private directory. All credentials,
// HTTPS traffic and persistent volumes belong to this disposable rehearsal.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { dockerFor, localDocker, readPrivate, sql } from "./company-stack.mjs";
import { administer, companyReady } from "./company-admin.mjs";
import { checkScanners, remainingPass } from "./rehearsal-scanners.mjs";
import { recorder } from "./migration-trial.mjs";
import { startManagedWeb } from "./managed-web.mjs";
import { setTimeout as sleep } from "node:timers/promises";

const tmp = mkdtempSync(join(realpathSync(tmpdir()), "ticket-setup-"));
const dir = join(tmp, "data");
const file = join(dir, "instance.private.json");
const host = "tickets.example.invalid";
const email = randomUUID() + "@example.invalid";
const staffInbox = randomUUID() + "@example.invalid";
const token = randomUUID() + "$relay";
const docker = localDocker();
const env = { ...docker, SELF_HOST_DIR: dir };

function run(args, inputs = {}, expected = 0) {
  const child = spawnSync(process.execPath, ["scripts/setup.mjs", ...args], {
    env: { ...env, ...inputs },
    encoding: "utf8",
    timeout: 360000,
    stdio: ["ignore", "pipe", "pipe"]
  });
  const result = child.stdout + child.stderr;
  for (const value of [
    email,
    staffInbox,
    token,
    "https://relay:8443",
    ...Object.values(existsSync(file) ? readPrivate(file).credentials : {})
  ])
    assert.ok(!result.includes(value), "Installer diagnostics disclosed private settings");
  assert.equal(child.status, expected, result);
  return result;
}

async function portNumber() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  server.close();
  await once(server, "close");
  return port;
}

// Model the trusted TLS terminator's loopback hop to the web container.
function site(port, path, data, cookie, hostname = host) {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: "127.0.0.1",
        // Do not reuse a socket after the web container has restarted.
        agent: false,
        port,
        path,
        method: data ? "POST" : "GET",
        signal: AbortSignal.timeout(10000),
        headers: {
          host: hostname,
          ...(cookie && { cookie }),
          ...(data && { origin: "https://" + hostname, "content-type": "application/json" })
        }
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (part) => (body += part));
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
      }
    );
    req.on("error", reject);
    req.end(data ? JSON.stringify(data) : undefined);
  });
}

const receiver = `
const https=require("node:https");
let input="";
process.stdin.on("data",part=>input+=part).on("end",()=>{
  const {cert,key,email,staffInbox,token}=JSON.parse(input);
  const server=https.createServer({cert,key},async (req,res)=>{
    let raw="";
    for await (const part of req) raw+=part;
    const body=JSON.parse(raw);
    if(req.url!=="/send"||req.headers.authorization!=="Bearer "+token||![email,staffInbox].includes(body.email)){
      res.writeHead(403).end();return;
    }
    process.stdout.write(body.code+"\\n");
    res.writeHead(202).end();
  });
  server.listen(8443,"0.0.0.0",()=>console.log("ready"));
});`;

const hostedRoot = join(tmp, "managed");
const hostedDir = join(hostedRoot, "harbor");
const hostedFile = join(hostedDir, "instance.private.json");
const name = "setup-mail-" + randomUUID();
let relay;
let web;
try {
  const port = await portNumber();
  const cert = join(dir, "relay-ca.pem"),
    key = join(tmp, "key.pem");
  mkdirSync(dir, { mode: 0o700 });
  execFileSync(
    "openssl",
    [
      "req",
      "-nodes",
      "-newkey",
      "rsa:2048",
      "-x509",
      "-days",
      "1",
      "-subj",
      "/CN=relay",
      "-addext",
      "subjectAltName=DNS:relay",
      "-keyout",
      key,
      "-out",
      cert
    ],
    { stdio: "pipe" }
  );
  chmodSync(cert, 0o644);
  const config = {
    SELF_HOST_ORIGIN: "https://" + host,
    SELF_HOST_PORT: String(port),
    ORGANIZER_EMAIL: email,
    OTP_DELIVERY_URL: "https://relay:8443/send",
    OTP_DELIVERY_TOKEN: token,
    DEMO_SANDBOX_MODE: "true",
    PROVIDER_PILOT: "true",
    PAYMENT_PROVIDER: "stripe",
    COMPOSE_PROJECT_NAME: "ignored"
  };
  assert.match(run([], { ...config, OTP_DELIVERY_URL: "http://relay" }, 1), /HTTPS mail relay/);
  assert.equal(existsSync(file), false);
  const busy = createServer();
  busy.listen(port, "127.0.0.1");
  await once(busy, "listening");
  try {
    assert.match(run([], config, 1), /web port is unavailable/);
    assert.equal(existsSync(file), false);
  } finally {
    busy.close();
    await once(busy, "close");
  }
  console.log("Starting guided setup in a disposable Docker project.");
  const installed = run([], config);
  assert.match(installed, /No active organizer session/);
  assert.match(installed, /\[PASS\] API dependencies/);
  assert.match(installed, /\[OPTIONAL\] Paid checkout/);
  assert.match(installed, /\[OPTIONAL\] SMS verification/);
  assert.match(installed, /\[OPTIONAL\] Government ID verification/);
  assert.doesNotMatch(installed, /\[FIX\]/);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const before = readFileSync(file);
  const state = readPrivate(file);
  const compose = dockerFor(state, dir);
  // Invalid saved settings must identify the file without echoing its contents.
  const invalid = structuredClone(state);
  invalid.selfHost.mail.OTP_DELIVERY_URL = "http://relay:8443/send";
  writeFileSync(file, JSON.stringify(invalid));
  try {
    const failure = run(["status"], {}, 1);
    assert.match(failure, /Review instance.private.json.*HTTPS mail relay/);
    assert.doesNotMatch(failure, /http:\/\/relay/);
  } finally {
    writeFileSync(file, before);
  }
  // A private edit must be distinguished from settings already in use.
  const edited = structuredClone(state);
  edited.selfHost.mail.OTP_DELIVERY_TOKEN = token + "-changed";
  writeFileSync(file, JSON.stringify(edited));
  try {
    const mismatch = run(["status"], {}, 1);
    assert.match(mismatch, /\[FIX\] API settings.*differ.*npm run setup/);
    assert.match(mismatch, /retry with npm run setup -- status/);
    assert.ok(readFileSync(file, "utf8") === JSON.stringify(edited));
  } finally {
    writeFileSync(file, before);
  }
  compose(["stop", "redis"]);
  const offline = run(["status"], {}, 1);
  assert.match(offline, /\[FIX\] Redis.*npm run setup/);
  assert.match(offline, /\[PASS\] PostgreSQL/);
  assert.doesNotMatch(offline, /Local checks passed/);
  assert.ok(!compose(["ps", "--services", "--status", "running"]).split(/\s+/).includes("redis"));
  assert.match(run([]), /\[PASS\] Redis/);
  console.log("Stale settings, Redis outage, independent checks and recovery passed.");
  const services = JSON.parse(compose(["config", "--format", "json"])).services;
  for (const service of ["postgres", "redis", "api"]) assert.ok(!services[service].ports?.length);
  for (const secret of [token, email, ...Object.values(state.credentials)])
    assert.ok(!JSON.stringify(services.web).includes(secret));
  const health = JSON.parse((await site(port, "/api-proxy/health")).body);
  assert.ok(
    health.demoSandboxMode === false &&
      health.dbDriver === "postgres" &&
      health.coordinator === "redis" &&
      health.paymentProvider === "mock-psp"
  );
  assert.equal(
    (await site(port, "/api-proxy/ready", undefined, undefined, "other.example.invalid")).status,
    421
  );
  assert.equal((await site(port, "/api-proxy/api/pilot")).status, 404);
  assert.equal((await site(port, "/organizer")).status, 200);

  // Supply the disposable private key over stdin. There is no host port, log
  // driver or external mail provider. Only the public certificate is mounted.
  console.log("Private web proxy and host routing passed. Starting the test relay.");
  const image = compose(["images", "-q", "api"]);
  relay = spawn(
    "docker",
    [
      "run",
      "--rm",
      "--log-driver",
      "none",
      "-i",
      "--name",
      name,
      "--network",
      state.project + "_default",
      "--network-alias",
      "relay",
      image,
      "node",
      "-e",
      receiver
    ],
    { env: docker, stdio: ["pipe", "pipe", "pipe"] }
  );
  const lines = createInterface({ input: relay.stdout })[Symbol.asyncIterator]();
  relay.stdin.end(
    JSON.stringify({
      key: readFileSync(key, "utf8"),
      cert: readFileSync(cert, "utf8"),
      email,
      staffInbox,
      token
    })
  );
  assert.ok((await lines.next()).value === "ready", "Local test relay did not start.");
  const path = "/api-proxy/api/auth/";
  async function signIn(address = email) {
    const challenge = await site(port, path + "otp/request", { email: address });
    assert.equal(challenge.status, 201);
    const data = JSON.parse(challenge.body);
    assert.deepEqual(Object.keys(data).sort(), ["challengeId", "expiresAt"]);
    const code = (await lines.next()).value;
    assert.ok(/^\d{6}$/.test(code));
    const login = await site(port, path + "otp/verify", { challengeId: data.challengeId, code });
    assert.equal(login.status, 200);
    assert.ok(
      JSON.parse(login.body).identity.role === (address === email ? "ORGANIZER_ADMIN" : "GATE_STAFF")
    );
    const header = login.headers["set-cookie"][0];
    assert.ok(header.includes("Secure") && header.includes("HttpOnly") && header.includes("SameSite=Lax"));
    return header.split(";")[0];
  }
  const cookie = await signIn();
  assert.deepEqual(
    JSON.parse((await site(port, "/api-proxy/api/organizer/hosting", undefined, cookie)).body),
    { hosting: null }
  );
  const created = await site(
    port,
    "/api-proxy/api/events",
    {
      slug: "first-free-event",
      name: "Community day",
      city: "Test City",
      venueName: "Hall",
      startsAt: new Date(Date.now() + 3600000).toISOString(),
      policyConfig: { identityVerificationLevel: "EMAIL_ONLY" },
      tiers: [{ name: "General", faceValueCents: 0, totalCapacity: 10 }]
    },
    cookie
  );
  assert.equal(created.status, 201);
  assert.equal(JSON.parse(created.body).tiers[0].faceValueCents, 0);
  assert.match(run(["status"]), /An organizer session is active/);
  console.log("Organizer sign-in confirmed. Rehearsing a stop and restart.");
  assert.match(run(["stop"]), /Storage retained/);
  const stopped = run(["status"], {}, 1);
  assert.match(stopped, /Local checks failed/);
  assert.match(stopped, /\[SKIP\] Website and API connection/);
  assert.match(stopped, /\[FIX\] PostgreSQL/);
  assert.match(stopped, /\[FIX\] Website/);
  assert.match(
    run([], { ...config, ORGANIZER_EMAIL: randomUUID() + "@example.invalid" }),
    /An organizer session is active/
  );
  assert.ok(readFileSync(file).equals(before), "Restart replaced private state");
  assert.ok(
    JSON.parse((await site(port, path + "session", undefined, cookie)).body).identity.role ===
      "ORGANIZER_ADMIN"
  );
  const events = JSON.parse((await site(port, "/api-proxy/api/events")).body).events;
  assert.deepEqual(
    events.map((event) => event.slug),
    ["first-free-event"]
  );
  assert.equal((await site(port, path + "logout", {}, cookie)).status, 200);
  assert.match(run(["status"]), /No active organizer session/);
  console.log("Free-event setup, private ports, HTTPS mail, organizer access, restart and logout passed.");
  const admin = await signIn();
  async function publish(title, revision) {
    const url = "/api-proxy/api/organizer/site";
    const save = { action: "save", revision, config: { site: { title } } };
    assert.equal((await site(port, url, save, admin)).status, 200);
    assert.equal((await site(port, url, { action: "publish", revision: revision + 1 }, admin)).status, 200);
  }
  const title = async () => JSON.parse((await site(port, "/api-proxy/api/site")).body).published.site.title;
  await publish("Before snapshot", 0);
  const { event, tiers } = JSON.parse(created.body);
  compose(["exec", "-T", "api", "node", "--input-type=module"], {
    input: `
    import {createDatabase} from "./apps/api/dist/db/client.js";
    import {TicketingService} from "./apps/api/dist/services/ticketing.service.js";
    import {GateService} from "./apps/api/dist/services/gate.service.js";
    import {MockPaymentAdapter} from "./apps/api/dist/adapters/payment.js";
    import {DefaultIdentityAdapter} from "./apps/api/dist/adapters/identity.js";
    const store = await createDatabase({companyId:process.env.COMPANY_ID,databaseUrl:process.env.DATABASE_URL});
    try {
      const ticketing = new TicketingService(store.db,new MockPaymentAdapter(),new DefaultIdentityAdapter());
      const guest = await ticketing.registerIdentity({email:"guest@example.invalid",displayName:"Guest",phoneNumber:"+14155550017"});
      const {tickets} = await ticketing.issuePrimaryOrder({
        eventId:${JSON.stringify(event.id)},tierId:${JSON.stringify(tiers[0].id)},identityId:guest.id,quantity:2
      });
      const gate = new GateService(store.db);
      const pass = await gate.issueLiveFairPass({ticketId:tickets[0].id,ownerIdentityId:guest.id,bypassDelayForDemo:true});
      const result = await gate.checkInAtGate({eventId:tickets[0].eventId,token:pass.token,gateId:"WEST"});
      if(!result.admitted) throw new Error("Admission failed");
    } finally {await store.close();}
  `
  });
  const query = (db, statement) => sql(compose, db, statement);
  const records = (db, stack = compose) =>
    sql(
      stack,
      db,
      `SELECT t.id,t.order_id,t.owner_identity_id,t.status,g.id,g.gate_id,g.receipt_signature_hex
    FROM tickets t LEFT JOIN gate_checkins g ON g.ticket_id=t.id ORDER BY t.id;`
    );
  const issued = records("tickets");
  assert.equal(issued.split("\n").length, 2);
  assert.match(issued, /ACTIVE\|/);
  assert.match(issued, /CHECKED_IN\|[^|]+\|WEST\|[a-f0-9]+/);
  const archiveId = run(["backup"]).match(/\[PASS\] Backup ([a-f0-9]{24})/)[1];
  const archive = join(dir, archiveId + ".dump");
  for (const location of [archive, archive + ".json"]) assert.equal(statSync(location).mode & 0o777, 0o600);
  await publish("After snapshot", 2);
  assert.match(run(["upgrade"], {}, 1), /setup -- stop/);
  const manifest = readPrivate(archive + ".json");
  writeFileSync(archive + ".json", JSON.stringify({ ...manifest, project: "fairfirst-" + "0".repeat(24) }));
  assert.match(run(["restore", archiveId], {}, 1), /Restore failed/);
  writeFileSync(archive + ".json", JSON.stringify(manifest));
  const dump = readFileSync(archive);
  writeFileSync(archive, "damaged archive");
  assert.match(run(["restore", archiveId], {}, 1), /checksum/);
  writeFileSync(archive, dump);
  assert.ok(readFileSync(file).equals(before));
  const restored = run(["restore", archiveId]);
  const recovery = restored.match(/Restored (recovery_[a-f0-9]{24}) separately/)[1];
  assert.match(restored, /Published settings 1, issued tickets 2, admissions 1/);
  assert.equal(readPrivate(file).current, "tickets");
  assert.equal(await title(), "After snapshot");
  assert.ok(records(recovery) === issued);
  assert.equal(
    query(recovery, "SELECT (SELECT count(*) FROM auth_sessions)+(SELECT count(*) FROM auth_challenges);"),
    "0"
  );
  assert.match(run(["switch", recovery], {}, 1), /setup -- stop/);
  assert.match(run(["databases"]), /tickets \(selected\)/);
  console.log("Online backup, isolated restore, wrong project and damaged archive checks passed.");

  // Model an older schema in this disposable installation. Only the upgraded
  // copy should receive the missing index from the API startup migration.
  run(["stop"]);
  compose(["start", "--wait", "postgres"]);
  query("tickets", "DROP INDEX tickets_owner_created_idx;");
  const upgraded = run(["upgrade"]);
  assert.match(upgraded, /Previous database retained/);
  const upgradedState = readPrivate(file);
  const current = upgradedState.current;
  assert.match(current, /^recovery_[a-f0-9]{24}$/);
  assert.notEqual(current, recovery);
  assert.ok(JSON.stringify(upgradedState.credentials) === JSON.stringify(state.credentials));
  assert.equal(upgradedState.builds[current], current);
  for (const service of ["api", "web"]) {
    const id = compose(["ps", "-q", service]);
    const image = execFileSync("docker", ["inspect", "--format", "{{.Config.Image}}", id], {
      env: docker,
      encoding: "utf8"
    }).trim();
    assert.equal(image, state.project + "-" + service + ":" + current);
  }
  const index = "SELECT to_regclass('public.tickets_owner_created_idx') IS NOT NULL;";
  assert.equal(query("tickets", index), "f");
  assert.equal(query(current, index), "t");
  assert.ok(records(current) === issued);
  assert.equal(await title(), "After snapshot");
  assert.equal(JSON.parse((await site(port, path + "session", undefined, admin)).body).identity, null);
  assert.match(run(["status"]), /Local checks passed/);
  console.log("Upgrade on a copy preserved published settings, both tickets and the signed admission.");

  run(["stop"]);
  const blocker = createServer();
  blocker.listen(port, "127.0.0.1");
  await once(blocker, "listening");
  try {
    assert.match(run(["switch", recovery], {}, 1), /previous selection is unchanged/);
    assert.equal(readPrivate(file).current, current);
    assert.doesNotMatch(compose(["ps", "--status", "running", "--services"]), /api|web/);
  } finally {
    blocker.close();
    await once(blocker, "close");
  }
  assert.match(run(["switch", recovery]), /Selected recovery_/);
  assert.equal(await title(), "Before snapshot");
  assert.ok(records(recovery) === issued);
  run(["stop"]);
  assert.match(run(["switch", "tickets"]), /Selected tickets/);
  assert.equal(await title(), "After snapshot");
  assert.ok(records("tickets") === issued);
  assert.equal(JSON.parse((await site(port, path + "session", undefined, admin)).body).identity, null);
  assert.equal(readPrivate(file).current, "tickets");
  console.log(
    "Failed activation stayed closed. Snapshot selection, rollback and stale session rejection passed."
  );

  const registry = join(tmp, "routes", "companies.local.json");
  mkdirSync(join(tmp, "routes"), { mode: 0o700 });
  mkdirSync(hostedRoot, { mode: 0o700 });
  mkdirSync(hostedDir, { mode: 0o700 });
  copyFileSync(cert, join(hostedDir, "relay-ca.pem"));
  const hostedEnv = { ...env, ...config, COMPANY_STATE_DIR: hostedRoot, COMPANY_ROUTES_FILE: registry };
  function company(args, expected = 0, overrides = {}) {
    const child = spawnSync(process.execPath, ["scripts/company-admin.mjs", ...args], {
      env: { ...hostedEnv, ...(args[0].startsWith("move-") && { SELF_HOST_DIR: undefined }), ...overrides },
      encoding: "utf8",
      timeout: 240000,
      stdio: ["ignore", "pipe", "pipe"]
    });
    const result = child.stdout + child.stderr;
    for (const value of [
      email,
      staffInbox,
      token,
      "https://relay:8443",
      ...Object.values(state.credentials),
      ...Object.values(existsSync(hostedFile) ? readPrivate(hostedFile).credentials : {})
    ]) {
      assert.ok(
        !result.includes(value) && !readFileSync(registry, "utf8").includes(value),
        "Managed command disclosed private settings"
      );
    }
    assert.equal(child.status, expected, result);
    return result;
  }
  company(["init"]);
  const hostedPort = String(await portNumber());
  const onboarding = ["onboard", "harbor", host, hostedPort];
  assert.match(company(onboarding, 1, { OTP_DELIVERY_URL: "http://relay" }), /HTTPS mail relay/);
  assert.equal(existsSync(hostedFile), false);
  assert.match(company(onboarding), /domain is pending/);
  assert.equal(statSync(join(hostedDir, "settings.private.json")).mode & 0o777, 0o600);
  const hosted = readPrivate(hostedFile);
  const remote = dockerFor(hosted, hostedDir);
  assert.notEqual(hosted.project, state.project);
  assert.match(company(["status", "harbor"]), /Pending.*verify harbor/);
  const usage = company(["usage", "harbor"], 0, {
    HOSTING_RATES_JSON: JSON.stringify({ currency: "USD", core: 1, ramGiB: 1, diskGiB: 1, shared: 0 })
  });
  assert.match(usage, /CPU cores .*RAM GiB .*PostgreSQL GiB/);
  assert.match(usage, /estimated USD/);
  assert.match(company(onboarding, 1), /unique/);
  assert.match(company(["stage-managed", "harbor"], 1), /Stop both/);
  const webPort = await portNumber();
  web = startManagedWeb({ ...hostedEnv, MANAGED_WEB_PORT: String(webPort) }, "ignore");
  for (let attempt = 0; ; attempt++) {
    if (attempt === 60 || web.exitCode !== null)
      throw new Error("Build the shared website before the managed rehearsal.");
    if (await site(webPort, "/organizer").catch(() => null)) break;
    await sleep(250);
  }
  assert.equal((await site(webPort, "/organizer")).status, 421);
  // Simulate only DNS and public TLS. Use the real scoped API and host routing.
  async function activate(command) {
    const proof = company(["challenge", "harbor"]).trim().split(" ")[2];
    await administer(registry, [command, "harbor"], {
      txt: async () => [[proof]],
      expiry: async () => Date.now() + 3600000,
      ready: companyReady
    });
    assert.equal((await site(webPort, "/organizer")).status, 200);
    assert.equal(
      (await site(webPort, "/organizer", undefined, undefined, "unregistered.invalid")).status,
      421
    );
  }
  await activate("verify");
  assert.match(company(["status", "harbor"]), /Active until .*organizer/);
  assert.match(company(["stage-managed", "harbor"], 1), /Suspend/);
  company(["suspend", "harbor"]);
  company(["stop", "harbor"]);
  run(["stop"]);
  console.log(
    "Guided onboarding, private registry, status, resource sampling and active-site protection passed."
  );

  const targetBefore = readFileSync(hostedFile);
  const settingsFile = join(hostedDir, "settings.private.json");
  const settings = readPrivate(settingsFile);
  writeFileSync(
    settingsFile,
    JSON.stringify({ ...settings, ORGANIZER_EMAIL: randomUUID() + "@example.invalid" })
  );
  assert.match(company(["stage-managed", "harbor"], 1), /same hostname/);
  writeFileSync(settingsFile, JSON.stringify(settings));
  assert.ok(readFileSync(hostedFile).equals(targetBefore));
  compose(["start", "--wait", "postgres"]);
  query("tickets", "UPDATE ticket_tiers SET face_value_cents=100;");
  assert.match(company(["stage-managed", "harbor"], 1), /free-event sites/);
  query(
    "tickets",
    "UPDATE ticket_tiers SET face_value_cents=0; UPDATE identities SET passkey_registered=true,passkey_public_key_hex='test';"
  );
  assert.ok(readFileSync(hostedFile).equals(targetBefore));
  const staged = company(["stage-managed", "harbor"]);
  const first = staged.match(/Staged (recovery_[a-f0-9]{24})/)[1];
  assert.equal(readPrivate(hostedFile).current, "tickets");
  assert.equal(sql(remote, first, "SELECT company_id FROM installation_scope"), "harbor");
  assert.equal(
    sql(
      remote,
      first,
      "SELECT count(*) FROM identities WHERE passkey_registered OR passkey_public_key_hex IS NOT NULL"
    ),
    "0"
  );
  assert.equal(query("tickets", "SELECT company_id FROM installation_scope"), "venue");
  assert.equal(sql(remote, "tickets", "SELECT count(*) FROM events"), "0");
  assert.ok(readPrivate(hostedFile).identityPeppers[first] === state.credentials.IDENTITY_PEPPER);
  assert.match(company(["switch", "harbor", first]), /Selected/);
  assert.match(company(["status", "harbor"]), /Website published yes .*Events 1/);
  assert.match(company(["list"]), /suspended/);
  assert.equal((await site(webPort, "/organizer")).status, 421);
  await activate("resume");
  // Sign in through the shared web proxy after a live registry update.
  execFileSync("docker", ["network", "connect", "--alias", "relay", hosted.project + "_default", name], {
    env: docker,
    stdio: "pipe"
  });
  const post = (path, body, cookie) => site(webPort, "/api-proxy/api" + path, body, cookie);
  const challenge = await post("/auth/otp/request", { email });
  assert.equal(challenge.status, 201);
  const { challengeId } = JSON.parse(challenge.body);
  const login = await post("/auth/otp/verify", { challengeId, code: (await lines.next()).value });
  assert.equal(login.status, 200);
  const managedCookie = login.headers["set-cookie"][0].split(";")[0];
  const siteState = JSON.parse(
    (await site(webPort, "/api-proxy/api/organizer/site", undefined, managedCookie)).body
  );
  assert.equal(siteState.published.site.title, "After snapshot");
  const hostingResponse = () => site(webPort, "/api-proxy/api/organizer/hosting", undefined, managedCookie);
  const readHosting = async () => JSON.parse((await hostingResponse()).body).hosting;
  async function waitForHosting(expected) {
    // Docker Desktop may briefly serve the previous directory entry across a bind mount.
    for (let attempt = 0; ; attempt++) {
      const response = await hostingResponse();
      if (response.status === expected) return JSON.parse(response.body);
      if (attempt === 20 || ![200, 503].includes(response.status)) assert.equal(response.status, expected);
      await sleep(150);
    }
  }
  assert.equal(await readHosting(), null);
  const account = JSON.parse(company(["subscribe", "harbor", "community", "EUR", "3500", "2", "0"]));
  assert.equal(account.status, "past_due");
  const billing = await readHosting();
  assert.equal(billing.status, "past_due");
  assert.equal(billing.eventsUsed, 1);
  assert.equal(billing.invoices[0].id, account.invoices[0].id);
  const blocked = await post(
    "/events",
    {
      slug: "new-show",
      name: "Test show",
      city: "Test City",
      venueName: "Hall",
      startsAt: new Date(Date.now() + 3600000).toISOString(),
      policyConfig: {},
      tiers: [{ name: "General", faceValueCents: 0, totalCapacity: 10 }]
    },
    managedCookie
  );
  assert.equal(blocked.status, 409);
  const share = await post(
    "/organizer/staff",
    { email: "crew@example.invalid", eventId: event.id, gateId: "EAST" },
    managedCookie
  );
  assert.equal(share.status, 201);
  const snapshot = company(["backup", "harbor"]).trim();
  const restoredHosted = company(["restore", "harbor", snapshot]).trim();
  company(["settle", "harbor", account.invoices[0].id]);
  assert.equal((await readHosting()).status, "active");
  company(["billing-backup", "harbor"]);
  const ledger = join(hostedDir, "hosting", "account.json");
  unlinkSync(ledger);
  assert.equal((await waitForHosting(503)).error, "Hosting account unavailable.");
  assert.equal((await site(webPort, "/api-proxy/api/organizer/finance", undefined, managedCookie)).status, 200);
  company(["billing-restore", "harbor"]);
  const restoredBilling = (await waitForHosting(200)).hosting;
  assert.equal(restoredBilling.invoices[0].status, "paid");
  assert.equal(restoredBilling.invoices[0].id, account.invoices[0].id);
  console.log("Hosting limits, backup while overdue, settlement and billing recovery verified through the managed site.");
  assert.ok(readPrivate(hostedFile).identityPeppers[restoredHosted] === state.credentials.IDENTITY_PEPPER);
  assert.ok(
    !readFileSync(join(hostedDir, snapshot + ".dump.json"), "utf8").includes(
      state.credentials.IDENTITY_PEPPER
    )
  );
  company(["suspend", "harbor"]);
  assert.equal((await site(webPort, "/api-proxy/api/site")).status, 421);
  company(["stop", "harbor"]);
  const back = company(["stage-self-host", "harbor"]).match(/Staged (recovery_[a-f0-9]{24})/)[1];
  assert.equal(readPrivate(file).current, "tickets");
  assert.ok(records(back) === issued);
  assert.equal(query(back, "SELECT company_id FROM installation_scope"), "venue");
  assert.equal(query(back, "SELECT count(*) FROM auth_sessions"), "0");
  assert.equal(query(back, "SELECT count(*) FROM gate_assignments WHERE gate_id='EAST'"), "1");
  assert.equal(query("tickets", "SELECT count(*) FROM gate_assignments"), "0");
  assert.match(run(["switch", back]), /Selected recovery_/);
  assert.equal(await title(), "After snapshot");
  await signIn();
  assert.match(company(["list"]), /suspended/);
  console.log(
    "Self-hosted to managed and back preserved the site, both tickets, admission, gate assignment and sign-in."
  );

  // Separate CLI processes only exchange the request, authenticated copy and
  // rollback receipt. Each command has access to its own installation settings.
  const transfer = (from, to, name) => {
    const src = join(from, name);
    assert.equal(statSync(src).mode & 0o777, 0o600);
    copyFileSync(src, join(to, name));
  };
  const moveId = (output) => output.match(/Prepared ([a-f0-9]{24})/)[1];
  const moving = (step, id, expected) => company(["move-" + step, "harbor", ...(id ? [id] : [])], expected);
  const canceled = moveId(moving("prepare"));
  assert.match(moving("rollback", canceled), /Rollback verified/);
  assert.match(moving("stage", canceled, 1), /migration step/);
  const id = moveId(moving("prepare"));
  const requestFile = id + ".request.private.json";
  const packageFile = id + ".move";
  const releaseFile = id + ".release.private.json";
  transfer(hostedDir, dir, requestFile);
  const requestKey = readPrivate(join(dir, requestFile)).key;
  assert.match(run(["move-pack", id], {}, 1), /Stop the local/);
  run(["stop"]);
  compose(["start", "--wait", "postgres"]);
  query(back, "UPDATE gate_assignments SET accepted_at=now() WHERE gate_id='EAST';");
  assert.match(run(["move-pack", id], {}, 1), /retire every scanner/);
  query(
    back,
    `INSERT INTO gate_reports (id,assignment_id,device_id,pending,conflicts,revision,reviewed,last_seen)
    SELECT 'test',id,gen_random_uuid(),0,'[]',1,false,now() FROM gate_assignments WHERE gate_id='EAST';
    UPDATE gate_assignments SET revoked_at=now() WHERE gate_id='EAST';`
  );
  assert.match(run(["move-pack", id], {}, 1), /retire every scanner/);
  query(back, "UPDATE gate_reports SET retired_at=now(),pending=1;");
  assert.match(run(["move-pack", id], {}, 1), /retire every scanner/);
  query(back, "UPDATE gate_reports SET pending=0;");
  const packed = run(["move-pack", id]);
  assert.ok(!packed.includes(requestKey) && !existsSync(join(dir, requestFile)));
  assert.match(run(["databases"]), /Migration [a-f0-9]{24} · sent/);
  assert.match(run(["start"], {}, 1), /Migration in progress/);
  assert.match(run(["move-reopen", id], {}, 1), /release is required/);
  transfer(dir, hostedDir, packageFile);
  const bytes = readFileSync(join(hostedDir, packageFile));
  for (const privateValue of [email, requestKey, state.credentials.IDENTITY_PEPPER, "PGDMP"])
    assert.ok(!bytes.includes(privateValue), "Plaintext in transfer");
  bytes[bytes.length - 1] ^= 1;
  writeFileSync(join(hostedDir, packageFile), bytes);
  assert.match(moving("stage", id, 1), /authentication failed/);
  assert.equal(existsSync(join(hostedDir, requestFile)), true);
  assert.equal(readPrivate(hostedFile).current, first);
  transfer(dir, hostedDir, packageFile);
  const transferred = moving("stage", id).match(/Staged (recovery_[a-f0-9]{24})/)[1];
  assert.equal(readPrivate(hostedFile).current, first);
  assert.ok(!existsSync(join(hostedDir, requestFile)));
  assert.match(moving("stage", id, 1), /migration step/);
  assert.match(company(["switch", "harbor", transferred], 1), /Migration in progress/);
  assert.equal(
    sql(remote, transferred, "SELECT count(*) FROM gate_reports WHERE retired_at IS NOT NULL"),
    "1"
  );
  assert.equal(sql(remote, transferred, "SELECT count(*) FROM auth_sessions"), "0");
  const drift = "UPDATE tickets SET credential_version=credential_version";
  sql(remote, transferred, drift + "+1;");
  assert.match(moving("activate", id, 1), /reconcile writes/);
  assert.equal(readPrivate(hostedFile).current, first);
  sql(remote, transferred, drift + "-1;");
  assert.match(moving("activate", id), /activated destination/);
  assert.equal(readPrivate(hostedFile).current, transferred);
  await assert.rejects(activate("resume"), /roll back the migration/);
  assert.match(company(["status", "harbor"]), /Website published yes .*Events 1/);
  assert.match(moving("rollback", id, 1), /Stop the local/);
  company(["stop", "harbor"]);
  remote(["start", "--wait", "postgres"]);
  const change = "UPDATE tickets SET credential_version=credential_version+1;";
  const revert = "UPDATE tickets SET credential_version=credential_version-1;";
  for (const db of [transferred, first]) {
    sql(remote, db, change);
    assert.match(moving("rollback", id, 1), /reconcile writes/);
    assert.equal(existsSync(join(hostedDir, releaseFile)), false);
    assert.equal(readPrivate(hostedFile).current, transferred);
    sql(remote, db, revert);
  }
  assert.match(moving("rollback", id), /Rollback verified/);
  assert.equal(existsSync(registry + ".harbor.move"), false);
  assert.equal(readPrivate(hostedFile).current, first);
  assert.ok(!readPrivate(hostedFile).databases.includes(transferred));
  assert.match(moving("activate", id, 1), /migration step/);
  writeFileSync(join(dir, releaseFile), JSON.stringify({ id, release: randomUUID() }), { mode: 0o600 });
  assert.match(run(["move-reopen", id], {}, 1), /Invalid rollback release/);
  transfer(hostedDir, dir, releaseFile);
  query(back, change);
  assert.match(run(["move-reopen", id], {}, 1), /reconcile writes/);
  query(back, revert);
  assert.match(run(["move-reopen", id]), /reopened source/);
  assert.ok(records(back) === issued);
  assert.equal(await title(), "After snapshot");
  const restoredAdmin = await signIn();
  console.log(
    "Protected transfer, scanner checks, replay refusal and verified rollback preserved signed admission."
  );

  // Use a new transfer for timing. Exclude installation, fault injection and
  // scanner preparation from the service interruption.
  const trial = recorder("local-docker");
  const api = (route, body, cookie) => site(port, "/api-proxy/api" + route, body, cookie);
  async function sourceOnly() {
    assert.equal(await title(), "After snapshot");
    assert.equal((await site(webPort, "/api-proxy/api/site")).status, 421);
    assert.doesNotMatch(remote(["ps", "--status", "running", "--services"]), /api/);
  }
  await sourceOnly();
  trial.confirm("preflight");
  const scanner = {
    api,
    eventId: event.id,
    staffInbox,
    signIn,
    originalTicket: query(back, "SELECT ticket_id FROM gate_checkins;")
  };
  const oldStaff = await checkScanners({ ...scanner, organizer: restoredAdmin });
  trial.confirm("scannersRetired");
  console.log("Two simulated scanner reports retired. Starting a clean timed rollback.");
  trial.confirm("pauseStarted");
  run(["stop"]);
  const timed = moveId(moving("prepare"));
  transfer(hostedDir, dir, timed + ".request.private.json");
  run(["move-pack", timed]);
  transfer(dir, hostedDir, timed + ".move");
  moving("stage", timed);
  moving("activate", timed);
  assert.match(company(["status", "harbor"]), /Website published yes .*Events 1/);
  assert.ok(records(readPrivate(hostedFile).current, remote) === issued);
  assert.doesNotMatch(compose(["ps", "--status", "running", "--services"]), /api|web/);
  await assert.rejects(site(port, "/api-proxy/api/site"), { code: "ECONNREFUSED" });
  assert.equal((await site(webPort, "/api-proxy/api/site")).status, 421);
  trial.confirm("privateVerified");

  trial.confirm("rollbackStarted");
  company(["stop", "harbor"]);
  assert.match(moving("rollback", timed), /Rollback verified/);
  assert.equal(readPrivate(hostedFile).current, first);
  trial.confirm("destinationReleased");
  transfer(hostedDir, dir, timed + ".release.private.json");
  assert.match(run(["move-reopen", timed]), /reopened source/);
  await sourceOnly();
  assert.equal(readPrivate(file).current, back);
  assert.ok(records(back) === issued);
  for (const stale of [oldStaff, restoredAdmin])
    assert.equal(JSON.parse((await api("/auth/session", undefined, stale)).body).identity, null);
  const freshAdmin = await signIn();
  assert.equal((await api("/organizer/staff", undefined, freshAdmin)).status, 200);
  trial.confirm("sourceVerified");
  console.log("Source routing, tickets, signed admission and fresh access verified after rollback.");

  // Now commit a transfer in the other direction.
  run(["stop"]);
  const reverseId = moveId(run(["move-prepare"]));
  transfer(dir, hostedDir, reverseId + ".request.private.json");
  assert.match(moving("pack", reverseId), /Packed/);
  transfer(hostedDir, dir, reverseId + ".move");
  assert.match(run(["move-stage", reverseId]), /Staged/);
  assert.match(run(["move-activate", reverseId]), /activated destination/);
  assert.match(run(["move-finish", reverseId]), /Destination committed/);
  run(["stop"]);
  assert.match(run(["move-rollback", reverseId], {}, 1), /migration step/);
  assert.match(run([]), /Local checks passed/);
  assert.ok(records(readPrivate(file).current) === issued);
  assert.equal(await title(), "After snapshot");
  assert.match(company(["start", "harbor"], 1), /Migration in progress/);
  await sourceOnly();
  trial.confirm("reverseVerified");
  await checkScanners({ ...scanner, organizer: await signIn(), pass: remainingPass(compose) });
  const finalRecords = records(readPrivate(file).current).split("\n");
  assert.equal(finalRecords.length, 2);
  assert.ok(finalRecords.every((row) => row.includes("|CHECKED_IN|")));
  assert.ok(finalRecords.includes(issued.split("\n").find((row) => row.includes("|CHECKED_IN|"))));
  trial.confirm("entryVerified");
  console.log("Reverse transfer committed on the guided server. The previous managed server remains closed.");
  console.log("Migration trial " + JSON.stringify(trial.report()));
} finally {
  if (web && web.exitCode === null) web.kill("SIGTERM");
  if (relay) spawnSync("docker", ["rm", "-f", name], { env: docker, stdio: "ignore" });
  if (existsSync(hostedFile)) {
    const state = readPrivate(hostedFile);
    dockerFor(state, hostedDir)(["down", "-v", "--rmi", "local"]);
  }
  if (existsSync(file)) {
    const state = readPrivate(file);
    assert.match(state.project, /^fairfirst-[a-f0-9]{24}$/);
    dockerFor({ ...state, current: "tickets" }, dir)(["down", "-v", "--rmi", "local"]);
    // Some Compose versions already untag the release images during down.
    for (const service of ["api", "web"]) {
      const repo = state.project + "-" + service;
      const refs = execFileSync(
        "docker",
        ["image", "ls", "--filter", "reference=" + repo + ":*", "--format", "{{.Repository}}:{{.Tag}}"],
        { env: docker, encoding: "utf8" }
      ).trim();
      if (!refs) continue;
      for (const ref of refs.split("\n")) {
        assert.ok(
          ref.startsWith(repo + ":") && /^(latest|recovery_[a-f0-9]{24})$/.test(ref.slice(repo.length + 1))
        );
        execFileSync("docker", ["image", "rm", ref], { env: docker, stdio: "pipe" });
      }
    }
  }
  rmSync(tmp, { recursive: true, force: true });
}
