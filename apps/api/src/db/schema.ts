import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type { PolicyConfig } from "@ihatestubhub/core";

export const identities = pgTable("identities", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  displayName: text("display_name").notNull(),
  role: text("role").notNull().default("FAN"),
  phoneHash: text("phone_hash").notNull().unique(),
  identityDedupHash: text("identity_dedup_hash").notNull().unique(),
  verificationLevel: text("verification_level").notNull(),
  passkeyRegistered: boolean("passkey_registered").notNull().default(false),
  passkeyPublicKeyHex: text("passkey_public_key_hex"),
  storeCreditCents: integer("store_credit_cents").notNull().default(0),
  riskScore: integer("risk_score").notNull().default(0),
  isBanned: boolean("is_banned").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

export const authChallenges = pgTable("auth_challenges", {
  id: text("id").primaryKey(),
  identityId: text("identity_id")
    .notNull()
    .references(() => identities.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(), // OTP | PASSKEY
  codeHash: text("code_hash").notNull(),
  failedAttempts: integer("failed_attempts").notNull().default(0),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
}, t => [index("challenge_identity_kind_time").on(t.identityId, t.kind, t.createdAt)]);

export const authSessions = pgTable("auth_sessions", {
  id: text("id").primaryKey(),
  identityId: text("identity_id")
    .notNull()
    .references(() => identities.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

export const events = pgTable("events", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  venueName: text("venue_name").notNull(),
  city: text("city").notNull(),
  startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
  draftRequestKey: text("draft_request_key").unique("event_draft_request"),
  paidAdmission: boolean("paid_admission").notNull().default(false),
  freeAdmission: boolean("free_admission").notNull().default(false),
  publicationStatus: text("publication_status").$type<"DRAFT" | "PUBLISHED">().notNull().default("PUBLISHED"),
  allocationMode: text("allocation_mode").$type<"DIRECT" | "LOTTERY">().notNull().default("LOTTERY"),
  venueTimeZone: text("venue_time_zone"),
  currency: text("currency").notNull().default("USD"),
  policyConfig: jsonb("policy_config").$type<PolicyConfig>().notNull(),
  ed25519PublicKeyHex: text("ed25519_public_key_hex").notNull(),
  ed25519PrivateKeyHex: text("ed25519_private_key_hex").notNull(),
  lotteryCommitmentHash: text("lottery_commitment_hash").notNull(),
  lotterySecretSeedHex: text("lottery_secret_seed_hex").notNull(),
  lotteryStatus: text("lottery_status").notNull().default("OPEN"),
  lotteryBeacon: text("lottery_beacon"),
  externalIssuerWebhookUrl: text("external_issuer_webhook_url"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

export const staffAssignments = pgTable("staff_assignments", {
  id: text("id").primaryKey(),
  identityId: text("identity_id").notNull().references(() => identities.id, { onDelete: "cascade" }),
  eventId: text("event_id").notNull().references(() => events.id, { onDelete: "cascade" }),
  gateId: text("gate_id").notNull(),
  status: text("status").notNull().default("PENDING"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  acceptedAt: timestamp("accepted_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true })
}, t => [
  uniqueIndex("staff_current_gate").on(t.identityId, t.eventId, t.gateId)
    .where(sql`${t.status} IN ('PENDING', 'ACTIVE')`),
  index("staff_event").on(t.eventId)
]);

export const ticketTiers = pgTable("ticket_tiers", {
  id: text("id").primaryKey(),
  eventId: text("event_id")
    .notNull()
    .references(() => events.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  faceValueCents: integer("face_value_cents").notNull(),
  totalCapacity: integer("total_capacity").notNull(),
  allocatedCount: integer("allocated_count").notNull().default(0)
});

export const lotteryEntries = pgTable(
  "lottery_entries",
  {
    id: text("id").primaryKey(),
    eventId: text("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    tierId: text("tier_id")
      .notNull()
      .references(() => ticketTiers.id, { onDelete: "cascade" }),
    identityId: text("identity_id")
      .notNull()
      .references(() => identities.id, { onDelete: "cascade" }),
    requestedQuantity: integer("requested_quantity").notNull(),
    allocatedQuantity: integer("allocated_quantity").notNull().default(0),
    status: text("status").notNull().default("PENDING"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (t) => [uniqueIndex("lottery_entries_event_identity_uidx").on(t.eventId, t.identityId)]
);

export const orders = pgTable("orders", {
  id: text("id").primaryKey(),
  eventId: text("event_id")
    .notNull()
    .references(() => events.id, { onDelete: "cascade" }),
  identityId: text("identity_id")
    .notNull()
    .references(() => identities.id, { onDelete: "cascade" }),
  orderType: text("order_type").notNull(),
  subtotalCents: integer("subtotal_cents").notNull(),
  serviceFeeCents: integer("service_fee_cents").notNull().default(0),
  totalChargedCents: integer("total_charged_cents").notNull(),
  organizerSubsidyCents: integer("organizer_subsidy_cents").notNull().default(0),
  paymentProvider: text("payment_provider").notNull(),
  paymentIntentId: text("payment_intent_id").notNull(),
  paidAt: timestamp("paid_at", { withTimezone: true }).notNull().defaultNow(),
  status: text("status").notNull().default("PAID")
}, t => [uniqueIndex("order_payment_once").on(t.paymentProvider, t.paymentIntentId)]);

export const tickets = pgTable("tickets", {
  id: text("id").primaryKey(),
  eventId: text("event_id")
    .notNull()
    .references(() => events.id, { onDelete: "cascade" }),
  tierId: text("tier_id")
    .notNull()
    .references(() => ticketTiers.id, { onDelete: "cascade" }),
  orderId: text("order_id")
    .notNull()
    .references(() => orders.id, { onDelete: "cascade" }),
  ownerIdentityId: text("owner_identity_id")
    .notNull()
    .references(() => identities.id, { onDelete: "cascade" }),
  seatLabel: text("seat_label").notNull(),
  faceValueCents: integer("face_value_cents").notNull(),
  status: text("status").notNull().default("ACTIVE"),
  credentialVersion: integer("credential_version").notNull().default(1),
  transferCount: integer("transfer_count").notNull().default(0),
  parentTicketId: text("parent_ticket_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
});

export const exchangeListings = pgTable("exchange_listings", {
  id: text("id").primaryKey(),
  ticketId: text("ticket_id")
    .notNull()
    .unique()
    .references(() => tickets.id, { onDelete: "cascade" }),
  eventId: text("event_id")
    .notNull()
    .references(() => events.id, { onDelete: "cascade" }),
  tierId: text("tier_id")
    .notNull()
    .references(() => ticketTiers.id, { onDelete: "cascade" }),
  sellerIdentityId: text("seller_identity_id")
    .notNull()
    .references(() => identities.id, { onDelete: "cascade" }),
  listedPriceCents: integer("listed_price_cents").notNull(),
  status: text("status").notNull().default("OPEN"),
  lockedByWaitlistId: text("locked_by_waitlist_id"),
  lockExpiresAt: timestamp("lock_expires_at", { withTimezone: true }),
  settlementRoute: text("settlement_route"),
  settlementRefId: text("settlement_ref_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

export const waitlistEntries = pgTable("waitlist_entries", {
  id: text("id").primaryKey(),
  eventId: text("event_id")
    .notNull()
    .references(() => events.id, { onDelete: "cascade" }),
  tierId: text("tier_id")
    .notNull()
    .references(() => ticketTiers.id, { onDelete: "cascade" }),
  identityId: text("identity_id")
    .notNull()
    .references(() => identities.id, { onDelete: "cascade" }),
  requestedQuantity: integer("requested_quantity").notNull().default(1),
  autoBuySetupIntentId: text("auto_buy_setup_intent_id"),
  status: text("status").notNull().default("WAITING"),
  fifoPosition: integer("fifo_position").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

export const ticketTransfers = pgTable("ticket_transfers", {
  id: text("id").primaryKey(),
  ticketId: text("ticket_id")
    .notNull()
    .references(() => tickets.id, { onDelete: "cascade" }),
  fromIdentityId: text("from_identity_id")
    .notNull()
    .references(() => identities.id, { onDelete: "cascade" }),
  toEmail: text("to_email").notNull(),
  status: text("status").notNull().default("PENDING"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
}, t => [
  index("pending_transfer_expiry").on(t.expiresAt, t.id).where(sql`${t.status} = 'PENDING'`)
]);

export const gateCheckins = pgTable("gate_checkins", {
  id: text("id").primaryKey(),
  ticketId: text("ticket_id")
    .notNull()
    .unique()
    .references(() => tickets.id, { onDelete: "cascade" }),
  eventId: text("event_id")
    .notNull()
    .references(() => events.id, { onDelete: "cascade" }),
  gateId: text("gate_id").notNull(),
  ownerHash: text("owner_hash").notNull(),
  receiptSignatureHex: text("receipt_signature_hex").notNull(),
  checkedInAt: timestamp("checked_in_at", { withTimezone: true }).notNull().defaultNow()
});

export const ticketAuditEvents = pgTable("ticket_audit_events", {
  id: text("id").primaryKey(),
  ticketId: text("ticket_id"),
  eventId: text("event_id").notNull(),
  actorIdentityId: text("actor_identity_id"),
  action: text("action").notNull(),
  metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

export const pendingSettlements = pgTable("pending_settlements", {
  id: text("id").primaryKey(),
  listingId: text("listing_id")
    .notNull()
    .unique()
    .references(() => exchangeListings.id, { onDelete: "cascade" }),
  eventId: text("event_id")
    .notNull()
    .references(() => events.id, { onDelete: "cascade" }),
  sellerIdentityId: text("seller_identity_id")
    .notNull()
    .references(() => identities.id, { onDelete: "cascade" }),
  buyerOrderId: text("buyer_order_id")
    .notNull()
    .references(() => orders.id, { onDelete: "cascade" }),
  originalPaymentIntentId: text("original_payment_intent_id").notNull(),
  settlementRoute: text("settlement_route").notNull(),
  amountCents: integer("amount_cents").notNull(),
  currency: text("currency").notNull().default("USD"),
  releaseAt: timestamp("release_at", { withTimezone: true }).notNull(),
  status: text("status").notNull().default("HELD"), // HELD | RELEASED | FROZEN_DISPUTE
  settlementRefId: text("settlement_ref_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

export const checkoutStatuses = [
  "CREATING", "OPEN", "PROCESSING", "EXPIRED", "CANCELLED", "PAID", "REVIEW",
  "REFUND_PENDING", "REFUNDED", "DISPUTED", "LOST"
] as const;
export type CheckoutStatus = typeof checkoutStatuses[number];

const instant = (name: string) => timestamp(name, { withTimezone: true });
export const checkouts = pgTable("checkouts", {
  id: text("id").primaryKey(),
  identityId: text("identity_id").notNull().references(() => identities.id),
  requestId: text("request_id").notNull(),
  eventId: text("event_id").notNull().references(() => events.id),
  tierId: text("tier_id").notNull().references(() => ticketTiers.id),
  lotteryEntryId: text("lottery_entry_id").references(() => lotteryEntries.id),
  amountCents: integer("amount_cents").notNull(),
  currency: text("currency").notNull(),
  status: text("status").$type<CheckoutStatus>().notNull(),
  sessionId: text("session_id").unique(),
  paymentIntentId: text("payment_intent_id").unique(),
  orderId: text("order_id").unique().references(() => orders.id),
  inventoryHeld: boolean("inventory_held").notNull(),
  cancelRequested: boolean("cancel_requested").notNull().default(false),
  refundRequestedAt: instant("refund_requested_at"),
  refundedCents: integer("refunded_cents").notNull().default(0),
  expiresAt: instant("expires_at").notNull(),
  createdAt: instant("created_at").notNull().defaultNow(),
  nextCheckAt: instant("next_check_at").notNull().defaultNow()
}, t => [
  uniqueIndex("checkout_request").on(t.identityId, t.requestId),
  index("checkout_event_buyer").on(t.eventId, t.identityId),
  index("checkout_retry").on(t.nextCheckAt, t.status)
]);

// Only normalized lifecycle information. Never persist signed bodies, URLs or customer fields.
export const paymentSignals = pgTable("payment_signals", {
  id: text("id").primaryKey(),
  intent: text("intent").notNull(),
  objectId: text("object_id").notNull(),
  kind: text("kind").notNull(),
  outcome: text("outcome").notNull()
}, t => [index("signal_intent").on(t.intent)]);
