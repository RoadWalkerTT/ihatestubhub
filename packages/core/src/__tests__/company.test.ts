import { describe, expect, it } from "vitest";
import { companyId, companyUpstream, parseCompanyRoutes, sessionCookieName } from "../company.js";

const first = { id: "alpha", host: "alpha.example.invalid", api: "http://api-a:4000" };
const second = { id: "beta", host: "beta.example.invalid", api: "https://api-b.example.invalid" };
describe("company registry", () => {
  it("matches configured hosts exactly and never routes by port or a partial domain", () => {
    const routes = parseCompanyRoutes(JSON.stringify([first, second]));
    expect(companyUpstream(routes, "ALPHA.example.invalid:443")).toEqual({
      company: first.id,
      base: first.api + "/companies/alpha"
    });
    expect(companyUpstream(routes, second.host)?.base).toBe(second.api + "/companies/beta");
    for (const value of [
      null,
      "",
      first.host + ".",
      first.host + ":70000",
      "x." + first.host,
      first.host + "," + second.host,
      "constructor",
      "unknown.invalid"
    ])
      expect(companyUpstream(routes, value)).toBeUndefined();
    expect(sessionCookieName()).toBe("fth_session");
    expect(sessionCookieName("alpha")).not.toBe(sessionCookieName("beta"));
    expect(() => companyId("ALPHA")).toThrow(/COMPANY_ID/);
  });
  it("rejects duplicate and malformed mappings without printing their values", () => {
    for (const invalid of [
      "{",
      "[]",
      "null",
      ...[
        { ...second, id: first.id },
        { ...second, host: first.host },
        { ...second, api: first.api },
        { ...second, id: "../beta" },
        { ...second, host: "*.example.invalid" },
        { ...second, host: "beta:80" },
        { ...second, api: second.api + "/path" },
        { ...second, api: "https://user@invalid.example" },
        { ...second, api: "http://api-b?key=value" },
        { ...second, api: "file:///tmp/file" },
        { ...second, extra: "invalid" }
      ].map((value) => JSON.stringify([first, value]))
    ]) {
      expect(() => parseCompanyRoutes(invalid)).toThrow(
        "Invalid COMPANY_ROUTES_JSON. Check each company ID, hostname and API origin."
      );
    }
  });
});
