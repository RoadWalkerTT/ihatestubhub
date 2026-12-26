import { sql } from "drizzle-orm";
import {
  boolean,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex
} from "drizzle-orm/pg-core";
import type { PolicyConfig, SiteConfig } from "@ihatestubhub/core";

export const identities = pgTable("identities", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  displayName: text("display_name").notNull(),
  role: text("role").notNull().default("FAN"),
  accessRevision: integer("access_revision").notNull().default(0),
  phoneHash: text("phone_hash").notNull().unique(),
  identityDedupHash: text("identity_dedup_hash").notNull().unique(),
  verificationLevel: text("verification_level").notNull(),
  verificationExpiresAt: timestamp("verification_expires_at", { withTimezone: true }),
  passkeyRegistered: boolean("passkey_registered").notNull().default(false),
  passkeyPublicKeyHex: text("passkey_public_key_hex"),
  storeCreditCents: integer("store_credit_cents").notNull().default(0),
  riskScore: integer("risk_score").notNull().default(0),
  isBanned: boolean("is_banned").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

export const identityChecks = pgTable("identity_checks", {
  id: text("id").primaryKey(),
  identityId: text("identity_id").notNull().references(() => identities.id, { onDelete: "cascade" }),
  accessRevision: integer("access_revision").notNull(),
  method: text("method").notNull(),
  callbackHash: text("callback_hash").notNull().unique(),
  status: text("status").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull()
});

export const authChallenges = pgTable("auth_challenges", {
  id: text("id").primaryKey(),
  identityId: text("identity_id").references(() => identities.id, { onDelete: "cascade" }),
  signupEmail: text("signup_email"),
  kind: text("kind").notNull(), // OTP | PASSKEY | FAN_SIGNUP
  accessRevision: integer("access_revision").notNull().default(0),
  codeHash: text("code_hash").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  attempts: integer("attempts").notNull().default(0),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

export const authSessions = pgTable("auth_sessions", {
  id: text("id").primaryKey(),
  identityId: text("identity_id")
    .notNull()
    .references(() => identities.id, { onDelete: "cascade" }),
  accessRevision: integer("access_revision").notNull().default(0),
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
  currency: text("currency").notNull().default("USD"),
  policyConfig: jsonb("policy_config").$type<PolicyConfig>().notNull(),
  ed25519PublicKeyHex: text("ed25519_public_key_hex").notNull(),
  ed25519PrivateKeyHex: text("ed25519_private_key_hex").notNull(),
  lotteryCommitmentHash: text("lottery_commitment_hash").notNull(),
  lotterySecretSeedHex: text("lottery_secret_seed_hex").notNull(),
  allocation: text("allocation").$type<"LOTTERY" | "DIRECT">().notNull().default("LOTTERY"),
  timeZone: text("time_zone"),
  lotteryStatus: text("lottery_status").notNull().default("OPEN"),
  lotteryBeacon: text("lottery_beacon"),
  externalIssuerWebhookUrl: text("external_issuer_webhook_url"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

export const ticketTiers = pgTable("ticket_tiers", {
  id: text("id").primaryKey(),
  eventId: text("event_id")
    .notNull()
    .references(() => events.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  faceValueCents: integer("face_value_cents").notNull(),
  totalCapacity: integer("total_capacity").notNull(),
  displayOrder: integer("display_order").notNull().default(0),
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
});

export const directSales = pgTable("direct_sales", {
  id: text("id").primaryKey(),
  requestId: text("request_id").notNull(),
  eventId: text("event_id").notNull().references(() => events.id),
  tierId: text("tier_id").notNull().references(() => ticketTiers.id),
  identityId: text("identity_id").notNull().references(() => identities.id),
  quantity: integer("quantity").notNull(),
  amountCents: integer("amount_cents").notNull(),
  currency: text("currency").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  sessionId: text("session_id").unique(),
  paymentIntentId: text("payment_intent_id").unique(),
  refundId: text("refund_id").unique(),
  orderId: text("order_id").unique().references(() => orders.id),
  status: text("status").notNull().default("PENDING")
}, t => [uniqueIndex("direct_request_idx").on(t.identityId, t.requestId)]);

export const hostedCheckouts = pgTable("hosted_checkouts", {
  id: text("id").primaryKey(),
  entryId: text("entry_id").notNull().unique().references(() => lotteryEntries.id, { onDelete: "cascade" }),
  identityId: text("identity_id").notNull().references(() => identities.id, { onDelete: "cascade" }),
  amountCents: integer("amount_cents").notNull(),
  currency: text("currency").notNull(),
  sessionId: text("session_id").unique(),
  paymentIntentId: text("payment_intent_id").unique(),
  fulfillmentFailed: boolean("fulfillment_failed").notNull().default(false),
  status: text("status").notNull().default("PENDING"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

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
}, table => [
  uniqueIndex("listings_live_ticket_idx").on(table.ticketId).where(sql`${table.status} <> 'WITHDRAWN'`)
]);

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

// Deleted atomically on fulfillment or confirmed decline. This is separate
// from hosted checkouts so a provider switch cannot retry a different charge.
export const exchangeChargeAttempts = pgTable("exchange_charge_attempts", {
  waitlistId: text("waitlist_id").primaryKey().references(() => waitlistEntries.id),
  listingId: text("listing_id").notNull().unique().references(() => exchangeListings.id),
  identityId: text("identity_id").notNull().references(() => identities.id),
  provider: text("provider").notNull(),
  amountCents: integer("amount_cents").notNull(),
  currency: text("currency").notNull(),
  paymentIntentId: text("payment_intent_id"),
  paidAt: timestamp("paid_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
}, table => [uniqueIndex("exchange_charge_intent").on(table.provider, table.paymentIntentId)]);

export const exchangePayments = pgTable(
  "exchange_payments",
  {
    id: text("id").primaryKey(),
    kind: text("kind").$type<"SETUP" | "MANUAL" | "AUTO">().notNull(),
    waitlistId: text("waitlist_id")
      .notNull()
      .references(() => waitlistEntries.id, { onDelete: "cascade" }),
    listingId: text("listing_id").references(() => exchangeListings.id, { onDelete: "cascade" }),
    identityId: text("identity_id")
      .notNull()
      .references(() => identities.id, { onDelete: "cascade" }),
    amountCents: integer("amount_cents").notNull(),
    currency: text("currency").notNull(),
    sessionId: text("session_id").unique(),
    paymentIntentId: text("payment_intent_id").unique(),
    setupIntentId: text("setup_intent_id"),
    fulfillmentFailed: boolean("fulfillment_failed").notNull().default(false),
    checkAfter: timestamp("check_after", { withTimezone: true }).notNull().defaultNow(),
    status: text("status").notNull().default("PENDING"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
  },
  (t) => [uniqueIndex("exchange_payments_waitlist_id_kind_key").on(t.waitlistId, t.kind)]
);

export const paymentRechecks = pgTable("payment_rechecks", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(),
  reference: text("reference").notNull(),
  operatorId: text("operator_id").notNull(),
  beforeStatus: text("before_status").notNull(),
  afterStatus: text("after_status"),
  outcome: text("outcome").notNull().default("STARTED"),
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
  reservedVersion: integer("reserved_version"),
  status: text("status").notNull().default("PENDING"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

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
  offlineScanId: text("offline_scan_id"),
  operatorId: text("operator_id"),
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

export const pendingStripeDisputes = pgTable("pending_stripe_disputes", {
  id: text("id").primaryKey(),
  paymentIntentId: text("payment_intent_id").notNull(),
  webhookEventId: text("webhook_event_id").notNull(),
  reason: text("reason").notNull(),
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
  attemptedAt: timestamp("attempted_at", { withTimezone: true }),
  releaseAt: timestamp("release_at", { withTimezone: true }).notNull(),
  status: text("status").notNull().default("HELD"), // HELD | RELEASED | FROZEN_DISPUTE
  settlementRefId: text("settlement_ref_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

export const gateAssignments = pgTable("gate_assignments", {
  id: text("id").primaryKey(),
  staffId: text("staff_id").notNull().references(() => identities.id, { onDelete: "cascade" }),
  eventId: text("event_id").notNull().references(() => events.id, { onDelete: "cascade" }),
  gateId: text("gate_id").notNull(),
  invitedBy: text("invited_by").notNull(),
  invitedAt: timestamp("invited_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  acceptedAt: timestamp("accepted_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true })
});

export const siteState = pgTable("site_state", {
  id: integer("id").primaryKey(),
  revision: integer("revision").notNull().default(0),
  draft: jsonb("draft").$type<SiteConfig>(),
  published: jsonb("published").$type<SiteConfig>(),
  previous: jsonb("previous").$type<SiteConfig>(),
  canRollback: boolean("can_rollback").notNull().default(false),
  updatedBy: text("updated_by")
});

export const siteImages = pgTable("site_images", {
  id: text("id").primaryKey(),
  mime: text("mime").notNull(),
  data: text("data").notNull(),
  uploadedBy: text("uploaded_by").notNull()
});

export type GateConflict = {ticketId:string; scannedAtUnixSec:number; reason:string};
export const gateReports = pgTable("gate_reports", {
  id: text("id").primaryKey(),
  assignmentId: text("assignment_id").notNull().references(() => gateAssignments.id, {onDelete:"cascade"}),
  deviceId: text("device_id").notNull(),
  pending: integer("pending").notNull(),
  conflicts: jsonb("conflicts").$type<GateConflict[]>().notNull(),
  revision: integer("revision").notNull(),
  reviewed: boolean("reviewed").notNull(),
  retiredAt: timestamp("retired_at", {withTimezone:true}),
  lastSeen: timestamp("last_seen", {withTimezone:true}).notNull()
});
