// Keep simulated outcomes and operator observations separate. A run has one
// timekeeper. No per-server clocks, raw answers or tenant identifiers enter the report.
export const checkpoints = [
  "preflight",
  "scannersRetired",
  "pauseStarted",
  "privateVerified",
  "rollbackStarted",
  "destinationReleased",
  "sourceVerified",
  "reverseVerified",
  "entryVerified"
];

export function recorder(mode, clock = () => performance.now()) {
  if (!["local-docker", "operator-attested"].includes(mode)) throw new Error("Unknown rehearsal.");
  const marks = {};
  let index = 0;
  return {
    confirm(step) {
      if (index >= checkpoints.length || step !== checkpoints[index])
        throw new Error("Unexpected rehearsal step.");
      const time = clock();
      if (!Number.isFinite(time) || time < 0 || (index && time < marks[checkpoints[index - 1]]))
        throw new Error("Invalid rehearsal clock.");
      marks[step] = time;
      index++;
    },
    report() {
      const elapsed = (from, to) => (marks[to] === undefined ? null : Math.round(marks[to] - marks[from]));
      const complete = index === checkpoints.length;
      return {
        mode,
        result: complete ? "passed" : "incomplete",
        nextCheck: checkpoints[index] ?? null,
        physicalScannersVerified: mode === "operator-attested" && complete,
        // Fixed two-ticket trial. Only publish counts for confirmed checks.
        counts: {
          retiredScanners: marks.scannersRetired === undefined ? null : 2,
          ticketsAtRecovery: marks.sourceVerified === undefined ? null : 2,
          admissionsAtRecovery: marks.sourceVerified === undefined ? null : 1,
          finalAdmissions: complete ? 2 : null
        },
        timingsMs: {
          pauseToPrivateVerification: elapsed("pauseStarted", "privateVerified"),
          rollbackToRelease: elapsed("rollbackStarted", "destinationReleased"),
          rollbackToVerifiedSource: elapsed("rollbackStarted", "sourceVerified"),
          pauseToVerifiedSource: elapsed("pauseStarted", "sourceVerified")
        }
      };
    }
  };
}
