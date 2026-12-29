export const SCHEMA_DDL = `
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

CREATE TABLE IF NOT EXISTS auth_challenges (
  id TEXT PRIMARY KEY,
  identity_id TEXT NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE auth_challenges ADD COLUMN IF NOT EXISTS failed_attempts INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS challenge_identity_kind_time ON auth_challenges(identity_id, kind, created_at);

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

-- Preserve existing public lottery events. Neither a zero price nor a time
-- zone alone authorizes the free admission workflow.
ALTER TABLE events ADD COLUMN IF NOT EXISTS draft_request_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS event_draft_request ON events(draft_request_key);
ALTER TABLE events ADD COLUMN IF NOT EXISTS paid_admission BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE events ADD COLUMN IF NOT EXISTS free_admission BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE events ADD COLUMN IF NOT EXISTS publication_status TEXT NOT NULL DEFAULT 'PUBLISHED'
  CHECK (publication_status IN ('DRAFT', 'PUBLISHED'));
ALTER TABLE events ADD COLUMN IF NOT EXISTS allocation_mode TEXT NOT NULL DEFAULT 'LOTTERY'
  CHECK (allocation_mode IN ('DIRECT', 'LOTTERY'));
ALTER TABLE events ADD COLUMN IF NOT EXISTS venue_time_zone TEXT;

CREATE TABLE IF NOT EXISTS staff_assignments (
  id TEXT PRIMARY KEY,
  identity_id TEXT NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  gate_id TEXT NOT NULL CHECK (gate_id ~ '^[A-Z0-9_-]{1,40}$'),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','ACTIVE','REVOKED','EXPIRED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  accepted_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS staff_current_gate ON staff_assignments(identity_id, event_id, gate_id)
  WHERE status IN ('PENDING','ACTIVE');
CREATE INDEX IF NOT EXISTS staff_event ON staff_assignments(event_id);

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

-- One confirmed payment cannot fund two orders, even across separate API processes.
CREATE UNIQUE INDEX IF NOT EXISTS order_payment_once ON orders(payment_provider, payment_intent_id);

CREATE TABLE IF NOT EXISTS checkouts (
  id TEXT PRIMARY KEY,
  identity_id TEXT NOT NULL REFERENCES identities(id),
  request_id TEXT NOT NULL,
  event_id TEXT NOT NULL REFERENCES events(id),
  tier_id TEXT NOT NULL REFERENCES ticket_tiers(id),
  lottery_entry_id TEXT REFERENCES lottery_entries(id),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  currency TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('CREATING','OPEN','PROCESSING','EXPIRED','CANCELLED',
    'PAID','REVIEW','REFUND_PENDING','REFUNDED','DISPUTED','LOST')),
  session_id TEXT UNIQUE,
  payment_intent_id TEXT UNIQUE,
  order_id TEXT UNIQUE REFERENCES orders(id),
  inventory_held BOOLEAN NOT NULL,
  cancel_requested BOOLEAN NOT NULL DEFAULT FALSE,
  refund_requested_at TIMESTAMPTZ,
  refunded_cents INTEGER NOT NULL DEFAULT 0 CHECK (refunded_cents BETWEEN 0 AND amount_cents),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  next_check_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS checkout_request ON checkouts(identity_id, request_id);
CREATE INDEX IF NOT EXISTS checkout_event_buyer ON checkouts(event_id, identity_id);
CREATE INDEX IF NOT EXISTS checkout_retry ON checkouts(next_check_at, status);
CREATE TABLE IF NOT EXISTS payment_signals (
  id TEXT PRIMARY KEY,
  intent TEXT NOT NULL,
  object_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  outcome TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS signal_intent ON payment_signals(intent);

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
  ticket_id TEXT NOT NULL UNIQUE REFERENCES tickets(id) ON DELETE CASCADE,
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

CREATE TABLE IF NOT EXISTS ticket_transfers (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  from_identity_id TEXT NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  to_email TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS gate_checkins (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL UNIQUE REFERENCES tickets(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  gate_id TEXT NOT NULL,
  owner_hash TEXT NOT NULL,
  receipt_signature_hex TEXT NOT NULL,
  checked_in_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ticket_audit_events (
  id TEXT PRIMARY KEY,
  ticket_id TEXT,
  event_id TEXT NOT NULL,
  actor_identity_id TEXT,
  action TEXT NOT NULL,
  metadata JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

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

-- Wallet lookups are scoped to one fan across all events.
CREATE INDEX IF NOT EXISTS tickets_owner_created_idx ON tickets (owner_identity_id, created_at DESC);
CREATE INDEX IF NOT EXISTS listings_seller_status_idx ON exchange_listings (seller_identity_id, status);
CREATE INDEX IF NOT EXISTS listings_offer_idx ON exchange_listings (locked_by_waitlist_id);
CREATE INDEX IF NOT EXISTS pending_transfer_expiry ON ticket_transfers (expires_at, id) WHERE status = 'PENDING';
CREATE INDEX IF NOT EXISTS transfers_email_status_idx ON ticket_transfers (to_email, status);
CREATE INDEX IF NOT EXISTS lottery_fan_idx ON lottery_entries (identity_id);
CREATE INDEX IF NOT EXISTS waitlist_fan_status_idx ON waitlist_entries (identity_id, status);
`;
