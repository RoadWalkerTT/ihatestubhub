# Fair-Value Anti-Scalping Ticketing MVP Implementation Plan

**Goal:** Build an Apache-2.0 open-source closed-loop ticketing and face-value resale exchange system (`ihatestubhub`) combining verified lotteries, atomic Refund-and-Reissue waitlist matching, jurisdiction-aware policy templates, and Open FairPass Ed25519 offline-verifiable credentials.

**Architecture:** Modular TypeScript monorepo (`@ihatestubhub/core`, `@ihatestubhub/api`, `@ihatestubhub/web`) backed by Drizzle ORM on PostgreSQL (using `node-postgres` in production and embedded `@electric-sql/pglite` for zero-dependency local dev & integration tests), pluggable Payment / Identity / External-Issuer adapters, and a Next.js App Router operational portal + offline gate scanner.

**Tech Stack:** TypeScript 5, Node.js 22+, Hono, Drizzle ORM, PostgreSQL / PGlite, Stripe SDK (plus deterministic Mock adapter), Node native WebCrypto / Ed25519, Vitest, Next.js 15 App Router.

---

## Task Breakdown (TDD Order)

### Task 1: `@ihatestubhub/core` — Domain Types, Policy Engine, & State Machine
- **Files:** `packages/core/src/types.ts`, `packages/core/src/policy.ts`, `packages/core/src/state-machine.ts`
- **Tests:** `packages/core/src/__tests__/policy.test.ts`, `packages/core/src/__tests__/state-machine.test.ts`
- **Verify:**
  - Jurisdiction presets (`STRICT_FACE_VALUE` vs `US_TRANSFER_COMPLIANT` covering NY, CO, IL, VA, CT, UT).
  - Exact integer-cent fee calculation (`ORGANIZER_ABSORBS`, `AT_COST_PASSTHROUGH`, `SPLIT_AT_COST`) with zero floating-point drift.
  - 170-day Settlement Router choosing `NATIVE_REFUND` vs `FALLBACK_PAYOUT_OR_CREDIT`.
  - Ticket state machine rejecting illegal transitions (e.g., `CHECKED_IN -> LISTED_IN_POOL`, `REVOKED -> ACTIVE`).

### Task 2: `@ihatestubhub/core` — Open FairPass Ed25519 Protocol & Verifiable Lottery
- **Files:** `packages/core/src/fairpass.ts`, `packages/core/src/lottery.ts`
- **Tests:** `packages/core/src/__tests__/fairpass.test.ts`, `packages/core/src/__tests__/lottery.test.ts`
- **Verify:**
  - Ed25519 event keypair generation, delayed-reveal gating, short-TTL signed token issuance, offline signature verification, tamper rejection, expiry rejection, and CRL (Certificate Revocation List / superseded `credential_version`) rejection.
  - Commit-Reveal deterministic fair lottery draw: reproducible given `(commitSeed, publicBeacon)` with strict dedup by identity.

### Task 3: `@ihatestubhub/api` — PostgreSQL Schema & Adapters
- **Files:** `apps/api/src/db/schema.ts`, `apps/api/src/db/migrations.ts`, `apps/api/src/db/client.ts`, `apps/api/src/adapters/payment.ts`, `apps/api/src/adapters/identity.ts`, `apps/api/src/adapters/external-issuer.ts`
- **Verify:**
  - Embedded PGlite runs identical PostgreSQL DDL (foreign keys, `UNIQUE` constraints, append-only audit events, `face_value_cents` immutability).
  - StripePaymentAdapter and MockPaymentAdapter share identical contract (`charge`, `setupOffSession`, `chargeOffSession`, `refund`).
  - IdentityAdapter blocks VoIP numbers and stores only irreversible `identity_dedup_hash`.

### Task 4: `@ihatestubhub/api` — Ticketing, Exchange, Gate, & Analytics Services + HTTP Routes
- **Files:** `apps/api/src/services/ticketing.service.ts`, `apps/api/src/services/exchange.service.ts`, `apps/api/src/services/gate.service.ts`, `apps/api/src/services/analytics.service.ts`, `apps/api/src/app.ts`, `apps/api/src/seed.ts`
- **Tests:** `apps/api/src/__tests__/fair-exchange.integration.test.ts`
- **Verify:**
  - End-to-end Verified Lottery -> Primary Issuance -> Return to Face-Value Pool -> Auto-Buy Waitlist Match -> Atomic Old Ticket Revocation + New Ticket Issuance + Seller Original-Card Refund.
  - Reject scalper markup attempts and over-quota purchases.
  - 180-day refund fallback routing to Organizer Credit / Payout Adapter.
  - US 6-state compliance policy permitting controlled direct transfer while strict mode blocks off-pool transfers.
  - Gate check-in rejects revoked/transferred tickets and prevents double entry.

### Task 5: `@ihatestubhub/web` — Next.js Portal, Admin Dashboard, & Offline Gate Scanner
- **Files:** `apps/web/src/app/layout.tsx`, `apps/web/src/app/globals.css`, `apps/web/src/app/page.tsx`, `apps/web/src/lib/api.ts`, `apps/web/src/components/*`
- **Verify:**
  - Full interactive flow against live API: Event & Verified Lottery, Face-Value Exchange & Auto-Buy Waitlist, FairPass Ticket Wallet (real QR SVG + delayed reveal) + Offline Gate Scanner (real Ed25519 verification + CRL check), Organizer Anti-Scalping Telemetry & Audit Ledger.
  - Clean `npm run typecheck`, `npm test`, and `npm run build`.
