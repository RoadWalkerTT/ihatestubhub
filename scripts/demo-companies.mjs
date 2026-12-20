// Disposable two-company installation. Keep the API servers on loopback,
// choose free API ports and never inherit operator credentials or storage.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const port = Number(process.argv[2] ?? 3450);
const host = "127.0.0.1";
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid demo port.");
const children = new Set();
let stopping = false;
function close(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) child.kill("SIGTERM");
}
process.once("SIGTERM", () => close(0));
process.once("SIGINT", () => close(0));
function start(args, env) {
  const child = spawn(process.execPath, args, {
    env: { PATH: process.env.PATH, ...env },
    stdio: ["ignore", "pipe", "inherit"]
  });
  children.add(child);
  child.once("exit", (code) => {
    children.delete(child);
    if (!stopping) close(code || 1);
  });
  child.on("error", () => close(1));
  return child;
}

function company(id, domain, site, theme) {
  const child = start(["apps/api/dist/index.js"], {
    NODE_ENV: "test",
    HOST: host,
    PORT: "0",
    COMPANY_ID: id,
    PAYMENT_PROVIDER: "mock",
    DEMO_SANDBOX_MODE: "true",
    SEED_DEMO_DATA: "true",
    SITE_CONFIG_JSON: JSON.stringify({ site, theme })
  });
  return new Promise((resolve, reject) => {
    child.once("exit", () => reject(new Error("Company API stopped.")));
    createInterface({ input: child.stdout }).on("line", (line) => {
      const address = line.match(/listening on (http:\/\/127\.0\.0\.1:\d+)/);
      if (address) resolve({ id, host: domain, api: address[1] });
    });
  });
}

try {
  const companies = await Promise.all([
    company(
      "harbor",
      host,
      { title: "Harbor Hall", currency: "USD" },
      { primary: "#144F54", accent: "#FDCB68" }
    ),
    company(
      "orchard",
      "localhost",
      { title: "Orchard Theatre", currency: "GBP" },
      { primary: "#522B57", accent: "#FFB8A1" }
    )
  ]);
  const web = start(
    ["node_modules/next/dist/bin/next", "start", "apps/web", "-H", host, "-p", String(port)],
    {
      NODE_ENV: "production",
      NEXT_TELEMETRY_DISABLED: "1",
      COMPANY_ROUTES_JSON: JSON.stringify(companies),
      NEXT_PUBLIC_API_BASE_URL: "",
      API_INTERNAL_URL: "",
      SITE_CONFIG_JSON: ""
    }
  );
  web.stdout.pipe(process.stdout);
  for (const entry of companies) console.log(`${entry.id} → http://${entry.host}:${port}/organizer`);
} catch {
  if (!stopping) console.error("Unable to start the disposable company APIs. Run npm run build first.");
  close(1);
}
