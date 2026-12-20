import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

const file = resolve("test-results/companies.local.json");
const host = "hall.example.invalid";
const api = "http://127.0.0.1:4426";
const origin = "http://127.0.0.1:3426";
const cli = (...args: string[]) =>
  execFileSync(process.execPath, ["scripts/company-admin.mjs", ...args], {
    env: { COMPANY_ROUTES_FILE: file },
    encoding: "utf8"
  });

test("a live registry blocks pending, suspended, expired and invalid sites without falling back", async ({
  request
}) => {
  const get = (path: string, domain = host) => request.get(origin + path, { headers: { host: domain } });
  const routes = [
    "/",
    "/organizer",
    "/staff",
    "/api-proxy/api/events",
    "/api-proxy/api/organizer/members",
    "/embed",
    "/embed/v1/events"
  ];
  async function blocked(status: number) {
    for (const path of routes) {
      const response = await get(path);
      expect(response.status(), path).toBe(status);
      expect(response.headers()["cache-control"]).toContain("no-store");
      expect(await response.text()).not.toContain(api);
    }
  }
  try {
    await blocked(503);
    cli("init");
    cli("register", "hall", host, api);
    const pending = JSON.parse(readFileSync(file, "utf8"));
    await blocked(421);
    const verifiedAt = Date.now() - 60000;
    const active = { ...pending.companies[0], status: "active", verifiedAt, expiresAt: Date.now() + 3600000 };
    const second = {
      ...active,
      id: "other",
      host: "other.example.invalid",
      api: "http://127.0.0.1:4427",
      challenge: randomBytes(24).toString("hex")
    };
    const write = (entry: object) =>
      writeFileSync(file, JSON.stringify({ version: 1, companies: [entry, second] }));
    write(active);
    expect((await get("/organizer")).status()).toBe(200);
    expect((await get("/api-proxy/api/events")).status()).toBe(200);
    expect((await get("/api-proxy/api/organizer/members")).status()).toBe(401);
    expect((await get("/", "unknown.example.invalid")).status()).toBe(421);
    cli("suspend", "hall");
    await blocked(421);
    expect((await get("/api-proxy/ready", second.host)).status()).toBe(200);
    write({ ...active, expiresAt: Date.now() - 100 });
    await blocked(421);
    writeFileSync(file, "{");
    await blocked(503);
    write(active);
    expect((await get("/api-proxy/ready")).status()).toBe(200);
  } finally {
    rmSync(file, { force: true });
  }
});
