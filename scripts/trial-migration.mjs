import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { pathToFileURL } from "node:url";
import { checkpoints, recorder } from "./migration-trial.mjs";

const usage = [
  "npm run trial:migration -- local   Run disposable Docker projects and simulated scanners.",
  "npm run trial:migration -- field   Time an operator-led trial without connecting to either server.",
  "Read docs/FIELD_REHEARSAL.md first. Do not enter identifiers, codes or credentials."
].join("\n");

// Field answers are attestations. This process never connects to the servers,
// changes a route, handles a pass or runs an operator command.
const prompts = {
  preflight:
    "Two independent test servers, two physical scanners, synthetic data, backups, trusted transport, host keys, HTTPS and mail verified? Only the original site is reachable?",
  scannersRetired:
    "Both scanners read the same pass offline, synchronized one admission, resolved the duplicate and retired? Two tickets, one signed admission and zero queued scans?",
  pauseStarted: "Start the interruption clock now, immediately before pausing traffic?",
  privateVerified:
    "Both public routes closed, source stopped and encrypted copy activated privately? Original tickets and signed admission match?",
  rollbackStarted: "Start rollback timing now, immediately before stopping the destination?",
  destinationReleased: "Destination stopped, prior selection restored and release issued by move-rollback?",
  sourceVerified:
    "Only the source serves HTTPS again? Tickets and original receipt match, old sessions are closed and fresh organizer sign-in works?",
  reverseVerified:
    "On a separate test fixture, reverse move committed with the managed source closed? Only the guided site serves traffic and its original admission matches?",
  entryVerified:
    "Both physical scanners re-enrolled and tested? Second ticket admitted once, retry and duplicate checked, two admissions total and queues reconciled?"
};

export async function fieldTrial(ask, clock) {
  const trial = recorder("operator-attested", clock);
  for (const step of checkpoints) {
    try {
      const answer = await ask(prompts[step]);
      if (answer !== "yes") break;
      trial.confirm(step);
    } catch {
      // EOF, interruption and clock failures cannot complete a checkpoint.
      break;
    }
  }
  return trial.report();
}

async function main(args) {
  if (!args.length || (args.length === 1 && args[0] === "--help")) {
    console.log(usage);
    return;
  }
  if (args.length === 1 && args[0] === "local") {
    await import("./test-setup.mjs");
    return;
  }
  if (args.length !== 1 || args[0] !== "field" || !process.stdin.isTTY || !process.stderr.isTTY) {
    console.error(usage + "\nField mode requires an interactive terminal.");
    process.exitCode = 2;
    return;
  }
  console.error("Field trial · operator attestations only. Follow docs/FIELD_REHEARSAL.md.");
  console.error("Type yes to confirm each check. Input is hidden. Anything else ends the trial.");
  const rl = createInterface({
    input: process.stdin,
    terminal: true,
    historySize: 0,
    output: new Writable({
      write(_data, _encoding, done) {
        done();
      }
    })
  });
  const cancel = new AbortController();
  const stop = () => cancel.abort();
  rl.once("SIGINT", stop);
  rl.once("close", stop);
  try {
    const report = await fieldTrial(async (question) => {
      console.error("\n" + question);
      return rl.question("", { signal: cancel.signal });
    });
    console.log("Migration trial " + JSON.stringify(report));
    if (report.result !== "passed") {
      console.error(
        "Incomplete. Confirm routing with the operator before continuing. The timer changes no services."
      );
      process.exitCode = 1;
    }
  } finally {
    rl.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main(process.argv.slice(2)).catch(() => {
    console.error(
      "Rehearsal interrupted. Check prerequisites and the last completed step. No pass recorded."
    );
    process.exitCode = 1;
  });
}
