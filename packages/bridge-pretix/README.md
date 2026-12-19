# @ihatestubhub/bridge-pretix

Reference External-Issuer Bridge SDK connecting an existing **pretix** primary ticketing server to the `ihatestubhub` Face-Value Exchange Engine.

## How It Works

1. Configure your `ihatestubhub` event with `externalIssuerWebhookUrl` pointing to your bridge endpoint and share `EXTERNAL_ISSUER_WEBHOOK_SECRET`.
2. When a ticket sells at face value on the `ihatestubhub` exchange pool:
   - `ihatestubhub` signs and dispatches `ticket.revoked` (`X-FairTicket-Signature`).
   - `PretixBridgeHandler` verifies the HMAC-SHA256 signature and invokes pretix `POST /orderpositions/{id}/regenerate_secret/` so the seller's original PDF/QR barcode is immediately invalidated.
   - `ihatestubhub` dispatches `ticket.reissued`; `PretixBridgeHandler` creates a single-use zero-balance replacement voucher (`FTH-<NEW_TICKET_ID>`) for the verified buyer.

## Usage Example

```ts
import { PretixBridgeHandler } from "@ihatestubhub/bridge-pretix";

const bridge = new PretixBridgeHandler({
  pretixBaseUrl: "https://tickets.yourvenue.org",
  organizerSlug: "your-club",
  eventSlug: "season-opener",
  apiToken: process.env.PRETIX_API_TOKEN!,
  webhookSecret: process.env.EXTERNAL_ISSUER_WEBHOOK_SECRET!,
  resolvePretixPosition: async (ticketId) => lookupMappingFromYourDb(ticketId)
});

// Inside your HTTP webhook route:
await bridge.handleSignedWebhook(rawBody, req.headers["x-fairticket-signature"]);
```
