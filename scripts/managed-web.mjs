// Run the shared web process on the same host as the loopback company APIs.
// Keep operator and tenant configuration out of the child environment.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { parseManagedRegistry } from "@ihatestubhub/core";
import { loopbackOrigin } from "./company-stack.mjs";

export function webOptions(env) {
  const file = env.COMPANY_ROUTES_FILE;
  if (!file || !isAbsolute(file) || env.COMPANY_ROUTES_JSON?.trim() || env.NEXT_PUBLIC_API_BASE_URL?.trim())
    throw new Error(
      "Use only COMPANY_ROUTES_FILE with an absolute registry path and a same-origin web build."
    );
  const port = env.MANAGED_WEB_PORT ?? "3000";
  const origin = loopbackOrigin(port);
  try {
    const registry = parseManagedRegistry(readFileSync(file, "utf8"));
    if (registry.companies.some((entry) => entry.api === origin)) throw new Error();
  } catch {
    throw new Error("Check registry access, format and port conflicts before starting the managed website.");
  }
  return {
    args: ["node_modules/next/dist/bin/next", "start", "apps/web", "-H", "127.0.0.1", "-p", port],
    env: {
      PATH: env.PATH,
      NODE_ENV: "production",
      NEXT_TELEMETRY_DISABLED: "1",
      COMPANY_ROUTES_FILE: file,
      COMPANY_ROUTES_JSON: "",
      NEXT_PUBLIC_API_BASE_URL: "",
      API_INTERNAL_URL: "",
      SITE_CONFIG_JSON: ""
    }
  };
}

export function startManagedWeb(env, stdio = "inherit") {
  const options = webOptions(env);
  return spawn(process.execPath, options.args, { env: options.env, stdio });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 2)
      throw new Error("Set MANAGED_WEB_PORT in the environment. No arguments expected.");
    const child = startManagedWeb(process.env);
    for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => child.kill(signal));
    child.once("error", () => {
      console.error("Unable to start the shared website. Run npm run build and check the local web port.");
      process.exitCode = 1;
    });
    child.once("exit", (code) => {
      process.exitCode = code ?? 1;
    });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
