import { describe, expect, it } from "vitest";
import {
  createGateCheckInReceipt,
  generateEventKeyPair,
  hashIdentityForGate,
  isCredentialRevealed,
  issueFairPassToken,
  verifyFairPassOffline
} from "../index.js";

describe("Open FairPass Ed25519 Offline Verification Protocol", () => {
  it("enforces delayed reveal window before event start", () => {
    const startsAt = new Date("2026-12-25T19:00:00Z");
    const fiveHoursBefore = new Date("2026-12-25T14:00:00Z");
    const threeHoursBefore = new Date("2026-12-25T16:00:00Z");

    expect(isCredentialRevealed(startsAt, 4, fiveHoursBefore)).toBe(false);
    expect(isCredentialRevealed(startsAt, 4, threeHoursBefore)).toBe(true);
  });

  it("issues and verifies signed FairPass tokens completely offline", () => {
    const keys = generateEventKeyPair();
    const now = 1797724800;
    const ownerHash = hashIdentityForGate("ident_fan_1", "evt_banana_1");

    const { token } = issueFairPassToken(
      {
        ticketId: "tkt_001",
        eventId: "evt_banana_1",
        credentialVersion: 1,
        ownerHash,
        ttlSeconds: 300,
        nowUnixSec: now
      },
      keys.privateKeyHex
    );

    const verified = verifyFairPassOffline(token, {
      eventPublicKeyHex: keys.publicKeyHex,
      expectedEventId: "evt_banana_1",
      nowUnixSec: now + 30
    });
    expect(verified.valid).toBe(true);
    expect(verified.payload?.tid).toBe("tkt_001");
  });

  it("rejects tampered tokens, expired screenshots, revoked tickets, superseded versions, and duplicate scans", () => {
    const keys = generateEventKeyPair();
    const now = 1797724800;

    const { token } = issueFairPassToken(
      {
        ticketId: "tkt_002",
        eventId: "evt_banana_1",
        credentialVersion: 1,
        ownerHash: "abc12345",
        ttlSeconds: 120,
        nowUnixSec: now
      },
      keys.privateKeyHex
    );

    // Tampered payload
    const parts = token.split(".");
    const tampered = `${parts[0]}.${parts[1]}x.${parts[2]}`;
    expect(
      verifyFairPassOffline(tampered, {
        eventPublicKeyHex: keys.publicKeyHex,
        expectedEventId: "evt_banana_1",
        nowUnixSec: now + 10
      }).valid
    ).toBe(false);

    // Expired screenshot after TTL + skew
    const expired = verifyFairPassOffline(token, {
      eventPublicKeyHex: keys.publicKeyHex,
      expectedEventId: "evt_banana_1",
      nowUnixSec: now + 200
    });
    expect(expired.valid).toBe(false);
    expect(expired.reasonCode).toBe("TOKEN_EXPIRED");

    // Ticket revoked / transferred out in CRL
    const revoked = verifyFairPassOffline(token, {
      eventPublicKeyHex: keys.publicKeyHex,
      expectedEventId: "evt_banana_1",
      nowUnixSec: now + 10,
      revocationList: {
        eventId: "evt_banana_1",
        generatedAtUnixSec: now,
        revokedTicketIds: ["tkt_002"],
        minValidVersionByTicketId: {}
      }
    });
    expect(revoked.valid).toBe(false);
    expect(revoked.reasonCode).toBe("TICKET_REVOKED");

    // Superseded version (e.g. seller listed then reclaimed -> cv incremented to 2)
    const superseded = verifyFairPassOffline(token, {
      eventPublicKeyHex: keys.publicKeyHex,
      expectedEventId: "evt_banana_1",
      nowUnixSec: now + 10,
      revocationList: {
        eventId: "evt_banana_1",
        generatedAtUnixSec: now,
        revokedTicketIds: [],
        minValidVersionByTicketId: { tkt_002: 2 }
      }
    });
    expect(superseded.valid).toBe(false);
    expect(superseded.reasonCode).toBe("CREDENTIAL_VERSION_SUPERSEDED");

    // Duplicate gate scan (pass-back attempt)
    const dup = verifyFairPassOffline(token, {
      eventPublicKeyHex: keys.publicKeyHex,
      expectedEventId: "evt_banana_1",
      nowUnixSec: now + 10,
      scannedTicketIds: new Set(["tkt_002"])
    });
    expect(dup.valid).toBe(false);
    expect(dup.reasonCode).toBe("DUPLICATE_SCAN");

    // Signed check-in receipt for chargeback representment
    const receipt = createGateCheckInReceipt(
      {
        ticketId: "tkt_002",
        eventId: "evt_banana_1",
        gateId: "GATE-A1",
        checkedInAtUnixSec: now + 10,
        ownerHash: "abc12345"
      },
      keys.privateKeyHex
    );
    expect(receipt.signatureHex).toHaveLength(128);
  });
});
