import { ed25519 } from "@noble/curves/ed25519";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";
import type { FairPassPayload, RevocationListBundle } from "./types.js";

const TOKEN_PREFIX = "FP1";
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  const base64 = btoa(binary);
  return base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(input: string): Uint8Array {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export interface EventKeyPair {
  publicKeyHex: string;
  privateKeyHex: string;
}

export function generateEventKeyPair(): EventKeyPair {
  const privateKey = ed25519.utils.randomPrivateKey();
  const publicKey = ed25519.getPublicKey(privateKey);
  return {
    privateKeyHex: bytesToHex(privateKey),
    publicKeyHex: bytesToHex(publicKey)
  };
}

export function hashIdentityForGate(identityId: string, eventSalt: string): string {
  return bytesToHex(sha256(textEncoder.encode(`${eventSalt}:${identityId}`))).slice(0, 16);
}

export function isCredentialRevealed(
  eventStartsAt: Date,
  revealHoursBeforeStart: number,
  now: Date
): boolean {
  const revealAtMs = eventStartsAt.getTime() - revealHoursBeforeStart * 60 * 60 * 1000;
  return now.getTime() >= revealAtMs;
}

export interface IssueFairPassInput {
  ticketId: string;
  eventId: string;
  credentialVersion: number;
  ownerHash: string;
  ttlSeconds: number;
  nowUnixSec?: number;
  nonce?: string;
}

/**
 * Issues a short-lived Ed25519-signed Open FairPass credential token.
 * Designed so the web client never receives a permanent TOTP secret that scalpers
 * can extract and stream via third-party proxy sites (mitigating SecureMyPass-class bypasses).
 */
export function issueFairPassToken(
  input: IssueFairPassInput,
  eventPrivateKeyHex: string
): { token: string; payload: FairPassPayload } {
  const iat = input.nowUnixSec ?? Math.floor(Date.now() / 1000);
  const nonceBytes = ed25519.utils.randomPrivateKey().slice(0, 8);
  const payload: FairPassPayload = {
    v: 1,
    tid: input.ticketId,
    eid: input.eventId,
    cv: input.credentialVersion,
    oh: input.ownerHash,
    iat,
    exp: iat + input.ttlSeconds,
    nonce: input.nonce ?? bytesToHex(nonceBytes)
  };

  const canonicalBytes = textEncoder.encode(JSON.stringify(payload));
  const signature = ed25519.sign(canonicalBytes, hexToBytes(eventPrivateKeyHex));
  const token = `${TOKEN_PREFIX}.${toBase64Url(canonicalBytes)}.${toBase64Url(signature)}`;
  return { token, payload };
}

export type FairPassRejectionCode =
  | "MALFORMED_TOKEN"
  | "INVALID_SIGNATURE"
  | "EVENT_MISMATCH"
  | "TOKEN_EXPIRED"
  | "TOKEN_NOT_YET_VALID"
  | "TICKET_REVOKED"
  | "CREDENTIAL_VERSION_SUPERSEDED"
  | "DUPLICATE_SCAN";

export interface FairPassVerificationResult {
  valid: boolean;
  reasonCode?: FairPassRejectionCode;
  reasonMessage?: string;
  payload?: FairPassPayload;
}

export interface VerifyFairPassOfflineOptions {
  eventPublicKeyHex: string;
  expectedEventId: string;
  revocationList?: RevocationListBundle;
  scannedTicketIds?: ReadonlySet<string>;
  nowUnixSec?: number;
  clockSkewSec?: number;
}

/**
 * Pure offline verifier usable in venue gate scanners (Node.js or Browser PWA)
 * with zero internet connectivity required at check-in time.
 */
export function verifyFairPassOffline(
  token: string,
  options: VerifyFairPassOfflineOptions
): FairPassVerificationResult {
  const parts = token.trim().split(".");
  if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX) {
    return {
      valid: false,
      reasonCode: "MALFORMED_TOKEN",
      reasonMessage: "Token does not follow FP1.<payload>.<signature> format."
    };
  }

  let payloadBytes: Uint8Array;
  let signatureBytes: Uint8Array;
  let payload: FairPassPayload;

  try {
    payloadBytes = fromBase64Url(parts[1]!);
    signatureBytes = fromBase64Url(parts[2]!);
    const parsed = JSON.parse(textDecoder.decode(payloadBytes)) as FairPassPayload;
    if (
      parsed.v !== 1 ||
      typeof parsed.tid !== "string" ||
      typeof parsed.eid !== "string" ||
      typeof parsed.cv !== "number" ||
      typeof parsed.oh !== "string" ||
      typeof parsed.iat !== "number" ||
      typeof parsed.exp !== "number"
    ) {
      return {
        valid: false,
        reasonCode: "MALFORMED_TOKEN",
        reasonMessage: "Decoded FairPass payload is missing required fields."
      };
    }
    payload = parsed;
  } catch {
    return {
      valid: false,
      reasonCode: "MALFORMED_TOKEN",
      reasonMessage: "Failed to decode FairPass payload or signature."
    };
  }

  if (payload.eid !== options.expectedEventId) {
    return {
      valid: false,
      reasonCode: "EVENT_MISMATCH",
      reasonMessage: `Ticket belongs to event ${payload.eid}, expected ${options.expectedEventId}.`,
      payload
    };
  }

  let signatureValid = false;
  try {
    signatureValid = ed25519.verify(
      signatureBytes,
      payloadBytes,
      hexToBytes(options.eventPublicKeyHex)
    );
  } catch {
    signatureValid = false;
  }

  if (!signatureValid) {
    return {
      valid: false,
      reasonCode: "INVALID_SIGNATURE",
      reasonMessage: "Ed25519 signature verification failed.",
      payload
    };
  }

  const now = options.nowUnixSec ?? Math.floor(Date.now() / 1000);
  const skew = options.clockSkewSec ?? 15;

  if (now > payload.exp + skew) {
    return {
      valid: false,
      reasonCode: "TOKEN_EXPIRED",
      reasonMessage: "Dynamic FairPass token has expired; holder must refresh live pass.",
      payload
    };
  }

  if (now + skew < payload.iat) {
    return {
      valid: false,
      reasonCode: "TOKEN_NOT_YET_VALID",
      reasonMessage: "FairPass token timestamp is ahead of gate clock.",
      payload
    };
  }

  if (options.revocationList) {
    if (options.revocationList.revokedTicketIds.includes(payload.tid)) {
      return {
        valid: false,
        reasonCode: "TICKET_REVOKED",
        reasonMessage: "Ticket has been revoked, returned to pool, or transferred out.",
        payload
      };
    }
    const minVersion = options.revocationList.minValidVersionByTicketId[payload.tid];
    if (minVersion !== undefined && payload.cv < minVersion) {
      return {
        valid: false,
        reasonCode: "CREDENTIAL_VERSION_SUPERSEDED",
        reasonMessage: `Credential version ${payload.cv} was superseded by version ${minVersion}.`,
        payload
      };
    }
  }

  if (options.scannedTicketIds?.has(payload.tid)) {
    return {
      valid: false,
      reasonCode: "DUPLICATE_SCAN",
      reasonMessage: "Ticket has already been scanned at a venue gate.",
      payload
    };
  }

  return { valid: true, payload };
}

export interface GateCheckInReceipt {
  ticketId: string;
  eventId: string;
  gateId: string;
  checkedInAtUnixSec: number;
  ownerHash: string;
  signatureHex: string;
}

/**
 * Generates an indisputable signed attendance receipt at gate check-in for
 * payment chargeback / friendly-fraud representment evidence.
 */
export function createGateCheckInReceipt(
  input: Omit<GateCheckInReceipt, "signatureHex">,
  eventPrivateKeyHex: string
): GateCheckInReceipt {
  const canonical = textEncoder.encode(
    JSON.stringify({
      ticketId: input.ticketId,
      eventId: input.eventId,
      gateId: input.gateId,
      checkedInAtUnixSec: input.checkedInAtUnixSec,
      ownerHash: input.ownerHash
    })
  );
  const sig = ed25519.sign(canonical, hexToBytes(eventPrivateKeyHex));
  return {
    ...input,
    signatureHex: bytesToHex(sig)
  };
}
