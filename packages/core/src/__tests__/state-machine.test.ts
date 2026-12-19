import { describe, expect, it } from "vitest";
import { assertValidTicketTransition, canTransitionTicketStatus } from "../index.js";

describe("Ticket State Machine", () => {
  it("allows valid lifecycle transitions for fair exchange and gate check-in", () => {
    expect(canTransitionTicketStatus("RESERVED", "ACTIVE")).toBe(true);
    expect(canTransitionTicketStatus("ACTIVE", "LISTED_IN_POOL")).toBe(true);
    expect(canTransitionTicketStatus("LISTED_IN_POOL", "ACTIVE")).toBe(true);
    expect(canTransitionTicketStatus("LISTED_IN_POOL", "MATCHING_LOCKED")).toBe(true);
    expect(canTransitionTicketStatus("MATCHING_LOCKED", "TRANSFERRED_OUT")).toBe(true);
    expect(canTransitionTicketStatus("ACTIVE", "CHECKED_IN")).toBe(true);
  });

  it("blocks illegal transitions from terminal states and bypass paths", () => {
    expect(() => assertValidTicketTransition("CHECKED_IN", "LISTED_IN_POOL")).toThrow(
      /Invalid ticket state transition/
    );
    expect(() => assertValidTicketTransition("TRANSFERRED_OUT", "ACTIVE")).toThrow(
      /Invalid ticket state transition/
    );
    expect(() => assertValidTicketTransition("REVOKED", "CHECKED_IN")).toThrow(
      /Invalid ticket state transition/
    );
    expect(() => assertValidTicketTransition("LISTED_IN_POOL", "CHECKED_IN")).toThrow(
      /Invalid ticket state transition/
    );
  });
});
