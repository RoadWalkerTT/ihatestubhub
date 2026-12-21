import { Resolver } from "node:dns/promises";
import { Agent } from "node:https";
import { BlockList, isIP } from "node:net";
import { rootCertificates } from "node:tls";
import { SetupError } from "./setup-recovery.mjs";

// The field trial needs globally routed addresses. Keep private installations
// on the existing verify command. Reject mixed private and public DNS answers.
const excluded = new BlockList();
for (const range of [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/3",
  "2001::/23",
  "2001:db8::/32",
  "2002::/16",
  "3fff::/20"
]) {
  const [address, prefix] = range.split("/");
  excluded.addSubnet(address, Number(prefix), isIP(address) === 4 ? "ipv4" : "ipv6");
}
const unicast = new BlockList();
unicast.addSubnet("2000::", 3, "ipv6");

export async function publicSiteAgent(host, resolver = new Resolver({ timeout: 3000, tries: 2 })) {
  if (
    isIP(host) ||
    !host.includes(".") ||
    /\.(localhost|local|invalid|test|example|internal|onion|arpa)$/.test(host)
  )
    throw new SetupError("Use a real DNS hostname for public verification. Use verify for private sites.");
  const failure = new SetupError(
    "Check the site's A and AAAA records. Use public addresses and allow time for DNS to update."
  );
  async function records(family) {
    try {
      const addresses = await resolver["resolve" + family](host);
      return addresses.map((address) => ({ address, family }));
    } catch (error) {
      if (error.code === "ENODATA") return [];
      throw failure;
    }
  }
  const addresses = (await Promise.all([records(4), records(6)])).flat();
  if (
    !addresses.length ||
    addresses.some(
      ({ address, family }) =>
        isIP(address) !== family ||
        (family === 6 && !unicast.check(address, "ipv6")) ||
        excluded.check(address, family === 6 ? "ipv6" : "ipv4")
    )
  )
    throw failure;

  // Keep TLS hostname verification and SNI. Do not resolve a second time via
  // the hosts file or accept a private CA from the operator's environment.
  return new Agent({
    ca: rootCertificates,
    keepAlive: false,
    autoSelectFamily: true,
    lookup(name, options, done) {
      if (name !== host) return done(new Error());
      const matches = addresses.filter(({ family }) => !options.family || options.family === family);
      if (!matches.length) return done(new Error());
      if (options.all) return done(null, matches);
      done(null, matches[0].address, matches[0].family);
    }
  });
}
