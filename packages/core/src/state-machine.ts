import type { TicketStatus } from "./types.js";

const ALLOWED_TRANSITIONS: Record<TicketStatus, readonly TicketStatus[]> = {
  RESERVED: ["ACTIVE", "EXPIRED", "REVOKED"],
  ACTIVE: ["LISTED_IN_POOL", "TRANSFER_PENDING", "CHECKED_IN", "REVOKED"],
  LISTED_IN_POOL: ["ACTIVE", "MATCHING_LOCKED", "REVOKED"],
  MATCHING_LOCKED: ["LISTED_IN_POOL", "TRANSFERRED_OUT", "REVOKED"],
  TRANSFER_PENDING: ["ACTIVE", "TRANSFERRED_OUT", "REVOKED"],
  TRANSFERRED_OUT: [],
  CHECKED_IN: [],
  REVOKED: [],
  EXPIRED: []
};

export function canTransitionTicketStatus(from: TicketStatus, to: TicketStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function assertValidTicketTransition(from: TicketStatus, to: TicketStatus): void {
  if (!canTransitionTicketStatus(from, to)) {
    throw new Error(`Invalid ticket state transition: ${from} -> ${to}`);
  }
}

export function isTerminalTicketStatus(status: TicketStatus): boolean {
  return ALLOWED_TRANSITIONS[status].length === 0;
}
