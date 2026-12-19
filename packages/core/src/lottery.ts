import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";

const textEncoder = new TextEncoder();

export interface LotteryEntryCandidate {
  entryId: string;
  identityId: string;
  requestedQuantity: number;
}

export interface LotteryAllocation {
  entryId: string;
  identityId: string;
  allocatedQuantity: number;
  rank: number;
}

export interface LotteryDrawProof {
  commitmentHash: string;
  secretSeedHex: string;
  publicBeacon: string;
  totalEntries: number;
  totalAllocatedSeats: number;
  winners: LotteryAllocation[];
  waitlistOrder: LotteryEntryCandidate[];
}

export function createLotteryCommitment(secretSeedHex: string): string {
  return bytesToHex(sha256(textEncoder.encode(secretSeedHex)));
}

function deriveUint32(seedMaterial: string, counter: number): number {
  const digest = sha256(textEncoder.encode(`${seedMaterial}:${counter}`));
  return (
    ((digest[0]! << 24) |
      (digest[1]! << 16) |
      (digest[2]! << 8) |
      digest[3]!) >>>
    0
  );
}

/**
 * Commit-Reveal deterministic fair lottery draw.
 * Eliminates FCFS bot speed advantage and allows any fan or auditor to independently
 * reproduce the exact winner and waitlist ordering once secretSeedHex is revealed.
 */
export function runVerifiableLotteryDraw(input: {
  secretSeedHex: string;
  expectedCommitmentHash: string;
  publicBeacon: string;
  entries: LotteryEntryCandidate[];
  totalCapacity: number;
}): LotteryDrawProof {
  const actualCommitment = createLotteryCommitment(input.secretSeedHex);
  if (actualCommitment !== input.expectedCommitmentHash) {
    throw new Error("Commit-reveal mismatch: secretSeedHex does not match published commitment.");
  }

  if (!Number.isInteger(input.totalCapacity) || input.totalCapacity < 0) {
    throw new Error("totalCapacity must be a non-negative integer.");
  }

  // Deduplicate by identityId defensively (DB also enforces UNIQUE(event_id, identity_id))
  const seenIdentities = new Set<string>();
  const uniqueCanonicalEntries = [...input.entries]
    .sort((a, b) => a.entryId.localeCompare(b.entryId))
    .filter((entry) => {
      if (seenIdentities.has(entry.identityId)) return false;
      seenIdentities.add(entry.identityId);
      return entry.requestedQuantity > 0;
    });

  // Deterministic Fisher-Yates shuffle seeded by SHA-256(secretSeedHex:publicBeacon)
  const shuffled = [...uniqueCanonicalEntries];
  const seedMaterial = `${input.secretSeedHex}:${input.publicBeacon}`;
  let counter = 0;

  for (let i = shuffled.length - 1; i > 0; i--) {
    const rand = deriveUint32(seedMaterial, counter++);
    const j = rand % (i + 1);
    const tmp = shuffled[i]!;
    shuffled[i] = shuffled[j]!;
    shuffled[j] = tmp;
  }

  let remaining = input.totalCapacity;
  const winners: LotteryAllocation[] = [];
  const waitlistOrder: LotteryEntryCandidate[] = [];

  for (const entry of shuffled) {
    if (remaining >= entry.requestedQuantity) {
      remaining -= entry.requestedQuantity;
      winners.push({
        entryId: entry.entryId,
        identityId: entry.identityId,
        allocatedQuantity: entry.requestedQuantity,
        rank: winners.length + 1
      });
    } else if (remaining > 0) {
      // Partial allocation if fewer seats remain than requested
      winners.push({
        entryId: entry.entryId,
        identityId: entry.identityId,
        allocatedQuantity: remaining,
        rank: winners.length + 1
      });
      remaining = 0;
    } else {
      waitlistOrder.push(entry);
    }
  }

  return {
    commitmentHash: actualCommitment,
    secretSeedHex: input.secretSeedHex,
    publicBeacon: input.publicBeacon,
    totalEntries: uniqueCanonicalEntries.length,
    totalAllocatedSeats: input.totalCapacity - remaining,
    winners,
    waitlistOrder
  };
}
