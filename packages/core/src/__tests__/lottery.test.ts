import { describe, expect, it } from "vitest";
import { createLotteryCommitment, runVerifiableLotteryDraw } from "../index.js";

describe("Commit-Reveal Verifiable Fair Lottery", () => {
  it("produces deterministic, independently reproducible allocations and deduplicates identities", () => {
    const secret = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";
    const commitment = createLotteryCommitment(secret);
    const beacon = "drand-round-20261220";

    const entries = [
      { entryId: "ent_1", identityId: "id_1", requestedQuantity: 2 },
      { entryId: "ent_2", identityId: "id_2", requestedQuantity: 2 },
      { entryId: "ent_3", identityId: "id_3", requestedQuantity: 2 },
      { entryId: "ent_4", identityId: "id_4", requestedQuantity: 2 },
      // Duplicate identity attempt must be ignored
      { entryId: "ent_5_dup", identityId: "id_1", requestedQuantity: 5 }
    ];

    const proofA = runVerifiableLotteryDraw({
      secretSeedHex: secret,
      expectedCommitmentHash: commitment,
      publicBeacon: beacon,
      entries,
      totalCapacity: 4
    });

    const proofB = runVerifiableLotteryDraw({
      secretSeedHex: secret,
      expectedCommitmentHash: commitment,
      publicBeacon: beacon,
      entries: [...entries].reverse(),
      totalCapacity: 4
    });

    expect(proofA.totalEntries).toBe(4);
    expect(proofA.totalAllocatedSeats).toBe(4);
    expect(proofA.winners).toEqual(proofB.winners);
    expect(proofA.waitlistOrder).toEqual(proofB.waitlistOrder);
    expect(proofA.winners.length + proofA.waitlistOrder.length).toBe(4);
  });

  it("rejects draw if organizer attempts to swap the secret seed after commitment", () => {
    const commitment = createLotteryCommitment("original-seed");
    expect(() =>
      runVerifiableLotteryDraw({
        secretSeedHex: "rigged-seed",
        expectedCommitmentHash: commitment,
        publicBeacon: "beacon-1",
        entries: [],
        totalCapacity: 10
      })
    ).toThrow(/Commit-reveal mismatch/);
  });
});
