// External opt-in only. Credentials, checkout URL and endpoint stay private.
import { createInterface } from "node:readline/promises";
import { chromium } from "playwright";
import { publicTrial } from "./ticket-public.mjs";
import { ticketCredentials } from "./ticket-sandbox.mjs";

const args = process.argv.slice(2);
const controller = new AbortController();
const cancel = () => controller.abort();
const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15 * 60 * 1000)]);
let stage = "private terminal", browser, terminal;
try {
  if (args.length > 1 || (args.length && !["--checkout", "--dispute"].includes(args[0])) ||
      !process.stdin.isTTY || !process.stderr.isTTY) throw new Error();
  const scenario = args[0]?.slice(2) ?? "both";
  stage = "dedicated TICKET_TRIAL_ACCOUNT_ID and TICKET_TRIAL_TEST_KEY";
  ticketCredentials(process.env);
  const count = { both: 3, checkout: 1, dispute: 2 }[scenario];
  terminal = createInterface({ input: process.stdin, output: process.stderr, historySize: 0 });
  terminal.once("SIGINT", cancel);
  console.log("This opens a temporary public Cloudflare URL and registers a Stripe test webhook.");
  console.log("It creates " + count + " USD 1 sandbox payment(s)." +
    (scenario === "checkout" ? "" : " One test payment will be disputed."));
  stage = "operator confirmation";
  if (await terminal.question("Confirm the dedicated sandbox. Type TEST to proceed > ", { signal }) !== "TEST")
    throw new Error();
  terminal.close();
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  await publicTrial({
    env: process.env, signal, scenario,
    stage(label) {
      stage = label;
      console.log(label);
    },
    async visit(link) {
      // Do not pass the operator's credentials to the browser process.
      const env = {};
      for (const name of ["PATH", "HOME", "TMPDIR", "DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "SystemRoot"])
        if (process.env[name]) env[name] = process.env[name];
      browser = await chromium.launch({ headless: false, env });
      const page = await browser.newPage();
      await page.goto(link, { waitUntil: "domcontentloaded" });
      if (new URL(page.url()).origin !== "https://checkout.stripe.com") throw new Error();
      console.log("Complete one USD 1 payment with Stripe test data. Leave the page open for the return.");
    }
  });
  console.log("Public ticket trial passed (" + scenario + "). Temporary endpoint and tunnel removed.");
} catch {
  console.error("Public trial incomplete at " + stage + ". Inspect the sandbox before retrying.");
  process.exitCode = 1;
} finally {
  terminal?.close();
  await browser?.close().catch(() => {});
}
