// Disposable setup tests only. The HTTPS relay is private to a single Docker network.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, readFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { createInterface } from "node:readline";

// Model the trusted TLS terminator's loopback hop to the web container.
export function siteRequest(port, path, data, cookie, hostname, headers = {}) {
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
          ...headers,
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

export async function portNumber() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  server.close();
  await once(server, "close");
  return port;
}

export function certificate(host, key, cert) {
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
      "/CN=" + host,
      "-addext",
      "subjectAltName=DNS:" + host,
      "-keyout",
      key,
      "-out",
      cert
    ],
    { stdio: "pipe" }
  );
  chmodSync(cert, 0o644);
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

export function startRelay({ name, image, project, docker, email, staffInbox, token, key, cert }) {
  const relay = spawn(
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
      project + "_default",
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
  return { relay, lines };
}

export function removeBuilds(project, docker) {
  assert.match(project, /^fairfirst-[a-f0-9]{24}$/);
  // Some Compose versions already untag the release images during down.
  for (const service of ["api", "web"]) {
    const repo = project + "-" + service;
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
