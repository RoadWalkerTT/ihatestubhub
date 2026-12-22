import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { createServer as createSecureServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";

const host = "127.0.0.1";

// Terminate TLS on loopback in front of the actual Next.js proxy. The browser
// must carry the production Secure cookie across both hosted checkout returns.
export function httpsSite(upstreamPort = 3431) {
  const dir = mkdtempSync(join(tmpdir(), "ticket-rehearsal-"));
  try {
    const key = join(dir, "key.pem");
    const cert = join(dir, "cert.pem");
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
        "subjectAltName=IP:" + host,
        "-keyout",
        key,
        "-out",
        cert
      ],
      { stdio: "pipe" }
    );
    return createSecureServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
      const upstream = request(
        { hostname: host, port: upstreamPort, method: req.method, path: req.url, headers: req.headers },
        (response) => {
          res.writeHead(response.statusCode!, response.headers);
          response.pipe(res);
        }
      );
      upstream.on("error", () => res.destroy());
      req.pipe(upstream);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
