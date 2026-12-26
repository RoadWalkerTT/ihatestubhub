# Cloud & Self-Hosting Deployment Guide

For one team running free events, start with the [guided self-hosting installer](SELF_HOSTING.md). It provides a persistent production-mode Docker installation with a private API and a loopback web port. Follow the [backup and upgrade guide](SELF_HOSTING.md#back-up-and-rehearse-a-restore) before changing releases. The development Compose setup below runs a separate demo.

For Google Cloud Run, AWS ECS Fargate and Azure Container Apps, see the [deployment architecture diagram](MULTICLOUD.md#deployment-architecture) and [local verification steps](MULTICLOUD.md#local-verification).

For multiple companies on one web service, follow the [company routing guide](COMPANIES.md). The standalone instructions below apply when both company settings are empty.

For a standalone organizer-branded website, set `SITE_CONFIG_JSON` on both services and follow the [customization guide](CUSTOMIZATION.md). This setting is public. Keep all credentials separate.

`ihatestubhub` ships with a **runtime same-origin API proxy** (`/api-proxy/[...path]`) inside `@ihatestubhub/web`. That means:

1. You never need to rebuild the Next.js Docker image when changing the backend API URL.
2. First-party `HttpOnly` session cookies (`fth_session`) work cleanly over HTTPS without cross-origin cookie blocking.
3. Internal cluster networking (Docker Compose, Fly.io 6PN, Kubernetes Services) works directly via `API_INTERNAL_URL`.

---

## Option 1: Render Blueprint (1-Click Full Stack)

This repository includes [`render.yaml`](../render.yaml), which provisions:
- An isolated, in-memory PGlite database for the interactive demo. All demo state is lost on restart.
- `ihatestubhub-api` (Hono API with `/health` check and auto-generated secrets)
- `ihatestubhub-web` (Next.js portal proxying to `ihatestubhub-api`)

The blueprint is for a public demo with mock payments. It enables OTP previews and reset explicitly. For an existing deployment with persistent data, keep the database, disable `DEMO_SANDBOX_MODE` and `SEED_DEMO_DATA`, and use a separate service for demos. Sandbox startup rejects any configured database URL or PGlite data directory.

Steps:
1. Fork or push this repository to GitHub.
2. In Render Dashboard, select **New -> Blueprint**, choose your repository, and apply `render.yaml`.
3. `/api-proxy/[...path]` automatically normalizes Render's `host:port` internal address into `http://<host>:<port>` with zero manual configuration required.

---

## Option 2: Fly.io (Private 6PN Networking)

Deploy the API first, attach managed Postgres (or keep embedded PGlite for ephemeral demos), then deploy the Web portal:

```bash
# 1. Deploy API
fly launch --config fly.api.toml --copy-config --no-deploy
fly secrets set IDENTITY_PEPPER="$(openssl rand -hex 32)" STRIPE_WEBHOOK_SECRET="$(openssl rand -hex 32)" EXTERNAL_ISSUER_WEBHOOK_SECRET="$(openssl rand -hex 32)"
fly deploy --config fly.api.toml

# 2. Deploy Web Portal (talks to API over Fly private network)
fly launch --config fly.web.toml --copy-config --no-deploy
fly deploy --config fly.web.toml
```

---

## Option 3: Railway

1. Create a new Railway project with two services pointing at this repository plus a Railway PostgreSQL plugin (and optional Redis plugin):
   - **API Service:** Dockerfile `apps/api/Dockerfile`, attach `DATABASE_URL` and optional `REDIS_URL`. Set `IDENTITY_PEPPER`, `STRIPE_WEBHOOK_SECRET` and `EXTERNAL_ISSUER_WEBHOOK_SECRET` as secret variables.
   - **Web Service:** Dockerfile `apps/web/Dockerfile`, set `API_INTERNAL_URL=http://${{api.RAILWAY_PRIVATE_DOMAIN}}:4000`.

---

## Option 4: Local Docker Compose

Compose binds to loopback and uses development mode with mock payments. Store a URL-safe `POSTGRES_PASSWORD` in the ignored `.env` file. For a new volume, use the [password generation command in the README](../README.md#docker-compose-and-cloud-deployments). For an existing volume, supply its current password.

```bash
docker compose up --build -d
```

Services:
- Web Portal: `http://localhost:3000`
- API + OpenAPI 3.1 Spec: `http://localhost:4000/openapi.json`
- PostgreSQL 16 + Redis 7 pre-wired with health checks.

---

## Customer sign-in and primary checkout

**Pilot scope** · Customer email sign-in, primary lottery purchases and Stripe exchange have local regression coverage. The [assisted organizer login](FRESH_INSTALL.md#assisted-mobile-sign-in) and [hosting subscription sandbox](HOSTING_COLLECTION.md#hosted-organizer-result) covered separate workflows. Customer email and ticket payments still need their own [P0 pilot checks](../ROADMAP.md#p0-launch-checks). Keep the pilot in test mode. Adyen and TapPay each need end-to-end customer authorization and settlement testing before use.

### Prepare an isolated pilot

For one team, the [guided ticket pilot](PAID_SELF_HOSTING.md) creates its own website, API, PostgreSQL and Redis with test mode enabled. Start with `npm run setup -- pilot plan`. Follow the same webhook and customer checks below. Use fresh test data and keep your free installation separate.

1. Back up the database. Upgrade all web and API replicas together. Startup adds a pending signup email to `auth_challenges` and creates `hosted_checkouts` and `exchange_payments`. It also adds `attempted_at` to `pending_settlements`. Reconcile existing orders with provider records before upgrading. This change cannot establish that earlier orders were paid.
2. Disable seeding and sandbox access. Configure the [private mail relay](ORGANIZER.md#configure-a-real-deployment). Customers request a code from **Account**. A verified address creates a fan account with email access only. Confirm that the [event identity requirements](ORGANIZER.md#customer-access) match the checks your team can perform.
3. For Stripe test mode, set the API's `PAYMENT_PROVIDER` to `stripe`. Supply the test API credential as `STRIPE_SECRET_KEY` and the endpoint signing secret as `STRIPE_WEBHOOK_SECRET` using private runtime settings. Set `WEB_ORIGIN` to the exact customer-facing HTTPS origin, without a path or trailing slash. The [company CLI](COMPANY_OPERATIONS.md#provision-a-persistent-company) derives it from the registered hostname. Keep the wallet enabled. The default mock provider supports free claims in private production mode and refuses simulated charges.
4. Configure a Stripe webhook destination at `/api-proxy/webhooks/stripe` on that company's HTTPS site. A direct API endpoint uses `/webhooks/stripe` with its company prefix when applicable. Preserve the raw body and `Stripe-Signature` header. Subscribe to `checkout.session.completed`, `checkout.session.expired`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `refund.created`, `refund.updated`, `refund.failed` and `charge.dispute.created`. See [Stripe's fulfillment guidance](https://docs.stripe.com/checkout/fulfillment).
5. Run a test lottery and claim a winning allocation from **Tickets**. Close checkout before paying, resume the same session, complete payment, replay the webhook and confirm one order and the expected number of tickets. Scan a ticket twice and confirm only one admission. Also test a declined or delayed payment and confirm the wallet stays empty until payment succeeds.

### Provider sandbox checks

After `npm run build`, choose the check for your environment. Both readiness commands read the API process environment. They report setting names and exit with a nonzero status on failure without printing values or contacting services. The CLI does not load a project `.env` file.

| Command | What it checks |
| --- | --- |
| `npm run test:providers` | Local Stripe SDK fixtures, signed webhook handling and [production sign-in](ORGANIZER.md#verify-email-sign-in) with temporary HTTPS mail and identity relays. Requires OpenSSL. CI uses this mode. |
| `npm run check:readiness -- --pilot` | Private rehearsal configuration, including explicit opt-in, HTTPS origin, disabled demo features, PostgreSQL, Redis and provider settings. |
| `npm run check:readiness` | Launch settings for free events or Stripe sales. Requires email delivery and rejects pilot mode and Stripe test keys. |

Look for `[FIX]` lines, correct the named settings in the private API environment and repeat the command printed for your target. Keep `--pilot` on an isolated rehearsal. `[PASS]` indicates a valid configuration check. `[OPTIONAL]` identifies a service you can leave disabled, such as paid checkout for free events or SMS and government ID for email-only events. If you enable an identity relay, supply both its HTTPS URL and token. Remove both settings to disable it.

For a guided single-team installation, use [`npm run setup -- status`](SELF_HOSTING.md#read-the-readiness-report) to check saved settings and running services together. Keep the private instance file outside the checkout.

Inside the API image use `node scripts/check-readiness.mjs` with the same optional `--pilot` flag. These checks validate configuration only. Verify connectivity, account permissions, inbox delivery and webhook signatures separately.

#### Forward Stripe sandbox events locally

Run this optional check before the public pilot. It makes real requests to a dedicated **test** account and creates four USD 1.00 sandbox payments. It leaves one buyer payment and one disputed probe in test history. Use a disposable account isolated from ticket sales and hosting subscriptions.

1. Build the project and install the [Stripe CLI](https://docs.stripe.com/stripe-cli) on your path or under `node_modules/.stripe-cli`. The listener uses a temporary profile and binds to loopback. It needs access to [forward events](https://docs.stripe.com/cli/listen), read the account and test card, and manage test customers, Checkout Sessions, SetupIntents, PaymentIntents and refunds.
2. Supply `TICKET_TRIAL_ACCOUNT_ID` and `TICKET_TRIAL_TEST_KEY` through a private environment. Confirm the account ID independently. Keep keys, account details and claim links out of source control, terminal history and logs. The command rejects live keys and checks the account and test card before writes. It can detect exact credential reuse only for settings in its environment.
3. Run `npm run test:providers -- --stripe-forwarded`. Check all three signed events, two reservation expiries, a missed callback, a lost paid response, ticket replacement and the seller refund. The command reopens disposable PGlite databases during recovery and checks repeated delivery using the original signatures. It deletes test customers on completion. Review [the recorded results and limits](PAID_SELF_HOSTING.md#external-provider-results).
4. If the command stops, inspect Stripe's test records before retrying. Check open sessions, customer cleanup, payments and refunds. Each new run creates new test records. Remove the trial credentials from the private environment afterwards.

The forwarding check does not register or test a public endpoint. To verify hosted Checkout, a registered webhook, fresh provider redelivery and a seller dispute hold, follow the [temporary public HTTPS trial](PAID_SELF_HOSTING.md#public-https-ticket-trial). Then run the checks below on the intended isolated site. The deployed command still checks the configured destination and balance.

#### Enable the isolated rehearsal

1. Use a dedicated company, database, Redis namespace and test data. Set `PROVIDER_PILOT=true` on its production-mode API only. Supply `WEB_ORIGIN` as the exact HTTPS site origin without a trailing slash. Configure email, Stripe test mode or both. See [company settings](COMPANY_OPERATIONS.md#configure-the-website-and-sign-in) or [cloud settings](MULTICLOUD.md). Pilot startup rejects live Stripe keys.
2. Run the offline pilot check in the API environment. In a separate private client environment set `PILOT_WEB_ORIGIN` to the same HTTPS origin. Confirm the hostname belongs to your test company. Keep keys, addresses and codes out of commands, logs and committed files.
3. Choose one external command below. Each checks `/api-proxy/health`, `/api-proxy/ready` and `/api-proxy/api/pilot` before sending mail or creating test payments. Redirects, mismatched origins, a disabled provider or unavailable dependencies stop the run. Pilot endpoints are absent by default.

#### Stripe test account

1. Configure the [webhook destination and subscriptions](#prepare-an-isolated-pilot). Supply `PILOT_STRIPE_TEST_KEY` privately for the same [Stripe sandbox](https://docs.stripe.com/keys) as the API. The client needs read access to the balance and webhook endpoints and permission to manage test customers, Checkout Sessions, SetupIntents, PaymentIntents and refunds. The API must be able to retrieve the disputed PaymentIntent.
2. Run `npm run test:providers -- --stripe-sandbox`. The check verifies [test mode](https://docs.stripe.com/api/balance/balance_retrieve) and the [destination](https://docs.stripe.com/api/webhook_endpoints/object) before writing. It creates, retries and expires a Checkout Session, confirms a USD 1.00 off-session test payment, verifies its refund by ID and removes the temporary customer. A separate USD 1.00 [dispute test payment](https://docs.stripe.com/testing#disputes) remains in the sandbox.
3. The client polls for up to 40 attempts, three seconds apart, for signed `checkout.session.expired`, `refund.created` and `charge.dispute.created` callbacks matching that run. The API stores only receipt fingerprints in company-scoped Redis for 15 minutes. Repeated deliveries are safe. The synthetic references create no orders, tickets or dispute holds.
4. A missing callback fails the check. Inspect the destination, signing secret, subscriptions and [delivery history](https://docs.stripe.com/webhooks#event-delivery-behaviors) before retrying. A new run creates new test payments. Complete a test purchase through the site and repeat the [payment recovery scenarios](#payment-recovery-tests) on actual test orders to verify fulfillment and holds.

#### Test inbox and customer identity

1. Use a private HTTPS pilot with demo access disabled and the [mail relay](ORGANIZER.md#configure-a-real-deployment) configured. Set `PILOT_INBOX` to a dedicated test mailbox that you control. The check sends one email and can create a persistent customer account.
2. Run `npm run test:providers -- --email-sandbox` in a private interactive terminal. Enter the six-digit code at the hidden prompt within five minutes. The check verifies the address, customer role, stored level, secure cookie, code replay rejection and logout.
3. The default expected level is `EMAIL_ONLY`. For an independently verified test account set `PILOT_EXPECTED_LEVEL` to `SMS_CARRIER_VERIFIED` or `GOV_ID_KYC`. These checks read the stored level. They cannot establish phone ownership or validate documents. Connect the [hosted identity relay](IDENTITY.md) and verify successful, failed and revoked checks with your own identity service before opening a restricted event.

#### Verify separate staff inboxes

Use this exercise to check staff access independently of ticket sales. A complete run needs six independently accessible inboxes, one for each role below. A smaller run can cover the administrator and selected staff. Report only the roles actually checked. Confirm with the participants that the addresses do not forward to a common inbox. The tool rejects duplicate addresses, plus tags and common Gmail aliases, but it cannot inspect mail routing.

| Role | Expected access |
| --- | --- |
| Organizer administrator | Members, site settings, gate assignments, finance and event creation |
| Site designer | Site settings |
| Event manager | Event creation |
| Gate supervisor | Gate assignments for the organizer |
| Finance | Finance reports |
| Gate staff | Personal assignments and acceptance of the test gate invitation |

1. Run `npm run build` and `npm run test:providers` first. The local HTTPS rehearsal simulates the provider and uses synthetic inboxes.
2. Use a fresh, disposable host with a valid HTTPS certificate. Restrict access to the operator, including the API proxy. Set up a verified sending subdomain and a [Resend relay](../scripts/resend-relay.mjs) on private HTTPS with a sending-only key and one approved recipient per role. Keep the management key off the host. Allow one send per inbox and keep addresses, codes, provider responses and cookies out of logs.
3. The [staff fixture](../scripts/staff-mail-site.mjs) exports `createStaffMailSite`. Supply the HTTPS origin, ordered roles, addresses keyed by role, private relay URL and bearer token. Run in production mode on loopback with the `ticket-pilot` company route. It provisions only the administrator and one free test event in a new in-memory database. The fixture's marker route exists only in that process. Never expose this fixture on a live installation.
4. Use [`staffMailTrial`](../scripts/role-mail-trial.mjs) with the same roster and origin. Get the expected event ID and proof through the private deployment channel. Supply a same-origin HTTPS transport that refuses redirects, a hidden prompt per role, private relay mode controls and a status callback. Verify that the marker matches before the first send. The trial checks delivery failure and redirect rejection, then restores the relay and grants access only to the selected roles.
5. Have the authorized operator enter each code privately. Record provider acceptance, receipt and successful login separately. Code entry time includes the operator's response time. The check verifies the role, tests allowed and denied operations, rejects code reuse and revokes each session. The event creation probe uses an invalid payload so no additional event is created.
6. Run the fixture's `verify()` to reconcile consumed codes, revoked sessions and any accepted gate invitation. Call `close()` even on failure. Remove the temporary keys, sending domain and trial DNS records, then release the host and its storage. Keep only aggregate results. Provider history may remain.

#### Staff inbox staging result

**2026-12-23 UTC** · An operator confirmed six independent staff inboxes and entered the codes privately. A temporary Vercel hostname pointed to an 8 GB Google Cloud VM in Hong Kong. The test used the production web proxy, the API in production mode, a disposable in-memory database and a private HTTPS relay with a Resend key restricted to the temporary sending domain. No payment account was involved.

Five anonymous requests returned HTTP 404. The operator verified the test site's marker over HTTPS against the value obtained through the private deployment channel. A simulated relay outage and a redirect both failed without issuing a session or sending mail. Once delivery resumed, Resend accepted one message per role. All six sign-ins succeeded. The 36 role checks covered five read operations and the event creation permission for each account.

| Role | Request to acceptance response | Request to code entry | Access, replay rejection and logout |
| --- | ---: | ---: | --- |
| Organizer administrator | 428 ms | 50.5 s | Passed |
| Site designer | 394 ms | 67.8 s | Passed |
| Event manager | 357 ms | 94.6 s | Passed |
| Gate supervisor | 386 ms | 67.3 s | Passed |
| Finance | 346 ms | 24.9 s | Passed |
| Gate staff | 333 ms | 15.5 s | Passed |

Acceptance includes the API and relay round trip. Code entry includes time spent checking the inbox and typing. The trial did not measure inbox arrival time separately. The operator attested to mailbox independence. The server verified the matching accounts, six consumed codes, six revoked sessions, one accepted gate assignment and one unchanged test event. Repeat the sign-in check on the intended deployment before launch.

The temporary sending domain and both trial keys were removed. The five temporary DNS records were deleted and all five original records matched the baseline. The temporary project had no instances, disks, reserved addresses or snapshots 11 minutes 37 seconds after the VM request. Google Cloud reported `DELETE_REQUESTED` for the project. Local trial files and SSH credentials were removed. Provider history and delivered messages may remain.

#### Rehearse Resend delivery for seven roles

Use a fresh, disposable paid pilot. Keep its website private to the participants and expose the signed Stripe callback separately. The [organizer sign-in checks](ORGANIZER.md#verify-email-sign-in) also apply to installations using another mail provider.

1. Verify a dedicated sending subdomain in [Resend](https://resend.com/domains). Add the required DKIM and SPF records for that subdomain only. Leave existing mail routing and root-domain records in place. Wait for verification before starting a timed deployment.
2. Give the private HTTPS relay a sending-only key restricted to the verified subdomain. Keep DNS credentials and any temporary account-management key on the operator's machine. Give the ticket API only the relay URL and an independent bearer token. Keep addresses, codes and secrets out of logs, screenshots and version control.
3. Approve one distinct address each for a fan, the organizer administrator, site designer, event manager, gate supervisor, finance member and gate staff member. Seven plus aliases on one mailbox can check role assignment and code redemption. They provide evidence for just one inbox provider.
4. Start with only the administrator provisioned. Complete [one fan purchase](PAID_SELF_HOSTING.md#rehearse-a-complete-fan-purchase), restart the application, verify signed redelivery and sign out. Then simulate relay unavailability and a redirect in staging. Both requests must fail without a code, a session or provider details.
5. Restore delivery. Sign in as administrator and grant the four team roles and an event-specific gate invitation. Redeem each code in a separate session, confirm the assigned role, reject code reuse, sign out and check revocation. Accept the invitation as gate staff. Record provider acceptance, inbox receipt and successful verification separately. Time to enter a code includes human response time.
6. Remove the test endpoint, revoke trial keys and remove the trial sending domain and its DNS records. Remove the website record before releasing the address. Verify that temporary storage, servers and any disposable project are gone or scheduled for deletion. Provider history may remain.

`npm run test:providers` runs this relay and staff flow offline. [The relay](../scripts/resend-relay.mjs) accepts one provider attempt per approved address for the life of the process, even on a timeout. Check provider history before authorizing another attempt. [The role rehearsal](../scripts/role-mail-trial.mjs) requires an operator-supplied HTTPS transport, private code prompt and relay controls. It creates persistent grants on its target. Use a disposable site and destroy it after the test.

### Purchase through admission

Prepare the scanner with the [one-phone rehearsal](VENUE_SCANNING.md#rehearse-with-one-phone) using isolated orders. The operator sees each signed admission, the duplicate count and outstanding retirements. Repeat on the intended installation using its own payment sandbox and assigned gate staff.

**Local regression** · Build the workspaces and install Chromium and OpenSSL. Run `npm run test:e2e -- e2e/admission.spec.mts`. The full browser suite covers both direct and lottery purchases. Each case interrupts checkout, resumes the same reservation and verifies one order, ticket and admission after retries. It uses a temporary HTTPS certificate, a disposable PGlite database, in-memory mail and simulated Stripe responses. The scanner decodes the wallet’s QR image using a simulated camera. The test checks the receipt signature and compares the wallet, Finance and attendance records after retries.

Repeat the deployment rehearsal with a separate **First come, first served** event. Open its `/events/<slug>` link in a signed-out browser, choose one ticket and sign in. Use **Buy tickets** and skip the lottery draw. Return before paying and choose **Tickets → Check payment**. Complete the remaining payment, admission and replay checks below. Use a fresh reservation for a cancellation and expiry rehearsal.

**Deployment rehearsal** · Use a private HTTPS rehearsal site with a dedicated Stripe sandbox and separate organizer, customer and staff accounts. Use synthetic event data and a fresh browser profile for each role. Keep the rehearsal environment separate from live sales. Complete the [provider checks](#provider-sandbox-checks) first. Those synthetic callbacks do not exercise the ticket ledger.

| Who | Action | What to verify |
| --- | --- | --- |
| Organizer | [Create a test event and assign a gate](ORGANIZER.md#set-up-a-gate). Use one paid seat and schedule the event within the pass release window. | The customer meets the event’s identity policy. The staff member accepts the assignment. Attendance starts at zero. |
| Customer | Sign in, enter for one seat and ask the administrator to run the draw. Claim the win in **Tickets**. Close checkout before paying, then resume the claim. | The same open checkout resumes. No paid order, ticket or pass exists yet. |
| Customer and operator | Complete the sandbox payment. Revisit the return URL and [redeliver the completion event](https://docs.stripe.com/webhooks#event-delivery-behaviors) from Stripe. | The provider shows one successful payment for the correct amount and currency. [Finance → All activity](ORGANIZER.md#review-payment-activity) shows one paid order. The customer sees one ticket after reloading. |
| Gate staff | Scan the current pass at the assigned gate using the [online entry procedure](VENUE_SCANNING.md#admit-a-guest-online). Present the pass again. | The first entry returns a signed receipt for the correct seat and gate. The second is denied. Attendance increases by exactly one. |
| Supervisor | Compare the provider, Finance, wallet and gate records after replay. Run the [offline drill](VENUE_SCANNING.md#rehearse-recovery-before-opening) with separate tickets. | All counts agree and each offline queue is reconciled. |

Record the release revision, date, environment, results and unresolved failures in a private change record. Exclude addresses, session cookies, payment identifiers, pass codes, signatures and screenshots of customer data. Stop the launch if the counts differ. Investigate [checkout recovery](#recover-an-interrupted-checkout) or the [gate result](VENUE_SCANNING.md#admit-a-guest-online) before repeating the drill with fresh data.

### Recover an interrupted checkout

A paid lottery claim starts or resumes Checkout. The server calculates the amount from the winning quantity and tier. A browser return or signed notification triggers a provider lookup. Issuance requires a matching reservation, amount, currency and successful payment. Both paths share one database transaction for the order, tickets and claim status.

For a pending payment, revisit the wallet and select the winning claim again. A still-open session can resume. A delayed payment waits for confirmation. An expired or failed attempt permits a new checkout. If the provider has collected payment but the wallet stays empty, verify the destination, signing secret and company routing. Resend the original event after correcting the cause. Keep the reservation intact and reconcile the provider charge before attempting another sale. Unresolved attempts block account erasure.

### Direct checkout recovery

The authenticated buyer submits the event, tier, quantity, expected total in minor units, currency and a fresh UUID to `POST /api/events/{eventId}/purchase`. Retry a lost response with the same request ID and selection. The server locks the buyer and tier, validates eligibility and price, and counts other unexpired holds. It stores the attempt before contacting hosted checkout. Free orders and local simulations complete in the same transaction. Paid direct sales require hosted checkout outside local simulation.

Use **Tickets → Check payment** to resume an open session. Leaving the payment page preserves the reservation. **Cancel reservation** asks the provider to expire it and checks for a concurrent payment. A delayed payment can remain pending. Check again before starting another purchase. Use **Retry** after an expired, cancelled or failed attempt. Confirm the new price and availability.

The API excludes expired holds from inventory immediately. A maintenance pass checks expired attempts and outstanding refunds. If payment is first confirmed after the hold expires, or the buyer or price no longer qualifies, the service records a refund obligation and issues no ticket. Refund attempts reuse one key per purchase, then look up the known refund ID. A failed refund or an unknown ID after the retry window requires operator review in **Finance**. Check the original payment and refund with the provider before any manual action. Include a late successful callback and a replay in the isolated pilot.

### Stripe exchange and refund recovery

Run the following checks with a test account before opening sales. Use a paid ticket that the current seller purchased through this company's Stripe account. The exchange requires a positive price within the event cap. Directly transferred tickets, free tickets and events that rely on an external issuer are outside this pilot. Reconcile any outstanding sales and holds before changing Stripe accounts, providers or database snapshots.

1. In **Marketplace**, choose a drawn event and a ticket tier. Leave Auto-Buy unchecked to join the manual queue. List a ticket from another account. In **Tickets**, accept the offer within 15 minutes. Close the browser mid-payment and use **Check payment** to resume. At the deadline the worker tries to [expire the Stripe session](https://docs.stripe.com/api/checkout/sessions/expire). A provider outage or a payment still processing keeps the seat reserved. Only a confirmed failure or expiry returns it to the queue.
2. For **Auto-Buy**, explicitly authorize one seat for the displayed event and tier, including fees up to the displayed maximum. Complete Stripe's hosted [payment method setup](https://docs.stripe.com/payments/save-and-reuse?platform=checkout). Verify that setup alone produces no charge and that **Cancel Auto-Buy** in Tickets removes the entry before a match. Use a second enrollment to test a lower-priced match. A payment requiring customer action is cancelled before the seat returns to the queue. The buyer can rejoin manually.
3. Confirm one replacement ticket and one seller settlement. Only the replacement should admit its holder. **Tickets** shows the seller's refund status. Immediate refunds are queued for the next worker pass. Deferred refunds wait until 24 hours after event start. Older orders outside the event's native refund window use the existing store credit policy.
4. Simulate a pending refund, a lost response and a duplicate callback. Verify that a known refund is checked by ID. The worker stops creating a refund after 23 hours from the first attempt if the provider ID is still missing, before the [Stripe idempotency window](https://docs.stripe.com/api/idempotent_requests) can elapse. A failed refund or unresolved creation enters `REFUND_REVIEW`. An open dispute freezes an unreleased settlement.

The API worker runs every 30 seconds. Administrators can trigger reconciliation with `POST /api/admin/jobs/expire-offers` and `POST /api/admin/jobs/release-settlements`. These jobs respect retry delays and never override a dispute. If a refund needs review, compare the original payment, amount, currency and `settlement` metadata against the company's provider records. After fixing routing or delivery, resend the matching signed refund event. The API retrieves the provider refund by ID before updating the ledger. If there is no confirmed refund, keep the item under review and investigate with the provider before issuing any money manually. Use [Finance → Payment activity](ORGANIZER.md#review-payment-activity) for individual checks. Administrators can recheck an existing provider record without running either maintenance job.

On upgrade, the API adds `fulfillment_failed` flags to both checkout tables and creates a private `payment_rechecks` log and a `pending_stripe_disputes` table. Back up the company database first. Previously unresolved attempts appear as pending until another verification identifies a failure.

### Recover an interrupted payment

Start with [Finance → Payment activity](ORGANIZER.md#review-payment-activity) on the affected company. Match the local reference, amount, currency and payment state against the provider before asking a buyer to retry. Avoid sharing customer details, session links, identifiers or raw webhook payloads in incident reports.

- **Direct and lottery purchases.** The worker checks bound, pending sessions after 30 seconds and handles expired holds. It visits up to 50 records per flow on each pass. If the browser return and notification are missing, allow time for the worker to reach the record. It never creates a new purchase. For a paid direct sale that can no longer issue, check the refund. For a paid lottery win, check the order and ticket quantity. Investigate any verified payment flagged for fulfillment review.
- **Refunds.** A late failure can change a confirmed refund to **Needs review**. For a lost response, resend the signed event for the exact refund. Rechecking an existing refund reads its provider status by ID. Automatic creation stops after 23 hours from the original reservation for direct refunds, or from the first attempt for seller refunds. A missing ID beyond that limit needs investigation. Never send an additional refund just because a request timed out.
- **Interrupted exchanges outside hosted checkout.** The API stores a private payment attempt with the reservation. Once the hold expires, the worker can finish an approved payment or release a verified decline. It checks the provider, buyer, event, amount and currency. A missing or contradictory result leaves the seat in `SETTLING`. Keep that seat off sale. The regional test adapters cannot retrieve a missing outcome automatically.
- **Ticket limit reached during payment.** If the buyer received another seat before recovery, an approved exchange can appear in Finance with a fulfillment issue. Check the buyer's current ticket count for the whole event. The worker can finish when the buyer has room again. Leave the reservation in place and avoid requesting another payment. After recovery, verify one replacement ticket, one buyer order and one seller settlement.
- **Backlogs.** Each scheduled job can progress while another is waiting. A failed seller settlement can be retried after a delay. Check the next passes for progress and investigate persistent failures. The direct and lottery page positions reset on restart. Repeated restarts can delay later pages.

Use this read-only count on the affected installation to detect older holds that have no saved payment attempt. These holds cannot supply a verified buyer amount to the dashboard. Reconcile them against independent provider and order records before any manual intervention. Guided migration blocks unresolved non-hosted charges.

```sql
SELECT count(*) AS unrecorded_holds
FROM exchange_listings l
WHERE l.status = 'SETTLING'
  AND NOT EXISTS (
    SELECT 1 FROM exchange_charge_attempts a
    WHERE a.listing_id = l.id AND a.waitlist_id = l.locked_by_waitlist_id
  );
```

### Recover expired transfers

The API checks up to 100 due invitations per worker pass, oldest first. It skips rows another transaction is handling and picks up outstanding work after a restart. An organizer administrator can also run `POST /api/admin/jobs/expire-offers`. This job covers direct sales and exchange offers too. Run it only on the intended installation.

Compare `expiredTransferCount` (invitations closed) with `restoredTicketCount` (seats returned). If 100 expired, wait for the next 30-second pass or repeat the job. A repeat run must leave already restored seats unchanged. Ask the sender to refresh **Tickets** for the new credential.

Multiple invitations can refer to one seat. A lower restoration count can also mean the seat has been admitted, replaced, reassigned or reserved elsewhere. If a seat stays pending after the backlog clears, review its transfer history, credential version, pool listing and signed admission receipt. Keep conflicting seats unavailable until reconciled. Never force an old QR back into service.

### Payment recovery tests

From the repository root, run `npm run test:payments` for the API tests. Run `npm run test:containers` with Docker for signed delivery through the web proxy and a process restart using disposable PostgreSQL and Redis. After building, run `npm run test:e2e -- e2e/customer.spec.ts` to check what a customer sees on returning from checkout. All three use simulated payments.

| Scenario | Expected result |
| --- | --- |
| Customer leaves an open checkout | The wallet can resume the same session. A cancellation URL alone cannot release a reservation or confirm payment. |
| Buyer cancels Auto-Buy and retries after a lost response | The original buyer receives confirmation again. A delayed setup notification cannot restore consent. Cancellation after matching is rejected. |
| A payment or refund lookup fails | Fix the outage and resend the same event through the provider. The API reads the provider record again. Duplicate deliveries leave one order, one replacement ticket per seat and a single refund obligation. |
| A dispute arrives before fulfillment | The company database holds the dispute until the matching payment creates an order. The same transaction records the dispute and freezes the buyer order’s unreleased seller settlement. Replays do not add a second risk adjustment. |
| A refund fails after apparent success | The settlement returns to review or stays frozen if the order has a dispute. A disputed refund already submitted to Stripe can still complete there. The API keeps its verified reference and records `SELLER_REFUND_DURING_DISPUTE` when that reference first arrives during the hold. |
| Signing secret rotation | The endpoint accepts a valid signature for its configured secret in either position and rejects stale timestamps and changed request bodies. |

For a provider sandbox rehearsal, use the company’s own webhook endpoint. Follow [Stripe’s delivery and replay guide](https://docs.stripe.com/webhooks#event-delivery-behaviors) and [refund event guide](https://docs.stripe.com/refunds#refund-events). Compare the wallet, Finance, gate evidence and provider records. Use provider redelivery so the request has a fresh signature. A dispute hold requires manual review. Check the provider before taking any action on a refund already submitted.

If a dispute remains in `pending_stripe_disputes`, compare the payment intent and delivery IDs with the provider and investigate missing checkout events or routing. Unmatched records remain queued until the corresponding order commits. The API handles dispute opening only. It cannot automatically resolve disputes or reverse a refund the provider already processed.

## Production Go-Live Checklist

Keep the pilot and its test records separate from live sales. On the intended sales deployment leave `PROVIDER_PILOT` disabled. Run `npm run check:readiness` in the private launch environment. Use `mock` only for free events. For paid events, use a separate live Stripe key and its matching endpoint signing secret. The check cannot determine whether the signing secret belongs to the endpoint.

Before accepting live fan payments for a real event, complete these checks.

1. Set `NODE_ENV=production` on `@ihatestubhub/api` (requires a mail relay and hides code previews when sandbox mode is off).
2. Set `DEMO_SANDBOX_MODE=false` and `SEED_DEMO_DATA=false` and configure a strong 32-byte `IDENTITY_PEPPER`.
3. Provision managed PostgreSQL 16+ (`DATABASE_URL`) and Redis 7+ (`REDIS_URL`).
4. Complete the [purchase through admission rehearsal](#purchase-through-admission). Rehearse cancellations, refunds, delayed payments, dispute handling and recovery for every enabled provider. Keep unverified flows disabled.
5. Validate every event's `PolicyConfig.jurisdictionCode` against local law (`US-NY`, `US-CO`, `US-IL`, `US-VA`, `US-CT`, `US-UT` require `DIRECT_TRANSFER_ALLOWED`).
6. [Configure the organizer and delivery relay](ORGANIZER.md#configure-a-real-deployment), invite staff for each gate, enable camera access over HTTPS and [rehearse venue scanning](VENUE_SCANNING.md). Test duplicate entry, loss of connectivity and queue reconciliation on the actual devices.
