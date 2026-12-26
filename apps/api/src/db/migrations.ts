export const SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS installation_scope (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  company_id TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS identities (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'FAN',
  phone_hash TEXT NOT NULL UNIQUE,
  identity_dedup_hash TEXT NOT NULL UNIQUE,
  verification_level TEXT NOT NULL,
  passkey_registered BOOLEAN NOT NULL DEFAULT FALSE,
  passkey_public_key_hex TEXT,
  store_credit_cents INTEGER NOT NULL DEFAULT 0 CHECK (store_credit_cents >= 0),
  risk_score INTEGER NOT NULL DEFAULT 0,
  is_banned BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE identities ADD COLUMN IF NOT EXISTS verification_expires_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS identity_checks (
  id TEXT PRIMARY KEY,
  identity_id TEXT NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  access_revision INTEGER NOT NULL,
  method TEXT NOT NULL,
  callback_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS identity_checks_owner ON identity_checks(identity_id);

CREATE TABLE IF NOT EXISTS auth_challenges (
  id TEXT PRIMARY KEY,
  identity_id TEXT NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  id TEXT PRIMARY KEY,
  identity_id TEXT NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  venue_name TEXT NOT NULL,
  city TEXT NOT NULL,
  starts_at TIMESTAMPTZ NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  policy_config JSONB NOT NULL,
  ed25519_public_key_hex TEXT NOT NULL,
  ed25519_private_key_hex TEXT NOT NULL,
  lottery_commitment_hash TEXT NOT NULL,
  lottery_secret_seed_hex TEXT NOT NULL,
  lottery_status TEXT NOT NULL DEFAULT 'OPEN',
  lottery_beacon TEXT,
  external_issuer_webhook_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ticket_tiers (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  face_value_cents INTEGER NOT NULL CHECK (face_value_cents >= 0),
  total_capacity INTEGER NOT NULL CHECK (total_capacity >= 0),
  allocated_count INTEGER NOT NULL DEFAULT 0 CHECK (allocated_count >= 0)
);

CREATE TABLE IF NOT EXISTS lottery_entries (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  tier_id TEXT NOT NULL REFERENCES ticket_tiers(id) ON DELETE CASCADE,
  identity_id TEXT NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  requested_quantity INTEGER NOT NULL CHECK (requested_quantity > 0),
  allocated_quantity INTEGER NOT NULL DEFAULT 0 CHECK (allocated_quantity >= 0),
  status TEXT NOT NULL DEFAULT 'PENDING',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (event_id, identity_id)
);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  identity_id TEXT NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  order_type TEXT NOT NULL,
  subtotal_cents INTEGER NOT NULL CHECK (subtotal_cents >= 0),
  service_fee_cents INTEGER NOT NULL DEFAULT 0 CHECK (service_fee_cents >= 0),
  total_charged_cents INTEGER NOT NULL CHECK (total_charged_cents >= 0),
  organizer_subsidy_cents INTEGER NOT NULL DEFAULT 0 CHECK (organizer_subsidy_cents >= 0),
  payment_provider TEXT NOT NULL,
  payment_intent_id TEXT NOT NULL,
  paid_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status TEXT NOT NULL DEFAULT 'PAID'
);

ALTER TABLE ticket_tiers ADD COLUMN IF NOT EXISTS display_order INTEGER NOT NULL DEFAULT 0;
ALTER TABLE events ADD COLUMN IF NOT EXISTS allocation TEXT NOT NULL DEFAULT 'LOTTERY'
  CHECK (allocation IN ('LOTTERY', 'DIRECT'));
ALTER TABLE events ADD COLUMN IF NOT EXISTS time_zone TEXT;
CREATE TABLE IF NOT EXISTS direct_sales (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  event_id TEXT NOT NULL REFERENCES events(id),
  tier_id TEXT NOT NULL REFERENCES ticket_tiers(id),
  identity_id TEXT NOT NULL REFERENCES identities(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  currency TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  session_id TEXT UNIQUE, payment_intent_id TEXT UNIQUE, refund_id TEXT UNIQUE,
  order_id TEXT UNIQUE REFERENCES orders(id),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN
    ('PENDING','PAID','EXPIRED','FAILED','CANCELLED','REFUND_PENDING','REFUND_REVIEW','REFUNDED')),
  CHECK ((status = 'PAID') = (order_id IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS direct_request_idx ON direct_sales(identity_id, request_id);
CREATE INDEX IF NOT EXISTS direct_hold_idx ON direct_sales(tier_id, expires_at) WHERE status = 'PENDING';
CREATE INDEX IF NOT EXISTS direct_worker_idx ON direct_sales(status, expires_at);

CREATE TABLE IF NOT EXISTS hosted_checkouts (
  id TEXT PRIMARY KEY,
  entry_id TEXT NOT NULL UNIQUE REFERENCES lottery_entries(id) ON DELETE CASCADE,
  identity_id TEXT NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  currency TEXT NOT NULL,
  session_id TEXT UNIQUE,
  payment_intent_id TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PAID', 'EXPIRED', 'FAILED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS tickets (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  tier_id TEXT NOT NULL REFERENCES ticket_tiers(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  owner_identity_id TEXT NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  seat_label TEXT NOT NULL,
  face_value_cents INTEGER NOT NULL CHECK (face_value_cents >= 0),
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  credential_version INTEGER NOT NULL DEFAULT 1,
  transfer_count INTEGER NOT NULL DEFAULT 0,
  parent_ticket_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS exchange_listings (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  tier_id TEXT NOT NULL REFERENCES ticket_tiers(id) ON DELETE CASCADE,
  seller_identity_id TEXT NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  listed_price_cents INTEGER NOT NULL CHECK (listed_price_cents > 0),
  status TEXT NOT NULL DEFAULT 'OPEN',
  locked_by_waitlist_id TEXT,
  lock_expires_at TIMESTAMPTZ,
  settlement_route TEXT,
  settlement_ref_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Keep prior withdrawals for audit, but reserve a seat only once at a time.
-- Install the replacement guard before retiring the original full constraint.
CREATE UNIQUE INDEX IF NOT EXISTS listings_live_ticket_idx ON exchange_listings(ticket_id)
  WHERE status <> 'WITHDRAWN';
ALTER TABLE exchange_listings DROP CONSTRAINT IF EXISTS exchange_listings_ticket_id_key;

CREATE TABLE IF NOT EXISTS waitlist_entries (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  tier_id TEXT NOT NULL REFERENCES ticket_tiers(id) ON DELETE CASCADE,
  identity_id TEXT NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  requested_quantity INTEGER NOT NULL DEFAULT 1 CHECK (requested_quantity > 0),
  auto_buy_setup_intent_id TEXT,
  status TEXT NOT NULL DEFAULT 'WAITING',
  fifo_position INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS exchange_charge_attempts (
  waitlist_id TEXT PRIMARY KEY REFERENCES waitlist_entries(id),
  listing_id TEXT NOT NULL UNIQUE REFERENCES exchange_listings(id),
  identity_id TEXT NOT NULL REFERENCES identities(id),
  provider TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  currency TEXT NOT NULL,
  payment_intent_id TEXT,
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((payment_intent_id IS NULL) = (paid_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS exchange_charge_intent ON exchange_charge_attempts(provider, payment_intent_id);

CREATE TABLE IF NOT EXISTS exchange_payments (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('SETUP','MANUAL','AUTO')),
  waitlist_id TEXT NOT NULL REFERENCES waitlist_entries(id) ON DELETE CASCADE,
  listing_id TEXT REFERENCES exchange_listings(id) ON DELETE CASCADE,
  identity_id TEXT NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  currency TEXT NOT NULL,
  session_id TEXT UNIQUE,
  payment_intent_id TEXT UNIQUE,
  setup_intent_id TEXT,
  check_after TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','PAID','READY','EXPIRED','CANCELLED','FAILED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (waitlist_id,kind),
  CHECK ((kind = 'SETUP') = (listing_id IS NULL))
);
CREATE INDEX IF NOT EXISTS exchange_payment_pending ON exchange_payments(status,check_after);

ALTER TABLE hosted_checkouts ADD COLUMN IF NOT EXISTS fulfillment_failed BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE exchange_payments ADD COLUMN IF NOT EXISTS fulfillment_failed BOOLEAN NOT NULL DEFAULT FALSE;

-- Kept separate from event telemetry, which can be read outside Finance.
CREATE TABLE IF NOT EXISTS payment_rechecks (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  reference TEXT NOT NULL,
  operator_id TEXT NOT NULL,
  before_status TEXT NOT NULL,
  after_status TEXT,
  outcome TEXT NOT NULL DEFAULT 'STARTED',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS payment_recheck_history ON payment_rechecks(kind, reference, created_at DESC);

CREATE TABLE IF NOT EXISTS ticket_transfers (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  from_identity_id TEXT NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  to_email TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Legacy invitations have no version. Do not infer one from a later ticket state.
ALTER TABLE ticket_transfers ADD COLUMN IF NOT EXISTS reserved_version INTEGER;
CREATE INDEX IF NOT EXISTS transfers_due_idx ON ticket_transfers (expires_at, id) WHERE status = 'PENDING';
CREATE INDEX IF NOT EXISTS transfers_pending_ticket_idx ON ticket_transfers (ticket_id) WHERE status = 'PENDING';
CREATE INDEX IF NOT EXISTS tickets_parent_idx ON tickets (parent_ticket_id) WHERE parent_ticket_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS gate_checkins (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL UNIQUE REFERENCES tickets(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  gate_id TEXT NOT NULL,
  owner_hash TEXT NOT NULL,
  receipt_signature_hex TEXT NOT NULL,
  checked_in_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE gate_checkins ADD COLUMN IF NOT EXISTS offline_scan_id TEXT;
ALTER TABLE gate_checkins ADD COLUMN IF NOT EXISTS operator_id TEXT;

CREATE TABLE IF NOT EXISTS ticket_audit_events (
  id TEXT PRIMARY KEY,
  ticket_id TEXT,
  event_id TEXT NOT NULL,
  actor_identity_id TEXT,
  action TEXT NOT NULL,
  metadata JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- A signed dispute can arrive before the provider payment has produced a local order.
CREATE TABLE IF NOT EXISTS pending_stripe_disputes (
  id TEXT PRIMARY KEY,
  payment_intent_id TEXT NOT NULL,
  webhook_event_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS pending_dispute_intent ON pending_stripe_disputes(payment_intent_id);
CREATE INDEX IF NOT EXISTS order_payment_intent ON orders(payment_intent_id);

CREATE TABLE IF NOT EXISTS pending_settlements (
  id TEXT PRIMARY KEY,
  listing_id TEXT NOT NULL UNIQUE REFERENCES exchange_listings(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  seller_identity_id TEXT NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  buyer_order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  original_payment_intent_id TEXT NOT NULL,
  settlement_route TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  currency TEXT NOT NULL DEFAULT 'USD',
  release_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'HELD',
  settlement_ref_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE pending_settlements ADD COLUMN IF NOT EXISTS attempted_at TIMESTAMPTZ;
ALTER TABLE identities ADD COLUMN IF NOT EXISTS access_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE auth_sessions ADD COLUMN IF NOT EXISTS access_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE auth_challenges ADD COLUMN IF NOT EXISTS access_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE auth_challenges ALTER COLUMN identity_id DROP NOT NULL;
ALTER TABLE auth_challenges ADD COLUMN IF NOT EXISTS signup_email TEXT;
ALTER TABLE auth_challenges ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS gate_assignments (
  id TEXT PRIMARY KEY,
  staff_id TEXT NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  gate_id TEXT NOT NULL,
  invited_by TEXT NOT NULL,
  invited_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  accepted_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS gate_assignment_active_idx
  ON gate_assignments (staff_id, event_id, gate_id) WHERE revoked_at IS NULL;
CREATE TABLE IF NOT EXISTS gate_reports (
  id TEXT PRIMARY KEY,
  assignment_id TEXT NOT NULL REFERENCES gate_assignments(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL,
  pending INTEGER NOT NULL, conflicts JSONB NOT NULL,
  revision INTEGER NOT NULL, reviewed BOOLEAN NOT NULL, last_seen TIMESTAMPTZ NOT NULL,
  UNIQUE(assignment_id, device_id)
);
ALTER TABLE gate_reports ADD COLUMN IF NOT EXISTS retired_at TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS site_state (
  id INTEGER PRIMARY KEY CHECK (id=1),
  revision INTEGER NOT NULL DEFAULT 0, draft JSONB, published JSONB, previous JSONB,
  can_rollback BOOLEAN NOT NULL DEFAULT FALSE, updated_by TEXT
);
CREATE TABLE IF NOT EXISTS site_images (
  id TEXT PRIMARY KEY, mime TEXT NOT NULL, data TEXT NOT NULL, uploaded_by TEXT NOT NULL
);
-- Count issued seats while holding the tier lock.
CREATE INDEX IF NOT EXISTS tickets_tier_idx ON tickets (tier_id);
-- The per-event quota check runs while holding the inventory lock.
CREATE INDEX IF NOT EXISTS tickets_event_owner_idx ON tickets (event_id, owner_identity_id);
-- Wallet lookups are scoped to one fan across all events.
CREATE INDEX IF NOT EXISTS tickets_owner_created_idx ON tickets (owner_identity_id, created_at DESC);
CREATE INDEX IF NOT EXISTS listings_seller_status_idx ON exchange_listings (seller_identity_id, status);
CREATE INDEX IF NOT EXISTS listings_offer_idx ON exchange_listings (locked_by_waitlist_id);
CREATE INDEX IF NOT EXISTS transfers_email_status_idx ON ticket_transfers (to_email, status);
CREATE INDEX IF NOT EXISTS lottery_fan_idx ON lottery_entries (identity_id);
CREATE INDEX IF NOT EXISTS waitlist_fan_status_idx ON waitlist_entries (identity_id, status);
`;
