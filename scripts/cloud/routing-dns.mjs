// Only preloaded into the two disposable Next processes. Keep the synthetic
// private zone local to the trial, including normal HTTPS hostname validation.
import dns from "node:dns";
import { ids } from "./fixture.mjs";

const lookup = dns.lookup;
dns.lookup = (name, options, callback) => {
  if (!["registry", ...ids].some(id => name === id + ".private.invalid"))
    return lookup(name, options, callback);
  const address = "127.0.0.1";
  if (typeof options === "function") callback = options;
  if (options?.all) return process.nextTick(callback, null, [{ address, family: 4 }]);
  process.nextTick(callback, null, address, 4);
};
