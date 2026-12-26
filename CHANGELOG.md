# Changelog

All notable changes to `ihatestubhub` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

All versions before v1.0.0 are **Beta**. See the [release policy](ROADMAP.md#release-policy) for the upgrade testing schedule.

## [Unreleased]

- Direct and lottery checkout recovery now checks existing sessions before the event. Repeated refund notifications use the provider record to reconcile late failures and lost responses.
- Interrupted exchanges keep the seat reserved until the payment outcome is verified. The ticket swap and seller obligation commit together. See [payment recovery](docs/DEPLOYMENT.md#recover-an-interrupted-payment) for unresolved payments and older holds.
- Exchange recovery checks the buyer's ticket limit again after a transfer. A mismatched Adyen payment reference leaves the seat on hold for review.
- Closed primary sales and new lottery actions at event start. Exchange offers respect their own closing time. Payment recovery continues after sales close.
- Organizers can select a venue time zone, resolve repeated local times and see when a clock change skips a time. Event posters, embeds and tickets follow the venue clock.
- Separated offline queues by site, employee, event, gate and scanner mode. Added [recovery instructions](docs/VENUE_SCANNING.md#recover-a-queue-on-a-shared-scanner) for earlier queues.
- Added keyboard navigation, focus return in purchase and ticket dialogs, and localized labels for ticket selection and quantity controls.
- Limited bulk ticket, lottery and transfer reads to the disposable demo. [Private installations](docs/IDENTITY.md#ticket-data-and-account-erasure) use the authenticated wallet. Public exchange summaries now return counts. Incoming transfers show the event and seat. Creating a transfer returns its ID, status and expiry.
- Added confirmation before account erasure. Erasure cancels pending incoming transfers, removes recipient contact details, revokes sessions and preserves order and admission history. Accepting a transfer now clears its recipient address immediately.
- Transfer invitations disappear at the claim deadline. The next recovery pass returns eligible seats to their senders with new credentials. Previously issued codes remain invalid.
- Serialized competing transfers, pool listings and admissions. Online and synchronized scans check previous admissions across replacement tickets. Exchange settlement now checks the original payer and keeps the seat reserved during payment.
- A seller can relist after withdrawing. Prior withdrawals stay in the audit history and cannot cancel the new listing. Invalidated manual offers fail before opening checkout.

## [0.7.0] - 2026-12-23

This [Beta source tag](docs/releases/v0.7.0.md) includes organizer self-service, direct sales and offline gate operations. [Public rollout checks](ROADMAP.md#remaining-before-a-public-v07-release) remain open.

- Added English and Traditional Chinese rehearsals for [first-time organizers](docs/ORGANIZER_TRIAL.md) and [first-time fans](docs/FAN_TRIAL.md). A purchase counts only once payment is confirmed and the matching ticket is visible.
- Preserved the fan's language on return from checkout. Added coverage for cancelled payments, retries and duplicate callbacks.
- Added scanner recovery after a lost admission confirmation and field checks for rotating QR codes, camera permissions and two disconnected phones scanning one ticket.

### Additional Beta changes

- Added [versioned theme packages](docs/CUSTOMIZATION.md#versioned-theme-packages), a Matchday example and [WordPress and Shopify integrations](docs/EMBEDDING.md#wordpress-and-shopify).
- Added [payment adapter checks](docs/PAYMENT_ADAPTERS.md) and an [exchange-only pretix test bridge](docs/EXTERNAL_ISSUERS.md). Unconfirmed issuer replacements stay unavailable at the gate. Adyen and TapPay experiments reject production and live settings and flag unconfirmed seller refunds for review.
- Reduced database round trips for reservations and gate entry. Scoped admission locks the assignment and ticket before committing the ticket change, signed receipt and audit entry together.
- Fixed non-root API startup after private checkout extraction. Expanded relay outage and admission tests for staff and fans.
- Added [a paid migration rehearsal](docs/PAID_MIGRATION.md), [hosting cost comparisons](docs/MANAGED_HOSTING.md#compare-measured-and-actual-costs), a [billing timer rehearsal](docs/SUBSCRIPTIONS.md#billing-timer-rehearsal) and [sustained local traffic](docs/LOAD_TESTING.md#sustained-local-traffic).
- Added the [operator runbook](docs/OPERATIONS.md) and [Beta verification record](docs/BETA_VERIFICATION.md).

### Optional managed hosting
- Added an [interactive organizer trial](docs/HOSTING_COLLECTION.md#guided-check-on-one-computer) with separate diagnostics for card replacement and payment checks. The [operator-confirmed Stripe sandbox run](docs/HOSTING_COLLECTION.md#hosted-organizer-result) verified two card approvals, a signed payment with a 3D Secure challenge and withdrawal before renewal. A separate local simulation exercises the workflow without Stripe credentials.
- Added [batch provisioning and private web replica lookups](docs/REPLICAS.md). Operators can preview new companies, retry incomplete builds and suspend an existing site during a batch. Web replicas reject stale or unavailable registry responses.
- Added a [guided Stripe sandbox check](docs/HOSTING_COLLECTION.md#connect-for-dispute-closure) with hidden credential prompts and a read-only preflight. The operator reported that signed dispute closure passed and collection stayed paused after a win.
- Fixed Stripe disputes arriving before a hosting payment response. The [external recovery trial](docs/HOSTING_COLLECTION.md#p46-external-verification-result) verified refund recovery and a signed dispute opening with a restricted test key. Unverified dispute outcomes block collection and refunds.
- Added an [opt-in Stripe recovery trial](docs/HOSTING_COLLECTION.md#verify-recovery-callbacks) and local CI coverage. A verified late bank rejection now corrects the displayed hosting refund total without retrying the payment or refund.
- Added a [private organizer rehearsal](docs/HOSTING_COLLECTION.md#rehearse-with-an-organizer) for monthly payment consent, card replacement, withdrawal, bank authentication and operator-reviewed refunds. Disputes pause collection. `npm run trial:consent` checks the browser flow locally with simulated Stripe pages.
- Added [optional automatic hosting collection](docs/HOSTING_COLLECTION.md) for synthetic companies in a dedicated Stripe sandbox. `npm run trial:collection` checks signed callbacks, duplicate delivery, payment recovery and cancellation locally. A [separate external check](docs/HOSTING_COLLECTION.md#external-verification-result) confirmed one test payment and no duplicate. Manual billing remains the default.
- Updated the Stripe sandbox scripts for current card setup requests. The hosting trial accepts temporary sandbox keys without balance access. Privacy checks now flag these keys, claim links and CLI profiles.
- Added [scheduled hosting invoices](docs/SUBSCRIPTIONS.md#schedule-the-operator-command), opt-in HTTPS mail delivery, receipt matching and private billing snapshots. `npm run trial:billing` rehearses missed months, a lost relay acknowledgement, cancellation and recovery during admission.
- Added [monthly hosting subscriptions](docs/SUBSCRIPTIONS.md), a private company overview, manual invoice settlement and a read-only **Hosting** tab with JSON export. Overdue invoices, cancellation and monthly limits pause only new event creation. Self-hosted sites remain independent.
- Added a [timed migration rehearsal](docs/FIELD_REHEARSAL.md) with separate local and operator-led results. It measures total interruption and rollback time, then checks gate re-entry on a committed reverse transfer.
- Added [protected migration between separate servers](docs/MIGRATION.md) for guided free-event sites in either direction. Operators can stage an encrypted copy, verify activation and return to the original server if the records still agree.
- Added [scanner retirement](docs/VENUE_SCANNING.md#retire-scanners-before-moving-servers), an audit entry and supervisor status. Both migration workflows require closed assignments and reconciled, retired devices.
- Added [operator-assisted hosting](docs/MANAGED_HOSTING.md) with a shared loopback web process, private per-company mail setup, route and stack diagnostics, and resource estimates from operator-supplied rates.
- Added offline staging between guided self-hosting and managed hosting for free-event sites on the same host. The operator reviews an inactive copy before selecting it. Original databases remain available.

### Website templates and organizer onboarding
- Simplified the [first-event guide](docs/ORGANIZER.md#publish-your-first-free-event) with one primary editor action at a time, editable address suggestions and a check for hidden listings. Organizers can open the live site immediately after publication and invite gate staff later.
- Added Live music, Performing arts and Community templates with locally served artwork, editable text in five languages, private drafts and undo.
- Added an [administrator guide](docs/ORGANIZER.md#publish-your-first-free-event) in the studio for publishing a free event and inviting gate staff. The guide can resume the invitation after a reload in the same tab.
- Added [timed local organizer trials](docs/ORGANIZER_TRIAL.md) with independent public visibility checks and separate reports for automated rehearsals and first-time participants.

### Guided self-hosting
- Added [clean installation and upgrade trials](docs/FRESH_INSTALL.md) from committed source archives. The new `npm run setup -- verify` checks the HTTPS site and requires a fresh organizer code sign-in against the installed database.
- Added [`npm run setup -- verify-public`](docs/SELF_HOSTING.md#public-operator-check) for public DNS and certificate checks with operator-confirmed inbox delivery and access from a second network.
- Added `npm run setup` for a [single-team free-event installation](docs/SELF_HOSTING.md) with persistent PostgreSQL, Redis and a loopback web service. The installer generates private credentials outside the checkout. Operators supply HTTPS and a code delivery relay.
- Added status and stop commands and a disposable Docker test for organizer sign-in and restart.
- Added [readiness diagnostics](docs/SELF_HOSTING.md#read-the-readiness-report) to setup and status. The report identifies stopped services, outdated API settings and organizer access issues with fixes and retry commands.
- Offline launch and pilot checks now distinguish optional providers from configuration errors and print the command to retry.
- Added [guided backup, restore, upgrade and rollback](docs/SELF_HOSTING.md#back-up-and-rehearse-a-restore). Upgrades migrate a database copy and check published settings, tickets and signed admissions before saving the new selection.

### Purchase through admission
- Added a [local HTTPS browser rehearsal](docs/DEPLOYMENT.md#purchase-through-admission) with separate organizer, buyer and gate staff sessions. It resumes an interrupted purchase, repeats the callback and return, scans the wallet QR and checks that one signed admission survives a duplicate scan.

### Hosted identity verification
- Organizers can connect [private SMS and government ID relays](docs/IDENTITY.md) independently. Email-only events need no additional service. Customers can start a check in Account or during ticket review.
- The API binds results to a customer and company, rejects duplicate identity claims and applies expiry and revocation to ticket eligibility. Back up the database before upgrading all replicas. Startup adds `identity_checks` and `identities.verification_expires_at`.

### Pilot verification
- Added `npm run check:readiness` for offline launch and pilot configuration checks. The opt-in pilot requires a matching HTTPS origin, PostgreSQL and Redis. Leave `PROVIDER_PILOT` disabled on sales sites.
- The Stripe rehearsal now requires signed checkout expiry, refund and dispute callbacks. The API rejects events from the wrong Stripe mode and keeps synthetic pilot receipts separate from orders and disputes.
- Added `npm run test:providers` for local Stripe and email checks. [Separate sandbox commands](docs/DEPLOYMENT.md#provider-sandbox-checks) can verify a test account or an organizer's inbox.
- Ticket claims, resale and transfers recheck the event’s identity policy. Ineligible waitlist accounts no longer block the next eligible fan. Auto-Buy stops confirming payments after verification lapses.

### Payment recovery
- Repeating an Auto-Buy cancellation after losing the response succeeds for the original buyer. An active reservation still blocks cancellation.
- The API now queues signed disputes that arrive before an order, freezes refunds under review and keeps a verified refund reference when a dispute interrupts processing. Refund failures reported after a dispute retain the hold.
- Webhook verification accepts overlapping Stripe signatures during secret rotation. Run [the local recovery tests](docs/DEPLOYMENT.md#payment-recovery-tests) before a provider rehearsal.

### Organizer payment dashboard
- Administrators and finance staff can search company payment activity, inspect failed ticket issuance and track refunds in [Finance](docs/ORGANIZER.md#review-payment-activity). Only administrators can recheck existing provider records. Each attempt records its operator and outcome.
- The API persists failed issuance and interrupted checks. Local tests cover provider outages, process restarts, simultaneous callbacks and recovery without a duplicate charge.

### Stripe exchange
- Customers can accept a manual offer through hosted Checkout or opt in to a single purchase with a displayed maximum. They can withdraw Auto-Buy in Tickets before a match.
- A verified charge creates the replacement ticket and the seller refund obligation in one transaction. Customers can review pending payments and refunds in Tickets. The worker reconciles lost responses and holds unresolved refunds for review. Duplicate disputes no longer trigger repeated risk penalties.
- Upgrade API replicas together and configure Stripe refund events. See [exchange setup and recovery](docs/DEPLOYMENT.md#stripe-exchange-and-refund-recovery). Verification so far uses local simulations.

### Customer sign-in and primary checkout
- Customers enroll by verifying their email and can sign out or resume a session. Event organizers can explicitly accept email verification in place of SMS on eligible presets.
- Stripe lottery claims now use hosted Checkout. The server verifies payment before issuing tickets and handles repeated delivery. Stripe resale now keeps the seat reserved until payment or expiry is confirmed.
- Private production deployments reject simulated charges and direct registration with self-reported identity data. Stripe installations require a public HTTPS `WEB_ORIGIN` and updated webhook subscriptions. See the [upgrade and pilot checks](docs/DEPLOYMENT.md#customer-sign-in-and-primary-checkout).

### Changed
- Only administrators can configure issuer webhooks. Event responses omit webhook URLs. Event creation records the signed-in operator in the audit log.

### Added
- [Company operations](docs/COMPANY_OPERATIONS.md) for local Docker provisioning, certificate hooks, expiry checks, and restoring a PostgreSQL backup to a separate database before switching over. The recovery drill checks site data, ticket purchases, gate admissions and company isolation.
- [Platform administration](docs/COMPANIES.md#manage-company-domains) with an optional managed registry. Operators can register domains, verify TXT records and TLS certificates, and suspend or restore a company without restarting the shared web service.
- [Multi-company preview](docs/COMPANIES.md) with an exact hostname registry, separate APIs and databases, company-specific sessions and Redis keys. Run `npm run demo:companies` for a disposable local installation.
- [Team access](docs/ORGANIZER.md#delegate-company-access) for company administrators, website designers, event managers, gate supervisors and read-only finance staff. Access changes are audited and invalidate prior sign-ins.
- Finance summaries show paid orders, gross charges, held balances and disputed balances by event and currency.
- The event editor starts with the company’s published currency and follows site rollback.
- [Organizer studio](docs/ORGANIZER.md) with theme presets, mobile and desktop preview, public JSON import/export, section ordering, navigation, image uploads, private drafts, publication and rollback.
- Single-tier event creation, email sign-in through an operator-supplied relay, 48-hour invitations, assigned gates and staff revocation.
- Device reports and supervisor review of rejected offline scans. Optional sign-in secret references for Google Cloud, AWS and Azure.
- A local scanner test for cameras and keyboard-style readers with a downloadable practice QR. Staff can test devices without recording attendance.
- Automated checks for production sign-in over local HTTPS and simultaneous offline submissions from two gates.
- Independent language selection in the organizer and staff workspaces. The assigned scanner shows gate data freshness and offline instructions.

### Fixed
- Retrying a saved offline scan after a lost response clears that queue item without another admission or a false conflict. Independent scans still trigger duplicate review.
- The staff scanner stops when the server reports a revoked assignment or an expired session. Pending scans stay in the original browser profile.

### Changed
- Existing gate staff require accepted assignments outside the sandbox. Organizer telemetry is restricted to organizers. Direct cross-origin clients must configure `WEB_ORIGIN`. The first-party web proxy is the default.
- OTP verification limits attempts and prevents simultaneous redemption. Production requires an email relay for OTP sign-in.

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
