# Connect a pretix test event

The [pretix bridge](../packages/bridge-pretix/README.md) links an existing pretix position to a local face-value exchange. The local API issues the primary ticket and controls FairPass admission. The bridge rotates the original pretix position barcode and creates a single-use, zero-price voucher for the same item.

**Scope.** Use an isolated test event and a non-hosted test payment adapter. The [Stripe exchange pilot](DEPLOYMENT.md#stripe-test-account) excludes external issuers. The bridge handles exchange sales only. It does not import primary orders, synchronize peer transfers, deliver vouchers to customers or reconcile admission between two independent scanners. Use a single authority for entry. Keep the pretix gate closed for this test.

## Reproduce the local check

From the repository root with Node.js 22 or later and dependencies installed, run

```sh
npm run build --workspace=@ihatestubhub/core
npm run build --workspace=@ihatestubhub/bridge-pretix
npm run test --workspace=@ihatestubhub/bridge-pretix
npm run test --workspace=@ihatestubhub/api -- issuer.integration.test.ts fair-exchange.integration.test.ts
```

No credentials or network service are needed for these tests. The [integration test](../apps/api/src/__tests__/issuer.integration.test.ts) creates an isolated company and a disposable on-disk PGlite database. It exercises the application routes, signed HTTP requests, bridge receiver and a simulated pretix REST service. The service models a committed voucher whose response never reaches the caller.

| Step | Expected evidence |
| --- | --- |
| Primary sale | Two fans sign in. One wins and claims a one-seat lottery ticket and obtains a FairPass. The other joins the waitlist. |
| Exchange | A destination mismatch stops the listing before payment. With the approved destination the ledger records a replacement and a seller refund. |
| First delivery failure | The receiver returns HTTP 503 for revocation. No reissue is sent. Both tickets appear on the gate revocation list. The seller's pass is rejected. The buyer cannot obtain a pass. |
| Lost voucher reply | Only an administrator can retry. The provider rotates the mapped secret and creates one voucher. Losing the response leaves the ticket reserved. |
| Recovery | Reopen the database. An expired retry sends nothing. Within the original retry window a repeated exchange delivery confirms the same voucher and activates one replacement. Retrying a completed item sends nothing. |
| Admission | Two orders and two ticket records remain, one original and one replacement. There is one refund and one signed check-in. The old ticket, wrong owner and repeat scan are rejected. |

The local check passed with a simulated issuer. It provides no evidence of a particular pretix installation's permissions, capacity, customer delivery or gate configuration.

## Wire an isolated receiver

1. Use a dedicated pretix test organizer, a single event and a plain general-admission product. Avoid seats, variations, subevents, add-ons, gift cards and already used or blocked positions. Keep capacity available for voucher redemption. Give the bridge a dedicated [pretix API token](https://docs.pretix.eu/dev/api/fundamentals.html) limited to the test event, with permission to read and change order positions and create vouchers.
2. Supply the API with `EXTERNAL_ISSUER_WEBHOOK_URL`, the exact canonical HTTPS route to the bridge, and `EXTERNAL_ISSUER_WEBHOOK_SECRET`, a private random signing secret of at least 32 characters shared with the receiver. Use a different secret for each installation. Keep the pretix token on the receiver. The sender rejects other destinations, redirects, URL credentials, queries and fragments. Keep secrets, signed payloads, addresses and barcodes out of logs and version control.
3. As a company administrator, use `POST /api/events` to create a new event with `externalIssuerWebhookUrl` exactly equal to the configured route. Use an exchange-only policy and the test product's face value. Bind the resulting local event ID to a [receiver instance](../packages/bridge-pretix/README.md). The organizer and event slugs belong to pretix. Mount the receiver on its own POST route before any JSON parser. Expose only this route and use a valid TLS certificate.
4. After a local primary ticket is issued, establish the position mapping in a private store before offering it for exchange. Verify the same owner, product and entitlement in both systems. Key the mapping by company, local event and local ticket. Save the pretix order code, global position ID (`id`, not the order-relative `positionid`), item ID and lowercase SHA-256 hex digest of the original position secret. Use the UTF-8 bytes of the secret. Keep the mapping immutable through retries. The sample does not automatically establish the next link in a chain of resales.
5. Use the private test site to list that ticket and match one waitlisted buyer. Verify that the old position no longer accepts its original barcode. Compare the voucher and the new ticket with the original item. [Rotating a position](https://docs.pretix.eu/dev/api/resources/orders.html#generating-new-secrets) changes the barcode. It does not cancel the seller's order or prevent access to a newly downloaded barcode. A [voucher](https://docs.pretix.eu/dev/api/resources/vouchers.html) is a bearer redemption code, separate from a FairPass. Keep both the seller's pretix order access and voucher distribution under operator control during the test.

## Delivery and recovery

The sender signs the exact JSON text as `t=<unix seconds>,v1=<hex HMAC-SHA256>` in `X-FairTicket-Signature`. The HMAC input is the timestamp, a period and the raw body. The bridge checks the signature, a five-minute clock window, the local event and the mapped position. It acknowledges each confirmed operation with HTTP 204.

| Event | Fields beside `type` and `eventId` | Check |
| --- | --- | --- |
| `ticket.revoked` | `revokedTicketId`, `reason=EXCHANGE_SOLD` | Read the mapped position. Rotate its secret if the original still matches. Require a changed secret before acknowledging. |
| `ticket.reissued` | `newTicketId`, `parentTicketId`, `newOwnerIdentityId` | Check rotation again and verify the new voucher's item, code, price and single-use limit. |

A missing acknowledgement leaves the original ticket `TRANSFERRED_OUT` and the replacement `RESERVED`. Checkout and seller settlement have already been recorded. **Do not repeat payment or create a second listing.** Neither ticket can obtain a FairPass. Refresh offline gate bundles after any entitlement change.

- With an administrator session, request `GET /api/organizer/issuer` to list pending ticket IDs and their `retryBefore` times. Through the web proxy, prefix paths with `/api-proxy`. For a scoped API connection, use the company's configured route.
- Check the pretix order position and voucher history, fix connectivity, then send `POST /api/organizer/issuer/{ticketId}/retry` with the reserved replacement's ID. The server reconstructs the exchange from the local ledger. A successful retry activates the replacement and records `ISSUER_EXCHANGE_CONFIRMED`. Verify one voucher and one usable local ticket. A 409 requires another queue and provider check.
- Retries stop 23 hours after reservation. The bridge reuses stable [pretix idempotency keys](https://docs.pretix.eu/dev/api/fundamentals.html#idempotency). Pretix retains keys for 24 hours, scopes them to the authentication context and may cache error responses. Keep both credentials and the mapping fixed. If the window expires, credentials change or records conflict, keep admission closed and reconcile with the box office. Do not bypass the hold by changing timestamps or manually issuing a second voucher.

Before using any real issuer, repeat the full lifecycle on its approved staging installation. Check seller access, single-claim delivery to the intended buyer, quotas, cancellation, refunds and offline revocation at every entry point. Do not enable live resale until those controls have independent evidence.
