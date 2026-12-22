// This opt-in check never requests mail or handles codes, cookies or passwords.
import { createHash } from "node:crypto";
import { get } from "node:https";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { sql } from "./company-stack.mjs";
import { matchesAPI, matchesPilot, pilotWalletEnabled } from "./setup-diagnostics.mjs";
import { SetupError } from "./setup-recovery.mjs";
import { publicSiteAgent } from "./setup-public.mjs";

export function siteProbe(url, agent = false) {
  return new Promise((resolve, reject) => {
    // No redirect following. A login page or readiness response from another
    // origin cannot verify the hostname the operator configured.
    const req = get(url, { agent, rejectUnauthorized: true, signal: AbortSignal.timeout(10000) }, (res) => {
      res.on("error", reject);
      const html = url.pathname === "/organizer";
      const type = res.headers["content-type"]?.split(";")[0].trim();
      if (res.statusCode !== 200 || type !== (html ? "text/html" : "application/json")) {
        res.destroy();
        return reject(new Error());
      }
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        body += chunk;
        if (body.length > (html || url.pathname === "/api-proxy/api/site" ? 2097152 : 16384)) res.destroy(new Error());
      });
      res.on("end", () => {
        try {
          resolve(html ? /<html[\s>]/i.test(body) : JSON.parse(body));
        } catch {
          reject(new Error());
        }
      });
    });
    req.on("error", reject);
  });
}

export async function confirmLogin(input = process.stdin, output = process.stderr) {
  if (!input.isTTY || !output.isTTY)
    throw new SetupError("Run verification in an interactive terminal to confirm a new inbox sign-in.");
  const terminal = createInterface({
    input,
    terminal: true,
    historySize: 0,
    output: new Writable({
      write(_chunk, _encoding, done) {
        done();
      }
    })
  });
  const cancel = new AbortController();
  terminal.once("SIGINT", () => cancel.abort());
  // EOF must settle the question so setup can release its installation lock.
  terminal.once("close", () => cancel.abort());
  output.write("After inbox sign-in, type yes to check this installation. Enter to cancel > ");
  try {
    const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(600000)]);
    return (await terminal.question("", { signal })).trim() === "yes";
  } catch {
    return false;
  } finally {
    terminal.close();
    output.write("\n");
  }
}

export async function verifyInstallation(
  state,
  compose,
  log,
  { probe = siteProbe, confirm = confirmLogin, publicSite = false, resolver } = {}
) {
  const origin = "https://" + state.host;
  const agent = publicSite ? await publicSiteAgent(state.host, resolver) : false;
  const check = (path) => probe(new URL(path, origin), agent);
  let fix = "Check DNS from this machine, the certificate chain, the proxy Host header and /organizer.";
  try {
    if (publicSite) {
      log("[PASS] DNS returned public addresses for the configured hostname.");
      fix = "Check the public certificate, full chain, hostname and HTTPS proxy for /organizer.";
    }
    if ((await check("/organizer")) !== true) throw new Error();
    log("[PASS] The configured HTTPS hostname serves the organizer page.");
    fix = "Forward /api-proxy requests to the same loopback port. Check the API and its dependencies.";
    const health = await check("/api-proxy/health");
    if (!matchesAPI(state, health) || (await check("/api-proxy/ready"))?.status !== "ready")
      throw new Error();
    if (state.selfHost.pilot) {
      fix = "Check the pilot origin, Stripe test mode and mail settings with npm run setup -- pilot status.";
      if (!matchesPilot(state, await check("/api-proxy/api/pilot"))) throw new Error();
      fix = "Check the site route and enable the wallet on the published pilot website.";
      if (!pilotWalletEnabled(await check("/api-proxy/api/site"))) throw new Error();
      log("[PASS] The HTTPS proxy reached the configured ticket pilot with email and Stripe test mode.");
    } else log("[PASS] The HTTPS proxy reached a ready private free-event API.");
    fix = "Check access to the installation database and the original organizer account.";
    const query = (statement) => sql(compose, state.current, statement);
    const start = query("SELECT extract(epoch FROM clock_timestamp());");
    if (!/^\d{1,12}(\.\d{1,6})?$/.test(start)) throw new Error();
    if (publicSite)
      log("Use a second network such as mobile data with Wi-Fi off. Stop if the browser warns about HTTPS.");
    log(
      "Open " +
        origin +
        "/organizer in a new private window. Request a new code for the original organizer inbox."
    );
    log("Enter the code only in the browser. Confirm the studio opens and stay signed in.");
    if (publicSite)
      log("Only confirm if you received the email in a real inbox and signed in from the second network.");
    if (!(await confirm())) throw new SetupError("Inbox sign-in unconfirmed. Start again when ready.");
    // Filter inside PostgreSQL. Only a boolean leaves the database. Existing
    // logins, other administrators and passkey-only sign-ins cannot qualify.
    const mailbox = createHash("sha256")
      .update(state.selfHost.mail.ORGANIZER_EMAIL.toLowerCase())
      .digest("hex");
    const active = query(`SELECT EXISTS (
      SELECT 1 FROM identities i
      JOIN auth_sessions s ON s.identity_id=i.id
      JOIN auth_challenges c ON c.identity_id=i.id
      WHERE encode(sha256(convert_to(lower(i.email),'UTF8')),'hex')='${mailbox}'
        AND i.role='ORGANIZER_ADMIN' AND NOT i.is_banned
        AND c.kind='OTP' AND c.consumed_at IS NOT NULL AND c.created_at > to_timestamp(${start})
        AND c.access_revision=i.access_revision AND s.access_revision=i.access_revision
        AND s.created_at >= c.created_at AND s.revoked_at IS NULL AND s.expires_at>now());`);
    if (active !== "t")
      throw new SetupError(
        "No new organizer code sign-in on this installation. Check proxy routing, relay delivery and the original organizer inbox. Use a fresh private window."
      );
    log("[PASS] New organizer code sign-in confirmed on this installation.");
    if (publicSite) log("[PASS] Operator confirmed real inbox delivery and access from a second network.");
  } catch (error) {
    if (error instanceof SetupError) throw error;
    throw new SetupError(fix);
  } finally {
    if (agent) agent.destroy();
  }
}
