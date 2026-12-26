# ihatestubhub

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-0a6847?style=flat-square)](./LICENSE)
[![Security: Pre-Push & CI Scan](https://img.shields.io/badge/Secret_Scan-Pre--Push_%2B_CI-141311?style=flat-square)](./SECURITY.md)

**An Apache-2.0 open-source closed-loop fair-value ticketing and anti-scalping exchange engine.**

Languages: **English** | [繁體中文 (Traditional Chinese)](./README.zh-TW.md)

All versions before v1.0.0 are **Beta**. [Release upgrade testing](ROADMAP.md#release-policy) starts with the first release after v1.0.0.

**[v0.7.1 maintenance](ROADMAP.md#v071-maintenance-order) is in progress.** Keep rehearsals isolated and use synthetic data. Public rollout, live sales and v0.8 development are on hold.

---

## Small-team hosting

Run your own ticketing site with the open-source edition. The [roadmap](ROADMAP.md#small-team-priorities) keeps self-hosting independent of [optional managed hosting](docs/MANAGED_HOSTING.md). The current Beta adds customer email sign-in, [optional hosted mobile and ID verification](docs/IDENTITY.md), hosted Stripe Checkout for lottery wins and resale offers, and optional single-ticket Auto-Buy. [Stripe exchange and refund recovery](docs/DEPLOYMENT.md#stripe-exchange-and-refund-recovery) have local simulation coverage. Follow the [setup and pilot checks](docs/DEPLOYMENT.md#customer-sign-in-and-primary-checkout) before planning a paid event.

## Why This Project Exists

Secondary ticketing platforms such as StubHub, Viagogo, and Vivid Seats profit directly from artificial scarcity. Every time automated bots sweep primary box-office drops and resell a USD 45 ticket for USD 500, secondary intermediaries extract percentage commissions from both buyer and seller while fans absorb inflated prices, counterfeit risk, and lost trust.

In 2025, the Savannah Bananas (an independent baseball organization operating outside MLB) proved that scalping is not an unsolvable technical inevitability. By building an official closed-loop resale exchange with four strict rules (verified identity, 5-ticket limit, zero buyer/seller fees, and mandatory original face-value resale), they moved **89,000 resale tickets in five months**: fans paid **USD 3.93M** instead of an estimated **USD 17.63M** on traditional resale markets, saving fans **USD 13.69M** while lifting real gate attendance to **91%** and keeping 100% of first-party fan data in-house.

The barrier for independent sports teams, livehouses, indie concert promoters, and community venues is not ideology. It is engineering cost and institutional inertia: building a compliant, scam-proof, race-condition-free primary lottery and face-value exchange from scratch costs hundreds of thousands of dollars.

**`ihatestubhub` exists to make fair-value closed-loop ticketing a free, auditable, Apache-2.0 public infrastructure that any organizer can self-host or embed without surrendering fan relationships or paying rent to scalper marketplaces.**

### Non-Negotiable Principles

1. **Zero Scalper Markup:** Resale prices are enforced at the database and domain-policy layer to never exceed 100% of original paid face value (`resalePriceCapBps <= 10000`).
2. **Zero Platform Profit Fee:** The engine enforces `platformProfitCents = 0`. Organizers choose transparently between absorbing payment gateway costs (`ORGANIZER_ABSORBS`), passing exact gateway cost to the buyer (`AT_COST_PASSTHROUGH`), or splitting gateway cost (`SPLIT_AT_COST`).
3. **Zero Escrow Liability:** Inspired by the lesson of Lyte's September 2024 insolvency, the engine never holds customer deposit pools. Waitlist matching relies on pre-authorized off-session payment methods (`SetupIntent`) paired with atomic **Refund-and-Reissue**.
4. **Honest Security Boundaries:** No single barcode trick stops determined scalpers (as proven by reverse-engineered TOTP key extractors like SecureMyPass). This system layers economics, verified lotteries, anonymous waitlist matching, delayed credential reveal, and revocable Ed25519 cryptography.
5. **Jurisdiction Honesty:** Hardcoding blanket non-transferability violates state statutes in NY, CO, IL, VA, CT, and UT. Transfer rules are modeled as a jurisdiction-aware policy engine rather than illegal hardcoded locks.

### Supported Countries, Laws, Currencies, & Payment Rails

| Region / Country | Policy Preset | Currency | Payment Adapter | Statutory Rules Enforced |
| :--- | :--- | :--- | :--- | :--- |
| **United States** (Closed-Loop) | `STRICT_FACE_VALUE` (`US-GA`) | `USD` (2-dec) | Stripe | FTC 16 C.F.R. Part 464 All-In Pricing, 100% face-value cap |
| **United States** (6 Mandatory-Transfer States) | `US_TRANSFER_COMPLIANT` (`US-NY`, `CO`, `IL`, `VA`, `CT`, `UT`) | `USD` (2-dec) | Stripe | Statutory transferability allowed + FTC All-In Pricing |
| **European Union** (France, Germany, Italy, Ireland) | `EU_FRANCE_STRICT`, `EU_GERMANY_FAIR`, `EU_ITALY_NOMINATIVO`, `EU_IRELAND_STRICT` | `EUR` (2-dec) | Stripe | National resale caps (FR Art. 313-6-2, IE 2021 Act, IT AGCOM), PSD2 3DS2, GDPR Art. 17 erasure |
| **United Kingdom** | `UK_FACE_VALUE_CAP` (`UK`) | `GBP` (2-dec) | Stripe | UK face-value resale cap, upfront all-in pricing, UK GDPR Art. 17 |
| **Taiwan** | `TW_REAL_NAME_STRICT` (`TW`) | `TWD` (0-dec) | Stripe | Cultural Creative Industries Development Act §10-1 real-name KYC |
| **Japan** | `JP_ANTI_SCALP_ACT` (`JP`) | `JPY` (0-dec) | Stripe | Ticket Resale Prohibition Act mandatory statutory ticket disclosure |

---

## Live Product Showcase

| Consumer Launch Home & Instant Pass Access | Global 6-Country Face-Value Marketplace |
| :---: | :---: |
| ![FairFirst Consumer Home](./docs/assets/01-consumer-home.png) | ![Global Face-Value Marketplace](./docs/assets/02-global-marketplace.png) |
| Deep stadium-navy fan home screen with instant Game Day Ticket access, floating upcoming pass preview, and zero-markup guarantees. | Official marketplace across US, EU, UK, Taiwan, and Japan with color-coded event cards, 4-step ticket selection, and SHA-256 draw verification. |

| Game Day Dynamic QR Pass (Anti-Screenshot + Ed25519) | Manage Tickets & Live Anti-Scalping Resale Cap |
| :---: | :---: |
| **QR preview omitted to keep signed passes out of source control.** | ![Official Resale Anti-Scalping Block](./docs/assets/04-resale-markup-blocked.png) |
| Swipeable mobile entry pass (`1/7`) with moving blue anti-screenshot security beam, live short-TTL Ed25519 QR, and offline FairPass support. | Venue-grouped ticket management with one-click face-value selling; attempting a `+250%` scalper markup is blocked live by the backend engine. |

---

## How It Compares to Existing Systems

| Dimension | Traditional Secondary (StubHub) | Existing FOSS (`pretix`, `Hi.Events`, `alf.io`) | `ihatestubhub` |
| :--- | :--- | :--- | :--- |
| Primary allocation | Separate monopoly / FCFS bot race | FCFS checkout + waiting lists for expired orders | Commit-Reveal lottery by default, optional direct sales and identity limits |
| Secondary price cap | Uncapped speculative markup | Plugin / manual workflows | Ledger-locked face value (`<= 100%` original paid price) |
| Settlement model | P2P payout (KYC + 1099-K + high fees) | Manual cancel/refund | Atomic Refund-and-Reissue (< 170d native refund, >= 170d credit/payout fallback) |
| Anti-bot resale sniping | Open FCFS listing boards | N/A | Anonymous FIFO Waitlist Auto-Buy (`SetupIntent`) |
| Credential security | Static or client-TOTP (extractable) | Static QR / PDF | Open FairPass: Delayed Reveal + short-TTL Ed25519 + Offline CRL |
| License | Proprietary | AGPLv3 / GPLv3 | **Apache-2.0** (permissive commercial embedding) |

---

## System Architecture

The diagram below shows how the ticketing modules interact. The [cloud deployment diagram](./docs/MULTICLOUD.md#deployment-architecture) shows how Google Cloud, AWS and Azure route requests to the web and API containers.

```mermaid
flowchart LR
    Fan["Customer wallet"] --> Web["Company website and same-origin proxy"]
    Admin["Organizer studio"] --> Web
    Gate["Staff scanner"] --> Web
    Web --> API["Ticketing API"]
    API --> Auth["Email and optional identity relays"]
    API --> Lottery["Lottery and hosted checkout"]
    API --> Exchange["Waitlist and resale"]
    Lottery --> Stripe["Organizer's Stripe account"]
    Exchange --> Stripe
    Stripe -->|Signed callbacks| Web
    API --> FairPass["Pass issuance and admission"]
    API --> DB[("Company database")]
    API --> Redis[("Redis locks, rate limits and pilot receipts")]
    Exchange -.-> Bridge["External issuer webhook"]
```

### Key Technical Mechanisms

- **Confirmed payments and ticket issuance** · The API checks the provider's payment record before issuing a paid ticket. A return URL alone cannot establish payment. Resale records ticket replacement and the seller's refund obligation together. The organizer can track exceptions in [Finance](docs/ORGANIZER.md#review-payment-activity).
- **180-Day Refund Cliff Protection (`packages/core/src/policy.ts`):** Original charges older than 170 days automatically route to organizer store credit or a pluggable payout adapter instead of failing against card-network 180-day refund limits.
- **Open FairPass Offline Verification (`packages/core/src/fairpass.ts`):** Web clients never receive long-lived TOTP secrets. Credentials stay locked until `N` hours before event start, then issue short-TTL Ed25519-signed `FP1.*` tokens verifiable 100% offline against the event public key and Certificate Revocation List (CRL), generating signed attendance receipts for chargeback defense.
- **Zero-Dependency Local Execution:** Uses Drizzle ORM with dual-mode PostgreSQL (`node-postgres` when `DATABASE_URL` is configured, embedded `PGlite` WASM PostgreSQL otherwise) so contributors can build, test, and run the entire stack locally without Docker or external API keys.

---

## Monorepo Layout

- `packages/core` (`@ihatestubhub/core`): Jurisdiction Policy Engine, Ticket State Machine, Commit-Reveal Verifiable Lottery, and Open FairPass Ed25519 Crypto SDK (Node and Browser).
- The [pretix test bridge](docs/EXTERNAL_ISSUERS.md) verifies signed exchange notifications. Local tests simulate barcode rotation, a single-use voucher and retry after a lost response.
- `apps/api` (`@ihatestubhub/api`): Hono HTTP API (`GET /openapi.json`), Drizzle PostgreSQL ledger (`node-postgres` / embedded `PGlite`), Redis/in-memory cluster coordinator, Stripe and mock payment adapters, and OTP/Passkey RBAC auth.
- The hosted ticket pilot uses Stripe. Adyen and TapPay are test-only experiments. See [payment adapter requirements](docs/PAYMENT_ADAPTERS.md).
- `apps/web` (`@ihatestubhub/web`): Next.js App Router portal featuring the Face-Value Exchange Pool, Verified Lottery with client-side Commit-Reveal auditor, Live QR FairPass Wallet, Browser Offline Ed25519 Gate Scanner, and Organizer Anti-Scalping Telemetry Dashboard.
- `docs/research.md`: Industry teardown, scalper bypass threat model, and legal/payment analysis.
- `docs/plans/2026-12-20-fair-ticketing-mvp.md`: MVP technical implementation plan.

---

## Host a site for one team

For a persistent, free-event site, follow the [guided self-hosting installation](docs/SELF_HOSTING.md). Prepare a local Docker host, HTTPS hostname and code delivery relay. From a fresh checkout, run `npm ci` and `npm run setup`. The installer keeps private settings outside the repository, starts the web service, API, PostgreSQL and Redis, and prints the organizer sign-in link. Run `npm run setup -- status` for [local diagnostics](docs/SELF_HOSTING.md#read-the-readiness-report). After connecting your hostname, run `npm run setup -- verify` to check HTTPS and a fresh organizer sign-in.

To [pilot paid ticket sales](docs/PAID_SELF_HOSTING.md) without a hosting account, use `npm run setup -- pilot plan` to check the separate site's test settings. Run `npm run trial:paid` after building for a local rehearsal with disposable Docker services, simulated email and payments. The guided pilot accepts Stripe test credentials only.

For an opt-in [public HTTPS ticket trial](docs/PAID_SELF_HOSTING.md#public-https-ticket-trial), `npm run trial:ticket` registers a temporary Stripe sandbox webhook and opens a hosted Checkout. It checks recovery after a missed payment notification, provider redelivery and a disputed resale. This creates external test payments.

Use [`npm run trial:deployment`](docs/PAID_SELF_HOSTING.md#rehearse-a-complete-fan-purchase) to follow a fan from a real inbox through one USD 1 sandbox purchase on a disposable production stack. It checks the wallet QR, restarts the website and API, verifies signed Stripe redelivery and confirms logout.

For a [first-time operator trial](docs/FRESH_INSTALL.md#try-a-separate-host), use `npm run setup -- verify-public` on the server and sign in from a second network using a real inbox. To [rehearse a clean installation](docs/FRESH_INSTALL.md) without a domain or real mail account, use `npm run trial:install` in a trusted Git checkout with local Docker. The trial installs a committed source snapshot and removes its disposable services afterwards.

After signing in at `/organizer`, use **Get started** to [choose a website template, publish a free event and invite gate staff](docs/ORGANIZER.md#publish-your-first-free-event).

Before installing a new release, [back up and rehearse a restore](docs/SELF_HOSTING.md#back-up-and-rehearse-a-restore). The guided upgrade checks a copy of the database and retains the previous database and application images for rollback.

## Quickstart (Zero-Docker Local Development)

Use Node.js 22+ and npm 10+. The local HTTPS provider and browser rehearsals also require OpenSSL.

```bash
cp .env.example .env
npm install
npm run build
npm run typecheck
npm test
npx playwright install chromium
npm run test:e2e
```

To [time a first event](docs/ORGANIZER_TRIAL.md), run `npm run test:organizer` for the automated rehearsal. Use `npm run trial:organizer` with a first-time participant. The local task and simulated inbox support English and Traditional Chinese.

Run `npm run test:payments` to exercise [payment recovery](docs/DEPLOYMENT.md#payment-recovery-tests) locally with simulated Stripe responses. The test suite uses no payment credentials. To follow one paid order from a lottery win through the wallet and scanner, run `npm run test:e2e -- e2e/admission.spec.mts` after building and installing Chromium. See [purchase through admission](docs/DEPLOYMENT.md#purchase-through-admission) for the deployment checks.

For a [one-phone gate rehearsal](docs/VENUE_SCANNING.md#rehearse-with-one-phone), use `npm run trial:venue` with Chromium and `cloudflared`. This opt-in trial opens a temporary public HTTPS tunnel to a restricted scanner. It uses synthetic tickets and simulated payments. Run `npm run test:venue` after building for the offline fixture and access checks.

For a [two-phone outage rehearsal](docs/VENUE_SCANNING.md#rehearse-a-duplicate-across-two-phones), use `npm run trial:venue -- --two-phones`. Pair each phone to its own gate, queue the same ticket on both while disconnected and reconcile the duplicate with a supervisor after sync.

For [camera recovery and low-light entry](docs/VENUE_SCANNING.md#rehearse-camera-recovery-and-qr-expiry), use `npm run trial:venue -- --camera`. Deny camera access, restore it, reject an expired QR and admit the same test ticket once with a fresh code.

After building, run `npm run test:providers` for local Stripe SDK, [HTTPS sign-in](docs/ORGANIZER.md#verify-email-sign-in) and identity checks. It uses OpenSSL, an in-memory Stripe transport and a temporary mail relay. The optional [Stripe CLI rehearsal](docs/DEPLOYMENT.md#forward-stripe-sandbox-events-locally) creates sandbox payments and verifies signed callbacks, recovery and refunds on a local API. The [deployed checks](docs/DEPLOYMENT.md#enable-the-isolated-rehearsal) require an isolated HTTPS pilot and separate opt-ins for Stripe and email. Run `npm run check:readiness` with the private API environment to check launch settings offline. Add `-- --pilot` to check the rehearsal environment instead.

Start the interactive demo on `http://localhost:4000` with six sample events.

```bash
SEED_DEMO_DATA=true DEMO_SANDBOX_MODE=true npm run dev:api
```

Reset is disabled by default. The sandbox requires mock payments and dedicated in-memory PGlite storage. Leave `DATABASE_URL` and `PGLITE_DATA_DIR` empty. Seeding by itself does not enable reset. Resale waitlist entries reserve one seat at a time, including waitlist placements after a group lottery entry. Older multi-seat requests keep their position and require the fan to confirm one seat in Marketplace before matching resumes.

The browser suite starts isolated servers on ports 3417, 3418, 3421, 3422, 4417 and 4422. Rebuild before running it after source changes. Downloaded FairPass files can be opened offline until the displayed expiry. Reopen Tickets online for a fresh pass.

In a second terminal, start the Web portal on `http://localhost:3000`:

```bash
npm run dev:web
```

### Organizer studio · v0.7 Beta

Open [Organizer studio](http://localhost:3000/organizer) after starting the sandbox. Choose **Use demo organizer**, request a test code and sign in. Customize the website, preview it on desktop or mobile, save a private draft, publish and roll back. Open **Gate team** to create an event and invite scanners. In [Team access](./docs/ORGANIZER.md#delegate-company-access), assign a website designer, event manager, gate supervisor or finance colleague to your company. Use [Finance](./docs/ORGANIZER.md#review-payment-activity) to review unresolved payments, failed ticket issuance and seller refunds. The organizer and staff language selector works independently of the customer site and supports English, Traditional Chinese, French, German and Japanese. See the [organizer guide](./docs/ORGANIZER.md) for production sign-in and upgrade instructions.

### Multiple companies · v0.8 Beta

Run `npm run demo:companies` after building. Open [Harbor Hall](http://127.0.0.1:3450/organizer) and [Orchard Theatre](http://localhost:3450/organizer) in the same browser. One web server routes each hostname to an independent API and disposable database. See the [architecture diagram and setup guide](./docs/COMPANIES.md). Operators can [register, verify and suspend domains](./docs/COMPANIES.md#manage-company-domains) using `npm run company` and a private registry file.

For operator-assisted hosting, follow the [managed hosting guide](docs/MANAGED_HOSTING.md). Run `npm run managed:web` with a private registry, onboard organizations, inspect each stack and rehearse moves between managed hosting and the free-event installer. [Moving between separate servers](docs/MIGRATION.md) includes scanner retirement, an encrypted handoff and verified rollback. Use the [field rehearsal kit](docs/FIELD_REHEARSAL.md) to measure recovery and test two physical scanners. Operators can opt into [monthly hosting invoices and event limits](docs/SUBSCRIPTIONS.md). Hosting charges stay separate from ticket sales.

Run `npm run trial:billing` after building to [rehearse scheduled billing and recovery](docs/SUBSCRIPTIONS.md#local-checks) with an isolated venue and a loopback mail relay. The [daily timer](docs/SUBSCRIPTIONS.md#schedule-the-operator-command) and per-company invoice delivery are opt-in.

Run `npm run trial:collection` to [rehearse automatic subscription payments](docs/HOSTING_COLLECTION.md) locally. The [external check](docs/HOSTING_COLLECTION.md#external-verification-result) verified a test payment and signed callback in a dedicated Stripe sandbox. Run `npm run trial:consent` with Chromium to [rehearse organizer consent, card updates, authentication, refunds and disputes](docs/HOSTING_COLLECTION.md#rehearse-organizer-consent-locally) with simulated Stripe pages.

The [Stripe sandbox checks](docs/HOSTING_COLLECTION.md#p46-external-verification-result) covered refund recovery and signed dispute opening and closure. Winning the dispute left automatic collection paused. Use `npm run trial:dispute` to [repeat the dispute check](docs/HOSTING_COLLECTION.md#connect-for-dispute-closure). Real hosting invoices still use manual settlement.

Run `npm run trial:hosted -- --simulate` to exercise the [guided organizer walkthrough](docs/HOSTING_COLLECTION.md#guided-check-on-one-computer) locally. The [interactive Stripe sandbox trial](docs/HOSTING_COLLECTION.md#hosted-organizer-result) passed hosted card entry, replacement, a 3D Secure challenge and withdrawal before the next simulated renewal. Use `npm run trial:hosted` to repeat it with a dedicated sandbox.

For [batch provisioning and web replicas](docs/REPLICAS.md), review `npm run company -- plan` before applying new stacks. Run `npm run trial:replicas` to test activation, suspension and registry recovery across two web processes locally. Run `npm run trial:load` after building to [exercise concurrent sales, admission and registry outages](docs/LOAD_TESTING.md) with disposable PostgreSQL and Redis services. Run `npm run trial:disaster` and `npm run trial:disaster -- --gap` to [rebuild both companies and detect missing writes](docs/DISASTER_RECOVERY.md).

For a persistent single-host rehearsal, use the [company operations guide](./docs/COMPANY_OPERATIONS.md). It covers isolated Docker stacks, TLS renewal, backups and recovery. Run `npm run test:company` after building to exercise two disposable companies. One runs a simulated Stripe pilot and the other keeps the pilot disabled.

### Customize the website

Use one public JSON configuration per company to set the site name, logo, colors, typography, homepage, event artwork, navigation, footer, language, currency and visible screens. Start with the [example](./site.example.json) and follow the [customization guide](./docs/CUSTOMIZATION.md).

Import the [Matchday theme](examples/themes/matchday.json) in Studio to preview a notice and FAQ before publishing. See the [versioned theme and extension format](docs/CUSTOMIZATION.md#versioned-theme-packages).

```sh
cp site.example.json site.local.json
export SITE_CONFIG_JSON="$(cat site.local.json)"
npm run site:check
```

Export the same value in both terminals and restart the web and API processes. Keep all personal details and credentials out of this public configuration.

### Embed tickets on an existing site

Use a [drop-in event list](./examples/tickets.html), a single-event button or the browser SDK to build your own listing. Visitors select tickets on your ticketing site. The [integration guide](./docs/EMBEDDING.md) covers HTML snippets, pagination, language options and the public catalog.

Try the [WordPress shortcode and Shopify theme section](docs/EMBEDDING.md#wordpress-and-shopify). Both include a direct ticket link if the embedded view is unavailable.

### Docker Compose and cloud deployments

See the [Google Cloud, AWS and Azure guide](./docs/MULTICLOUD.md) for Terraform and local tests. To prepare separate company APIs, follow [multi-host provisioning](docs/CLOUD_PROVISIONING.md). After building, run `npm run test:cloud` followed by `npm run trial:cloud` to verify all three generated plans and repeat the local deployment.

For local Compose, generate a database password once in the ignored `.env` file. If you already have a PostgreSQL volume, set its existing password in that file before starting.

```bash
(umask 077; grep -q '^POSTGRES_PASSWORD=.' .env 2>/dev/null || printf 'POSTGRES_PASSWORD=%s\n' "$(openssl rand -hex 32)" >> .env)
docker compose up --build
```

Other cloud deployment blueprints (Render `render.yaml`, Fly.io `fly.api.toml` / `fly.web.toml`, Railway `railway.json`) and same-origin runtime proxy details are documented in [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md).

---

## Scan tickets at the venue

One camera phone per lane is enough. Before opening the doors, choose **Test scanner** in **Gate team** or on the staff assignments page. Display the practice QR on a second screen and check the camera. Test a keyboard-style reader only if the venue uses one. The practice test cannot admit guests or create queued scans.

Invited employees open [Staff sign-in](http://localhost:3000/staff) on the local demo or `/staff` on their company's HTTPS site. After accepting the invitation, they select a gate, tap **Start Camera**, scan the guest's current FairPass QR and select **Commit Entry (Staff)**. Wait for the signed receipt showing the gate and seat.

If confirmation is lost, hold the guest and choose [**Check entry status**](./docs/VENUE_SCANNING.md#when-an-online-confirmation-is-missing). Ask the supervisor to reconcile the scan before retrying online. Disconnected gates cannot see each other's scans until synchronization.

## Roadmap

The [Beta verification record](docs/BETA_VERIFICATION.md) separates automated results from field trials. Use the [operator runbook](docs/OPERATIONS.md) for self-hosted and managed installations.

[Direct ticket sales](docs/ORGANIZER.md#choose-how-to-sell-tickets) and [React components for team websites](docs/EMBEDDING.md#react-components) are available in the working Beta. Run `npm run test:fan` after building to rehearse a purchase with simulated email and payment. Use `npm run trial:fan` for a [first-time fan trial](docs/FAN_TRIAL.md) in English or Traditional Chinese. Human timing and a separate payment pilot remain open. The [two-company isolation checks](docs/plans/BETA.md#company-isolation) passed locally with simulated providers and scanners. All six [P5.2 optimized local stress runs](docs/LOAD_TESTING.md#local-measurements) reconciled orders and admissions with API p95 below 500 ms. The [sustained local profile](docs/LOAD_TESTING.md#sustained-measurements) passed after further optimization. Repeat it with an independent load generator before setting production limits. The [P5.3 local recovery drill](docs/DISASTER_RECOVERY.md#local-results) rebuilt two companies and detected a stale backup. Independent-host verification remains open. [P5.4 local provisioning](docs/CLOUD_PROVISIONING.md#local-results) passed with three API stacks and two web replicas. Live checks remain open for all three clouds.

[v0.7.0 Beta](docs/releases/v0.7.0.md) is the latest source tag. Before public rollout, repeat [staff sign-in and venue checks](ROADMAP.md#remaining-before-a-public-v07-release) at the intended site. Paid ticket sales still need [customer checkout and admission checks](ROADMAP.md#p0-launch-checks) on that deployment.

| Version | Focus |
| --- | --- |
| v0.1–v0.5 | Ticket policy, lottery and exchange, browser QR scanning, international payments and the mobile web wallet |
| v0.6.0 | Custom websites, embedded ticket widgets, browser SDK, gate receipts and locally tested cloud templates |
| **v0.7.0 · Beta** | Visual site editor with live previews, publishing and rollback, direct sales, staff invitations, event permissions, offline retry recovery and conflict review |
| **v0.8.0 · Paused** | Independent company APIs and databases, delegated roles, domain verification, export isolation and scanner retirement |
| **v0.9.0 · In development** | Versioned themes, WordPress and Shopify examples, a payment adapter guide and a pretix test bridge |
| v1.0.0 | Live provider checks, load tests, security review and recovery drills |
| v1.1.0+ | Native wallets, NFC readers and Helm deployment |

See the [full roadmap and release checks](./ROADMAP.md) and [release history](./CHANGELOG.md).

---

## Contributing & Governance

- Read [CONTRIBUTING.md](./CONTRIBUTING.md) before opening a pull request.
- Report security vulnerabilities privately via [SECURITY.md](./SECURITY.md).
- Community standards are governed by [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md).
- Release history is tracked in [CHANGELOG.md](./CHANGELOG.md).

## License

Licensed under the [Apache License, Version 2.0](./LICENSE). See [NOTICE](./NOTICE) for attribution details.
