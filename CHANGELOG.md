# Changelog

All notable changes to `ihatestubhub` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### P0.4 A–E beta
- Add an opt-in [paid pilot](docs/PAID_PILOT.md) for a single organizing team. Direct and lottery tickets share a durable checkout record, a server-set price and a 35-minute window.
- Link a Stripe test Checkout Session to one reservation. Verify captured funds before issuing a ticket and recover from duplicate deliveries, transient failures and restarts.
- Let fans resume or cancel checkout. Give organizers searchable payment history, totals by currency, status refresh and confirmed full refunds. Freeze disputed tickets and invalidate old passes when access changes.
- Add regression checks for payment races, signature rotation, recovery, account switching and hosted redirects with a simulated provider. External sandbox verification remains open.

### P0.3 beta
- Add [free events](docs/FREE_EVENTS.md) for a single organizer. Save and recover drafts, review venue time, publish, choose direct entry or a draw and invite staff after publication.
- Issue one free ticket per fan and event without calling a payment provider. Show signed rotating QR passes immediately. Restrict free tickets to the original fan and reject duplicate entry.
- Handle clock changes, competing claims, lost draft responses and erasure during lottery registration. Update the public widget and five interface languages.
- For existing transferable events, let the sender cancel a pending invitation. Restore unclaimed tickets after expiry and invalidate old passes.
- Exercise the complete flow using separate organizer, fan and scanner sessions, a private simulated inbox and camera input from the wallet QR.

### P0.2 beta
- Add manual six-digit email sign-in, expiry, resend and attempt limits, a private simulated inbox and an optional server-side Resend adapter. The isolated demo sends no email.
- Add [first organizer setup and gate assignments](docs/STAFF_ACCESS.md). Invite individual staff, accept within 48 hours, revoke pending or active access and restrict rosters and telemetry to organizers.
- Check every admission against the event and gate, bind staff queues to their original assignment and lock tickets consistently during overlapping batch sync. Keep rejected scans for review.
- Test login, staff permissions, stale responses and concurrent operations with PGlite, PostgreSQL and Chromium.

### P0.1 beta
- Verify charge evidence before issuing paid tickets and bind a payment reference to one order. Commit claims, inventory, tickets and audit together. Hold ambiguous exchanges for reconciliation and release seller refunds after the swap commits.
- Scope ticket, transfer and exchange responses to the signed-in account. Rotate sessions, reject stale requests and separate offline scans by operator and event.
- Limit the beta server to disposable mock payments and provider test configuration. Disable persistent demo seeding and unverified checkout paths. See [payment and account safety](docs/PAYMENT_SAFETY.md) for database checks and current limitations.
- Package the compiled API, core and bridge. Check package contents and public web files, pin workflow actions and run the issuance regressions against a disposable PostgreSQL server.

## [0.6.0] - 2026-12-20

### Added
- Configurable branding, navigation, feature visibility and localized site defaults with a public JSON validator and sample theme.
- Embeddable ticket lists, single-event buttons, browser SDK, type declarations and a read-only public catalog.
- Google Cloud, AWS and Azure deployment templates with local Terraform tests, container recovery checks and architecture diagrams.
- Configurable gate IDs, staff audit attribution, a [venue scanning guide](docs/VENUE_SCANNING.md) and a [product roadmap](ROADMAP.md).

### Changed
- Separate local QR verification from confirmed entry. Recheck current ticket ownership, version and status under a database lock for both online and queued scans.
- In production with the demo sandbox disabled, require venue staff or organizer access for gate data and telemetry and hide the demo identity directory.
- Extend regression coverage for branding, widgets, camera decoding, repeat scans and concurrent gate requests. Split slow database tests for CI.

## [0.5.0] - 2026-12-20

### Added
- **Consumer-Grade FairFirst Tickets Web & Mobile UI (`apps/web`):**
  - Rebuilt the frontend into a consumer-first ticketing application inspired by Fans First Tickets (`Home`, `Tickets`, `Marketplace`, `Account`, plus an isolated `Venue Ops` mode for staff and organizers).
  - **Game Day Dynamic QR Pass:** Deep stadium-navy stage with swipeable multi-ticket pass pager (`1 / N`), gold section header cap, live unlock countdown, animated vertical blue anti-screenshot scan beam over Ed25519 QR codes, live TTL countdown bar, and offline FairPass support.
  - **Marketplace & 4-Step Ticket Flow:** Region filter chips (`USA`, `Europe`, `UK`, `Taiwan`, `Japan`), vibrant color-coded event cards, 4-step ticket selection stepper (`1-2-3-4`) with quantity limits, upfront all-in pricing breakdown (`0` platform resale profit), and client-side SHA-256 draw fairness verification.
  - **Manage Your Tickets & Anti-Scalping Resale Modal:** Venue-grouped collapsible ticket accordions, multi-select sticky bottom bar, live `+250%` scalper markup test triggering real backend cap rejection, one-click 100% face-value listing, and controlled friend transfers for compliant US states.
  - **Responsive Mobile 4-Tab Navigation & Complete 5-Language i18n:** Sticky deep-navy bottom navigation bar on mobile viewports (`<= 768px`) and zero-leak consumer copy across `EN`, `繁中`, `FR`, `DE`, and `日本語`.
- **Interactive Sandbox API Mode (`DEMO_SANDBOX_MODE`):**
  - Added explicit opt-in `DEMO_SANDBOX_MODE=true` separating public Live Demo OTP previews and `POST /api/demo/reset` from hardened production (`NODE_ENV=production` returns `404` on `/api/demo/reset` and hides OTP previews by default).
  - Expanded 6-country seed data (`US-GA`, `US-NY`, `EU-FR`, `UK`, `TW`, `JP`) with active tickets and pre-authorized FIFO waitlist buyers ready across every jurisdiction.
- **Security Hardening & Governance:**
  - Added `.github/CODEOWNERS` and enabled `require_code_owner_reviews: true` on `main`.
  - Grouped Dependabot updates in `.github/dependabot.yml` and upgraded GitHub Actions CI to `actions/checkout@v7` and `actions/setup-node@v7` (zero Node 20 deprecation warnings).

### Changed
- Upgraded core dependencies to resolve all 18 Dependabot security advisories (`0` npm audit vulnerabilities): `next@^16.5.3`, `@hono/node-server@^2.1.13`, `drizzle-orm@^0.45.4`, `zod@^4.6.7`, `vitest@^5.1.2`, `stripe@^23.3.0`, `ioredis@^6.2.0`, and `@electric-sql/pglite@^0.6.3`.
- Refreshed all 4 product showcase screenshots in `docs/assets/` and bilingual READMEs.

## [0.4.0] - 2026-12-20

### Added
- **Global Multi-Country Compliance Engine (`packages/core/src/policy.ts`, `currency.ts`):**
  - Added official presets and validators for **United States** (`US-GA` strict + `US-NY`/`CO`/`IL`/`VA`/`CT`/`UT` transfer compliance + FTC 16 C.F.R. Part 464 upfront all-in pricing), **European Union** (`EU-FR` Penal Code Art. 313-6-2, `EU-DE`, `EU-IT` AGCOM nominativo, `EU-IE` Sale of Tickets Act 2021), **United Kingdom** (`UK` face-value cap / CMA), **Japan** (`JP` Ticket Resale Prohibition Act statutory disclosure), and **Taiwan** (`TW` Cultural Creative Act §10-1).
  - Added ISO-4217 multi-currency minor-unit engine supporting both 2-decimal (`USD`, `EUR`, `GBP`, `AUD`) and 0-decimal (`TWD`, `JPY`) currencies with regional acquiring fee schedules.
- **European Adyen Checkout v71 Adapter (`apps/api/src/adapters/adyen.ts`):**
  - Implements EU PSD2 / UK Strong Customer Authentication (`attemptAuthentication: always`), zero-escrow `UnscheduledCardOnFile` / `ContAuth` waitlist auto-buy, and native original-method refunds (`PAYMENT_PROVIDER=adyen`).
- **EU & UK GDPR Article 17 Right-to-Erasure (`apps/api/src/services/privacy.service.ts`):**
  - `POST /api/privacy/gdpr-erase` scrubs personal identifiers and revokes active sessions while preserving pseudonymized immutable financial audit trails per GDPR Art. 17(3)(b).
- **5-Language Internationalized Web Console & 6-Country Seed (`apps/web/src/lib/i18n.ts`, `seed.ts`):**
  - Added live language switcher (`EN`, `繁中`, `FR`, `DE`, `日本語`), regional statutory legal disclosures, GDPR erasure action, and 6 seeded showcase events across USA, France (EU), UK, Taiwan, and Japan.

## [0.3.0] - 2026-12-20

### Added
- **Reference External Primary Ticketer Bridge (`@ihatestubhub/bridge-pretix`):**
  - HMAC-SHA256 signed outbound webhooks (`X-FairTicket-Signature`) from `WebhookExternalIssuerAdapter`.
  - `PretixBridgeHandler` translating `ticket.revoked` and `ticket.reissued` into pretix REST API barcode secret regeneration and single-use replacement voucher creation.
- **Taiwan Regional Payment Adapter (`apps/api/src/adapters/tappay.ts`):**
  - `TapPayPaymentAdapter` implementing `Pay by Prime` (3DS enabled), zero-escrow `Pay by Token` off-session Waitlist Auto-Buy, and native `Refund` API for Taiwan venues complying with Cultural Creative Act §10-1.
- **Horizontal Redis Cluster Coordinator (`apps/api/src/adapters/cache.ts`):**
  - Dual-mode `DistributedLock` (`SET NX PX` + atomic Lua release) and sliding-window `RateLimiter` backed by `ioredis` when `REDIS_URL` is configured, falling back automatically to in-memory mutexes locally.
- **OpenAPI 3.1 Specification & Public Browser Lottery Auditor:**
  - Live OpenAPI 3.1 machine-readable contract served at `GET /openapi.json`.
  - 1-click client-side SHA-256 Commit-Reveal fairness verifier inside the Next.js Lottery tab.
- **Zero-Rebuild Cloud Deployment & Release Packaging:**
  - Runtime same-origin Next.js proxy (`/api-proxy/[...path]`) eliminating build-time API URL baking and cross-domain cookie issues across Docker Compose, Render, Fly.io, and Railway.
  - Added `render.yaml`, `fly.api.toml`, `fly.web.toml`, `railway.json`, `docs/DEPLOYMENT.md`, and `docs/releases/v0.3.0.md`.

## [0.2.0] - 2026-12-20

### Added
- **Authentication, Passkeys, & RBAC (`apps/api/src/services/auth.service.ts`):**
  - Real OTP (`POST /api/auth/otp/request`, `/verify`) and Ed25519 Passkey (`POST /api/auth/passkey/register`, `/challenge`, `/verify`) DB-backed HttpOnly cookie & Bearer sessions.
  - Role-based access control (`FAN`, `GATE_STAFF`, `ORGANIZER_ADMIN`) enforcing actor identity from verified sessions rather than request body parameters.
  - Sliding-window rate limiting (`InMemoryRateLimiter`) on auth and exchange routes.
- **Stripe Webhook Chargeback Defense & Background Workers (`apps/api/src/services/webhook.service.ts`, `exchange.service.ts`):**
  - HMAC-SHA256 verified `POST /webhooks/stripe` handler freezing post-event deferred seller settlements (`pending_settlements`) on `charge.dispute.created`, elevating buyer risk scores, and linking signed `gate_checkins` receipts as representment evidence.
  - 30-second background worker plus admin endpoints for recycling expired 15-minute manual waitlist holds (`expireStaleOffers`) and releasing undisputed post-event settlements (`processDueSettlements`).
- **Offline Multi-Gate Batch Reconciliation & Web Portal Upgrades:**
  - `POST /api/events/:eventId/gate/sync-batch` reconciling batched offline gate scans and auditing cross-gate duplicate pass-back collisions (`OFFLINE_GATE_CROSS_CONFLICT`).
  - Frontend OTP authenticated identity switching, US-NY controlled matching-email transfer panel, browser camera QR scanner (`BarcodeDetector` + fallback), local offline scan queue, and Admin maintenance job controls.

## [0.1.0] - 2026-12-20

### Added
- **Project Governance & Architecture Research:**
  - Apache-2.0 license, attribution `NOTICE`, bilingual mission-driven documentation (`README.md`, `README.zh-TW.md`), `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, `.env.example`, GitHub Actions CI, and industry research (`docs/research.md`).
- **`@ihatestubhub/core`:**
  - Jurisdiction-aware Policy Engine with compliance validation for US mandatory-transfer states (`US-NY`, `US-CO`, `US-IL`, `US-VA`, `US-CT`, `US-UT`) and strict closed-loop presets (`STRICT_FACE_VALUE`, `TW_REAL_NAME_STRICT`, `US_TRANSFER_COMPLIANT`).
  - Integer-cent zero-profit fee breakdown calculators (`ORGANIZER_ABSORBS`, `AT_COST_PASSTHROUGH`, `SPLIT_AT_COST`) and 170-day Settlement Router.
  - Deterministic Ticket State Machine validator.
  - Open FairPass Ed25519 Protocol (key generation, delayed reveal gating, short-TTL signed tokens, 100% offline verification with CRL & duplicate-scan checks, signed gate check-in receipts).
  - Commit-Reveal verifiable deterministic fair lottery engine.
- **`@ihatestubhub/api`:**
  - Hono REST API and Drizzle PostgreSQL schema with dual-mode support (`node-postgres` for production/Docker + embedded `PGlite` for zero-Docker dev & CI).
  - 4-phase Atomic Refund-and-Reissue exchange engine using PostgreSQL `FOR UPDATE SKIP LOCKED`, FIFO Waitlist with `SetupIntent` Auto-Buy, card decline recovery, and 170-day store-credit/payout fallback.
  - Pluggable Payment (`StripePaymentAdapter`, `MockPaymentAdapter`), Privacy-Preserving Identity (`DefaultIdentityAdapter` with VoIP blocking and salted SHA-256 hashing), and External-Issuer Webhook Bridge adapters.
  - Organizer Anti-Scalping Telemetry and immutable append-only audit trail.
- **`@ihatestubhub/web`:**
  - Next.js 15 App Router console featuring Face-Value Exchange Pool, Verified Lottery, Live QR FairPass Wallet, Browser Offline Ed25519 Gate Scanner, and Organizer Telemetry Dashboard.
