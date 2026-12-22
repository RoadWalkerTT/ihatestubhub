# Add a ticket payment adapter

Use a private test merchant and one company for the first integration. Keep hosting subscriptions and ticket receipts separate. Stripe is the hosted implementation used in the ticket pilot. The Adyen and TapPay modules are experimental request adapters. Their local tests use injected transport responses and synthetic authorization data. The API rejects these adapters on production servers and rejects live endpoints in development.

## Implementation

1. Implement [PaymentAdapter](../apps/api/src/adapters/payment.ts) in a new API module. Give it a stable `providerName` that will be stored on orders. Load credentials only in the operator's API process. Inject its SDK or HTTP transport for tests. Do not send private fields to the web bundle. Reject unknown currencies and fractional minor units before contacting a provider.
2. For paid direct sales, lottery and resale, implement the [HostedCheckout](../apps/api/src/adapters/stripe-checkout.ts) interface and expose it as `hostedCheckout`. Start with the [Stripe implementation](../apps/api/src/adapters/payment.ts). Reject unused legacy charge methods explicitly. A provider without hosted checkout cannot issue paid direct tickets. A free event needs no gateway request.
3. Select the adapter in [the API payment configuration](../apps/api/src/adapters/payment-config.ts) using an explicit configuration. Test with `createApp({ db, paymentAdapter, identityAdapter, ... })` first. Supply the company database and a test delivery service. Keep production readiness disabled for an incomplete adapter. Add tests for the [readiness checks](../apps/api/src/readiness.ts) and separate test and live settings before changing the list of eligible providers.
4. Register a dedicated callback route and verifier in [the API](../apps/api/src/app.ts). Validate the raw bytes, freshness, company, merchant and payment mode before parsing a notification. Use the provider's own SDK and signing format. The existing Stripe handler is specific to Stripe. Register only needed events and use separate secrets for every company. Do not mark an order paid from the return URL or callback body alone.
5. Review the provider-specific assumptions in [exchange settlement](../apps/api/src/services/exchange.service.ts), [disputes](../apps/api/src/services/dispute.service.ts), [payment review](../apps/api/src/services/payment-review.service.ts), [the fan redirect](../apps/web/src/components/FairTicketingConsole.tsx) and the deployment configuration. Allow only the provider's authenticated checkout origin. Add localized error and recovery states. Do not enable live sales by changing the provider switch alone.

## Required outcomes

| Boundary | Adapter responsibility | Application evidence |
| --- | --- | --- |
| `create`, `read`, `expire` | Use the persisted checkout ID as the idempotency reference. Re-read the exact session and underlying charge. Bind both references, currency and the full amount. On cancellation check whether payment won the race. | [Direct sales](../apps/api/src/services/direct-sales.service.ts) and [lottery](../apps/api/src/services/checkout.service.ts) reserve first. Only verified paid status can issue a ticket. Uncertain outcomes keep the reservation pending. A late direct charge must be reconciled against inventory. |
| `createSetup`, `readSetup` | Require affirmative, customer-bound consent for the currency and maximum amount before saving a payment method. Do not debit the buyer during setup. | No automatic purchase without verified consent. A mismatch, expired setup or changed identity cannot authorize a charge. |
| `createAuto`, `readAuto` | Create an unconfirmed intent. Store its ID before confirming. Respect the authorized ceiling. Inspect, confirm and expire are distinct operations. Re-read after an ambiguous result. | A repeated confirmation cannot create a second debit. Expiry cannot revive an unconfirmed hold. |
| `refundOriginalCharge` | Require the original payment, exact amount, currency, stable settlement key and a provider refund reference. If `existingRefundId` is supplied, retrieve that refund without creating another. Return explicit `PENDING`, `FAILED` or `SUCCEEDED`. | Acknowledgement alone leaves an obligation. If a provider has no verified refund reader, set `refundRequiresReview`. Native seller refunds then enter finance review without an automated submission. No fabricated receipt is accepted. |
| Disputes and fallback | Bind the dispute to the correct charge and retain the seller hold. Implement `issueFallbackPayout` only for the actual credit or payout method. | A hold prevents automatic release. Repeat notifications cannot produce duplicate debits, credits or evidence. |

The [Adyen refund flow](https://docs.adyen.com/online-payments/refund/) requires an asynchronous outcome. The example adapters do not verify a final regional refund. Their setup placeholders do not prove off-session consent. Complete those customer and provider flows in a sandbox before proposing production enablement.

## Verify changes

From a clean checkout with dependencies installed, run the offline payment suite.

```sh
npm run test:payments
npm run build
npm run test:providers
npm run test:e2e -- e2e/admission.spec.mts
```

- Add another factory to [the hosted contract suite](../apps/api/src/__tests__/payment-contract.test.ts). Simulate only the network boundary. Return the real adapter, independent creation counts, controlled receipt states and a way to confirm a pending refund. Test an outage, wrong reference, wrong currency and amount, retry, verified expiry and lookup of an existing refund.
- Adapt the [primary](../apps/api/src/__tests__/checkout.integration.test.ts), [exchange](../apps/api/src/__tests__/stripe-exchange.integration.test.ts) and [company isolation](../apps/api/src/__tests__/company-providers.integration.test.ts) fixtures to the new provider. Cover wrong-company callbacks, restart after a missed event, changed eligibility, delayed authorization, cancellation, refunds, failed refunds, disputes and stale replays. The current Stripe cases establish coverage for Stripe only.
- Verify a browser purchase, wallet and admission with one paid order, one active ticket before admission and one signed admission after retries. Repeat for direct sales and lottery.
- Before live sales, follow [P0.4 provider recovery](DEPLOYMENT.md#payment-recovery-tests) and [P0.5 admission](DEPLOYMENT.md#purchase-through-admission) on the intended installation. Use a separate sandbox and an approved inbox. Inspect provider records independently. Retain aggregate counts and timings only.
