// A private TLS terminator for the install trial. No DNS changes, trust-store
// changes, published Docker ports or outbound mail are needed.
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { request as forward } from "node:http";
import { Agent, createServer, request } from "node:https";
import { join } from "node:path";
import { certificate } from "./install-fixture.mjs";

export async function trialProxy(dir, host, port) {
  const key = join(dir, "web.key"),
    cert = join(dir, "web.pem");
  certificate(host, key, cert);
  const ca = readFileSync(cert);
  const server = createServer({ key: readFileSync(key), cert: ca }, (req, res) => {
    const upstream = forward(
      {
        host: "127.0.0.1",
        port,
        path: req.url,
        method: req.method,
        agent: false,
        headers: { ...req.headers, host: req.headers.host.split(":")[0] }
      },
      (response) => {
        res.writeHead(response.statusCode, response.headers);
        response.pipe(res);
      }
    );
    upstream.on("error", () => res.writeHead(502).end());
    req.pipe(upstream);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const httpsPort = server.address().port;
  const agent = new Agent({
    ca,
    keepAlive: false,
    family: 4,
    lookup: (_name, _opts, done) => done(null, "127.0.0.1", 4)
  });
  const url = new URL("https://" + host + ":" + httpsPort);
  const site = (path, data, cookie, hostname = host, servername = host) =>
    new Promise((resolve, reject) => {
      const req = request(
        new URL(path, url),
        {
          agent,
          servername,
          method: data ? "POST" : "GET",
          signal: AbortSignal.timeout(12000),
          headers: {
            host: hostname,
            ...(cookie && { cookie }),
            ...(data && {
              origin: "https://" + host,
              "content-type": "application/json"
            })
          }
        },
        (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (chunk) => (body += chunk));
          res.on("error", reject);
          res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
        }
      );
      req.on("error", reject);
      req.end(data && JSON.stringify(data));
    });
  return {
    site,
    probe: (get, target) => {
      assert.equal(target.hostname, host);
      target.port = String(httpsPort);
      return get(target, agent);
    },
    async close() {
      agent.destroy();
      await new Promise((resolve) => server.close(resolve));
    }
  };
}

export async function signIn(site, lines, email) {
  const path = "/api-proxy/api/auth/otp/";
  const challenge = await site(path + "request", { email });
  assert.equal(challenge.status, 201);
  const data = JSON.parse(challenge.body);
  assert.deepEqual(Object.keys(data).sort(), ["challengeId", "expiresAt"]);
  const code = (await lines.next()).value;
  assert.ok(/^\d{6}$/.test(code));
  const login = await site(path + "verify", { challengeId: data.challengeId, code });
  assert.equal(login.status, 200);
  assert.equal(JSON.parse(login.body).identity.role, "ORGANIZER_ADMIN");
  const header = login.headers["set-cookie"][0];
  assert.ok(header.includes("Secure") && header.includes("HttpOnly") && header.includes("SameSite=Lax"));
  return header.split(";")[0];
}
