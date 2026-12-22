// Read only the shipped units. Never evaluate arbitrary commands, load a
// real operator's environment, or enable a host timer from a rehearsal.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import {
  existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execute = promisify(execFile);
const checkout = fileURLToPath(new URL("../", import.meta.url));
const name = "fairfirst-billing";
const directory = join(checkout, "deploy", "systemd");
const paths = ["service", "timer"].map(ext => join(directory, name + "." + ext));

function unit(text) {
  // This is an allowlist for these two small units, not a general unit parser.
  const settings = new Map();
  let section;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.startsWith("#")) continue;
    const header = /^\[([A-Za-z]+)\]$/.exec(line);
    if (header) {
      section = header[1];
      continue;
    }
    const pair = /^([A-Za-z]+)=(.+)$/.exec(line);
    if (!pair || !section || line.endsWith("\\")) throw new Error("Unexpected unit syntax.");
    const key = section + "." + pair[1];
    if (settings.has(key)) throw new Error("Duplicate billing unit directive.");
    settings.set(key, pair[2]);
  }
  if (!settings.delete("Unit.Description")) throw new Error("Missing billing unit description.");
  return Object.fromEntries(settings);
}

export function checkBillingUnits(serviceText, timerText) {
  const service = unit(serviceText), timer = unit(timerText);
  assert.deepEqual(service, {
    "Service.Type": "oneshot",
    "Service.WorkingDirectory": "%h/ihatestubhub",
    "Service.EnvironmentFile": "%h/.config/fairfirst/operator.env",
    "Service.ExecStart": "/usr/bin/node scripts/company-admin.mjs billing-run",
    "Service.UMask": "0077",
    "Service.NoNewPrivileges": "yes"
  });
  assert.deepEqual(timer, {
    "Timer.OnCalendar": "*-*-* 00:10:00 UTC",
    "Timer.Persistent": "true",
    "Install.WantedBy": "timers.target"
  });
  return { service, calendar: timer["Timer.OnCalendar"] };
}

function verifyLinux(root, units, calendar) {
  // systemd-analyze parses files and dates offline, including in containers
  // without a system manager. No systemctl, installation or clock changes.
  const env = {
    HOME: root, XDG_RUNTIME_DIR: root, PATH: "/usr/bin:/bin", LC_ALL: "C",
    SYSTEMD_COLORS: "0", SYSTEMD_PAGER: "cat", TZ: "UTC"
  };
  const analyze = (...args) => execFileSync("systemd-analyze", args, {
    cwd: root, env, timeout: 15000, encoding: "utf8", stdio: "pipe"
  });
  analyze("--user", "--man=no", "--recursive-errors=no", "verify", ...units);
  const times = analyze("calendar", "--base-time=2028-02-28 00:10:01 UTC", "--iterations=2", calendar);
  assert.match(times, /2028-02-29 00:10:00 UTC/);
  assert.match(times, /2028-03-01 00:10:00 UTC/);
}

export function prepareTimer({ root, state, registry, cert }) {
  const [source, schedule] = paths.map(path => readFileSync(path, "utf8"));
  const { service, calendar } = checkBillingUnits(source, schedule);
  const [binary, ...args] = service["Service.ExecStart"].split(" ");
  const original = existsSync(binary) && realpathSync(binary) === realpathSync(process.execPath);
  const executable = original ? binary : process.execPath;
  const install = join(root, ".config", "systemd", "user");
  const expand = key => service["Service." + key].replace("%h", root);
  const cwd = expand("WorkingDirectory");
  const file = expand("EnvironmentFile");
  mkdirSync(install, { recursive: true, mode: 0o700 });
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  symlinkSync(checkout, cwd, "dir");
  const units = paths.map(path => join(install, path.slice(directory.length + 1)));
  // Follow the documented installation step when Node lives elsewhere.
  const installed = original ? source : source.replace(binary, () => JSON.stringify(executable));
  writeFileSync(units[0], installed, { mode: 0o600, flag: "wx" });
  writeFileSync(units[1], schedule, { mode: 0o600, flag: "wx" });
  if (process.platform === "linux") verifyLinux(root, units, calendar);

  const expected = { COMPANY_STATE_DIR: state, COMPANY_ROUTES_FILE: registry };
  const lines = Object.entries(expected).map(([key, value]) => key + "=" + JSON.stringify(value));
  writeFileSync(file, lines.join("\n") + "\n", { mode: 0o600, flag: "wx" });
  const details = {
    unitCheck: process.platform === "linux" ? "systemd-analyze" : "portable",
    executable: original ? "unit" : "adjusted",
    launches: 0
  };

  return {
    details,
    launch() {
      const info = lstatSync(file);
      assert.ok(info.isFile() && (info.mode & 0o777) === 0o600);
      const values = readFileSync(file, "utf8").trimEnd().split("\n");
      const env = Object.fromEntries(values.map(line => {
        const index = line.indexOf("=");
        return [line.slice(0, index), JSON.parse(line.slice(index + 1))];
      }));
      assert.deepEqual(values, lines);
      assert.deepEqual(env, expected);
      const previous = process.umask(parseInt(service["Service.UMask"], 8));
      try {
        details.launches++;
        return execute(executable, args, {
          cwd, env: { ...env, HOME: root, NODE_EXTRA_CA_CERTS: cert }, timeout: 20000
        });
      } finally {
        process.umask(previous);
      }
    }
  };
}
