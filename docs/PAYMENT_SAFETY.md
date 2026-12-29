# P0.1 payment, ticket and account safety

**Beta status** — Use synthetic accounts in a disposable demo. Live collection is closed. See the [sign-in and staff access guide](STAFF_ACCESS.md) for the subsequent beta changes. Read the [roadmap](../ROADMAP.md) before planning a pilot.

## What happens on a claim

| Result | Order and ticket | Next action |
| --- | --- | --- |
| Free allocation | One zero-total order marked `free` and the allocated tickets. No payment API call. | Show the tickets in the owner's wallet. |
| Confirmed payment | Require a successful charge, nonempty provider reference and matching buyer, event, purchase key, amount and currency. | Commit the order, tickets, inventory or claim state and audit together. |
| Definitive decline | No new paid order or ticket. A declined exchange offer can be released to the next buyer. | Refresh the wallet. |
| Timeout, incomplete intent or mismatched evidence | No new ticket. An unresolved exchange stays `SETTLING` and the seller ticket stays locked. | Stop. Reconcile the provider result before any retry, manual release or refund. |
| Database write fails after provider success | Roll back the ledger changes. The provider operation can still exist. | Keep the same purchase reference. Escalate for reconciliation if the provider and ledger disagree. |

A payment identifier by itself cannot establish payment. Stripe also checks the actual amount received and the returned metadata. See [Stripe's status verification guide](https://docs.stripe.com/payments/payment-intents/verifying-status). The browser cannot submit its own payment status or price. An incomplete provider result returns HTTP 409 on the claim path. Raw provider and database errors stay out of responses.

### Inventory and settlement

- A draw excludes concurrent registration and locks tier inventory. A winning entry is claimed under its owner's session. The claim locks the entry, buyer and tier. A failed transaction leaves the entry available and its original allocation reserved. Retries use the same purchase key. A unique index on provider and payment reference prevents a receipt from paying for two orders.
- A manual offer expires while `LOCKED`. Charging starts only after a conditional transition to `SETTLING`. Auto-buy enters that state immediately. The expiry worker cannot rematch either in-flight payment.
- An exchange commits the seller ticket revocation, buyer order and ticket, offer, audit and a `HELD` settlement together. An immediate refund is attempted **after commit**. Delayed settlement is due 24 hours after the scheduled start. A lost refund response leaves the obligation held. The worker uses the same settlement key on retry and checks the original provider. A signed dispute freezes only held obligations. Duplicate deliveries with the same event ID have one effect.
- A pending transfer can be accepted once by the matching, eligible recipient before expiry. The original order belongs to the original buyer. The recipient sees no other buyer's order reference. The sender can cancel a pending transfer in **Tickets → Manage Your Tickets**. The worker checks for expired invitations every 30 seconds, taking at most 100 unlocked rows at a time. Only a still-pending ticket in the original account can return. Each restoration increments the credential version and clears the unused recipient address. Refresh the original wallet before scanning. Queued older codes must be reviewed if rejected.
- [Guided free events](FREE_EVENTS.md) disable transfers, resale and exchange waitlists. The server records a zero-total order and issues the ticket in one transaction without contacting a payment provider.

**Existing databases** — Back up before running the new schema. Check for duplicate provider references privately using the count below. If the count is nonzero, stop and reconcile those orders. Startup will reject duplicate pairs. The migration does not delete or merge records.

```sql
SELECT count(*) AS conflicting_groups
FROM (
  SELECT 1 FROM orders
  GROUP BY payment_provider, payment_intent_id
  HAVING count(*) > 1
) AS conflicts;
```

## Deployment boundaries

- The server allows simulated charging only in the isolated in-memory demo. Use `SEED_DEMO_DATA=true DEMO_SANDBOX_MODE=true npm run dev:api` with mock payments, no database URL and no persistent PGlite directory. An unconfigured local development server also supports sample accounts without reset. Treat a public demo as shared. Anyone with access can use its demo identities.
- With a persistent database, disable seeding and the demo. Mock charging is unavailable. The beta server rejects live payment settings, missing provider configuration and unknown providers. Stripe accepts test credentials only. Adyen and TapPay have sandbox refund adapters only. Their checkout, setup, auto-buy and live fallback payouts are unavailable.
- The new [hosted test checkout and payment dashboard](PAID_PILOT.md) cover guided paid primary sales only. The older exchange path still requires manual investigation of unresolved `SETTLING` offers. Do not take real orders. Payment service calls and database commits are separate operations. Provider idempotency windows are finite. Never generate a new key to retry an unresolved charge.
- For an unresolved test, compare the original purchase key, provider status, amount, currency, order and ticket count privately. Keep the reservation locked while any charge outcome is unknown. Do not paste payment references, credentials, addresses, receipts or ticket codes into public reports.

## Account boundaries

Browser requests use the same-origin proxy and an HttpOnly session cookie. Account-bound requests include `X-Expected-Identity-Id`. A mismatch rejects stale requests after another tab switches users. The server derives privileges from the authenticated session. Successful replacement retires the previous browser session. Logout revokes the active one. Private responses are marked `no-store`.

The public demo directory contains only sample personas. Account erasure revokes sessions, cancels pending invitations to that address and blocks outstanding tickets or offers. A new registration cannot inherit an earlier invitation. Review [venue scanning](VENUE_SCANNING.md) before sharing devices. Operator roles still apply across the installation. Event and gate assignments are pending.

## Reproduce locally

Use Node.js 22 and a clean checkout. Install dependencies with `npm ci`, build with `npm run build` and run the following checks. The PostgreSQL test requires a local Docker socket. It creates a temporary PostgreSQL 17 container with an isolated database, a loopback port and disposable credentials. Its failure injection runs only against test data. It ignores the normal database URL.

```sh
npm run typecheck
npm test
npm run test:issuance:postgres
npx playwright install chromium
npm run test:e2e
npm run test:containers
npm run security:history
npm run security:scan
npm run security:artifacts
```

The issuance suite covers competing buyers, a per-account limit across tiers, repeated claims, failed audit writes, mismatched evidence, seller refund recovery and replayed disputes. The browser suite covers sign-out, switching, stale responses and offline queues. Tests use local simulations. A separate sandbox rehearsal and human trials are required before a paid pilot.

The artifact check inspects actual offline npm packages for the API, core and bridge, their compiled files, source maps, and the shipped public and static browser files. It blocks unsupported archive entries, binary assets and links. Review custom branding separately. This check does not inspect a deployed image, registry, earlier release or remote cache.

## Local verification · 2026-12-29

| Check | Result |
| --- | --- |
| Node.js 22.24.0 build and strict type checks | Passed, including API and browser test sources |
| Default test suite | 177 passed across 24 privacy and packaging checks, 32 core tests, 2 bridge tests and 119 API tests |
| PostgreSQL 17 | All 23 issuance and settlement cases passed again with a connection pool |
| Chromium | 20 passed with retries disabled. Desktop and mobile guest account views also passed layout and console checks |
| Linux containers | Unseeded PostgreSQL, Redis, web proxy, staff access controls, dependency loss and recovery passed |
| Terraform mock plans | Google Cloud 2, AWS 1 and Azure 2 passed without provisioning |
| Local artifact check | Inspected 128 compiled files, 17 public and static browser files and 132 entries in three npm archives |

These results cover P0.1. GitHub Actions run 50 subsequently passed both jobs on the P0.1 branch, including all 25 steps. Real mail, external payment providers, physical scanners, prior releases and third-party copies remain outside these checks.
