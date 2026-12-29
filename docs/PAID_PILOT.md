# P0.4 beta · Paid events

One organizing team can rehearse direct sales and lottery payments. A ticket costs 1.00–99,999.99 in the installation's USD, EUR, GBP or AUD currency. Each guided event has one tier and one ticket per fan account. Transfers, resale and exchange waitlists are disabled. Live charging remains closed. The [free flow](FREE_EVENTS.md) requires no payment service.

## Reproduce the local checks

Use Node.js 22, a local Docker daemon and a clean checkout. Leave provider, database and email settings unset. These tests use disposable synthetic identities. The browser intercepts the test checkout navigation and the fixture accepts approval only over the private test runner channel. No Stripe account, card entry, public endpoint or real inbox is required.

```sh
npm ci
npm run build
npm run security:artifacts
npm run typecheck
npm test
npm run test:issuance:postgres
npx playwright install chromium
npm run test:e2e -- --forbid-only --retries=0
npm run test:containers
```

For a focused browser run after the build, use `npm run test:e2e -- e2e/paid-events.spec.ts --forbid-only --retries=0`. The browser covers cancellation, a second attempt, a return without payment, resumption, one paid direct ticket, a full refund, lottery payment, organizer reconciliation and a delayed response after account switching. The database suite also closes and reopens a disposable PGlite directory with a payment outstanding.

## Organizer and fan walkthrough

1. In **Account → Create paid event**, select a direct sale or lottery, venue time zone, future start, capacity and price. Save the private draft, check the amount and local time, then publish. Schedule a draw early enough for winners to start checkout.
2. In a separate fan profile, open **Marketplace**. Sign in and choose **Continue to Stripe** for a direct ticket. For a lottery, enter the draw first. After the organizer confirms the draw, only the winning account can pay in **Tickets**.
3. Check the event and amount before leaving for the test payment page. Once back, open **Tickets → My payments**. Use **Check payment status** for a provider lookup. **Refresh payments** reloads local history. A return link alone neither issues a ticket nor cancels the hold.
4. If the session remains open, choose **Resume checkout** or **Cancel checkout → Confirm cancellation**. If the response is uncertain, refresh the original reservation before starting again. A new purchase becomes available after confirmed cancellation or expiry. A direct hold returns to the pool. A lottery winner retains the original allocation.
5. A verified payment yields one order and one immediate rotating pass. Use [Venue Ops](VENUE_SCANNING.md) online. Reject a second admission. A disconnected scanner might still have an older revocation list.
6. In **Account → Payments**, search by event, local reference or status. Counts and amounts cover the entire list for each currency, including cancelled and unpaid face values. Confirmed refund amounts are shown separately. These are operational totals, not a payout or fee report. No provider link, customer email, payment intent or session identifier is displayed.
7. Verify the local reference and amount before **Full refund → Confirm refund**. This freezes access before the provider call. Full refunds are restricted to unadmitted, eligible purchases and eligible late payments. Confirmed refunds revoke the ticket. Already issued places are not automatically resold. Check the provider separately for partial or failed refunds and disputed or checked-in orders.

## What to do when a payment stops

| State | Action and safety rule |
| --- | --- |
| `CREATING`, `OPEN` | Refresh the original checkout. A retry uses the original server reservation and idempotency key. Only the buyer receives a transient hosted URL. |
| `PROCESSING` | Wait for verified status. An uncertain payment keeps the hold. Never start a replacement charge against the same entitlement. |
| `EXPIRED`, `CANCELLED` | No ticket was issued. An unbound create attempt expires at the original deadline. A bound session requires confirmed unpaid expiry. |
| `PAID` | Check the wallet and order reference. Replaying the same verified payment preserves the original ticket. |
| `REVIEW` | A late payment cannot displace a new buyer. Check the local record and the provider. Use a full refund only if offered. Resolve partial or failed refunds privately before any further action. |
| `REFUND_PENDING`, `REFUNDED` | An outstanding refund blocks entry. A lost response is reconciled with the original intent and stable refund key. The worker stops submitting a refund after 23 hours and routes unresolved requests to review. |
| `DISPUTED`, `LOST` | Access is frozen. A signed win and fresh reconciliation can restore only an eligible frozen ticket. A loss revokes access. An earlier check-in remains recorded. A dispute before issuance cannot grant an extra ticket. |

Publication, registration, draw and **starting** a payment require more than 35 minutes before the event. Each reservation expires 35 minutes after creation. This leaves a margin over the [Checkout Session minimum expiry](https://docs.stripe.com/api/checkout/sessions/create). The server checks the deadline again under lock. Money first verified after the hold ends goes to review even if the browser returned earlier.

The API checks due work every 30 seconds in batches of five. Multiple workers can claim disjoint batches. Outstanding records survive a restart. The service writes a reservation before contacting the provider, verifies amount, currency, capture, test mode and checkout binding, then commits the order, ticket, inventory and audit together. Stripe calls occur outside database transactions. Repeated create or refund calls use stable keys within the [provider retry window](https://docs.stripe.com/api/idempotent_requests). The legacy exchange settlement queue has separate [recovery rules](PAYMENT_SAFETY.md).

## Dedicated test installation

This is the pending P0.4-F rehearsal. Use an approved isolated Stripe sandbox, private mailboxes and a separate database. Never point the pilot at a live account or customer installation.

- Back up the target before schema initialization. Follow [organizer and mail setup](STAFF_ACCESS.md). Configure PostgreSQL or a persistent PGlite directory, a stable private `IDENTITY_PEPPER`, and the mail service. Disable demo access and seeding. Do not reuse demo data.
- Set `PAYMENT_PROVIDER=stripe` on the API only. Supply a dedicated test `STRIPE_SECRET_KEY` and the registered endpoint's `STRIPE_WEBHOOK_SECRET` through private secret storage. Use one sandbox account and one signing endpoint per installation. The endpoint secret must come from Stripe. A random placeholder cannot verify delivery.
- Set `STRIPE_CHECKOUT_ORIGIN` to the same canonical HTTPS site origin as `PUBLIC_WEB_URL`, without a path. A blank value keeps hosted checkout off. Default mock Compose and cloud examples leave it off. Check `GET /health` for `hostedCheckout` and `emailSignInEnabled`. These are configuration flags only.
- Route public `POST /webhooks/stripe` directly to the API with the original bytes and `Stripe-Signature` header. Exclude request bodies, cookies, checkout links and secrets from proxy logs. Verify the registered endpoint with [Stripe's webhook guidance](https://docs.stripe.com/webhooks). Subscribe to `checkout.session.completed`, `checkout.session.expired`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `charge.refunded`, `refund.created`, `refund.updated`, `refund.failed`, `charge.dispute.created`, `charge.dispute.updated` and `charge.dispute.closed`.
- Check the same session on returns, delayed notifications and manual retries. [Stripe Checkout fulfillment](https://docs.stripe.com/checkout/fulfillment) can be invoked concurrently. Verify exactly one order and one ticket, withdraw a hold, replay a signed notification after restart and verify refund and dispute outcomes independently. A 503 requests another delivery. Inspect only sanitized status counts. Keep raw evidence and retry links private.
- After authorized testing, reconcile all pending amounts and remove temporary endpoint registrations, test keys and infrastructure. Keep a count-only record of results. Do not infer external delivery, provider settlement or venue readiness from the local tests.

See `GET /openapi.json` for all seven hosted payment operations. Fans use `/api/checkouts` and organizers use `/api/organizer/payments`. The authenticated session supplies identity and role. The browser can submit a selection and request UUID. The server owns the price, currency, reservation, provider reference and outcome.

## Local verification record · 2026-12-29

| Check | Result |
| --- | --- |
| Node.js 22 build, strict types and artifact checks | Passed. Inspected 148 compiled files, 18 browser assets and 152 entries in three packages. |
| Default tests | 261 passed, including local checkout, adapter, API contract and privacy regressions |
| PostgreSQL 17 | 89 selected integration tests repeated with the pooled driver, including 23 checkout cases |
| Playwright | 25 passed with retries disabled, including two venue clock checks |
| Linux containers | Non-root web and API, disabled hosted checkout by default, organizer access control, dependency failure and recovery passed |

The Chromium rehearsal used the public event list at 1366 × 900 and fan flows at 390 × 844. No external provider calls or real payments were part of this evidence. Branch CI, independent real mail, signed external callbacks and physical scanning require separate verification.
