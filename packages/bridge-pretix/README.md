# @ihatestubhub/bridge-pretix

This Node.js 22+ reference receiver translates two signed exchange callbacks into pretix REST operations. Read the [connection guide and local rehearsal](../../docs/EXTERNAL_ISSUERS.md) for prerequisites, supported products, failure recovery and limitations.

## Mount a receiver

Build the workspace and use it in a private server application with a Fetch-compatible HTTP adapter. Supply `config` from private operator settings and scope `lookup` to exactly one company and event. The caller must verify the original position and its owner before recording the mapping.

```ts
import { PretixBridgeHandler, type PretixBridgeConfig } from "@ihatestubhub/bridge-pretix";

export function receiver(
  config: Omit<PretixBridgeConfig, "resolvePretixPosition">,
  lookup: PretixBridgeConfig["resolvePretixPosition"]
) {
  const bridge = new PretixBridgeHandler({ ...config, resolvePretixPosition: lookup });
  return (request: Request) => bridge.handleRequest(request);
}
```

| Field | Source |
| --- | --- |
| `pretixBaseUrl`, `organizerSlug`, `eventSlug` | The trusted HTTPS installation root and two pretix slugs |
| `eventId` | The local event ID from the administrator's event creation response |
| `apiToken` | An event-scoped pretix token kept on the receiver |
| `webhookSecret` | The API's independent `EXTERNAL_ISSUER_WEBHOOK_SECRET` |
| `resolvePretixPosition(ticketId, eventId)` | Private lookup returning `{ orderCode, positionId, itemId, originalSecretDigest }` or rejecting the request |

Mount this function at the exact HTTPS route configured in `EXTERNAL_ISSUER_WEBHOOK_URL`. Pass the untouched request body and signature header. The receiver accepts a signed JSON POST up to 4 KiB and returns HTTP 204 only after confirming the result. Requests to pretix never follow redirects. When embedding `handleSignedWebhook` directly, translate success to HTTP 204 and failures to a generic error response. The returned reference is the position or voucher ID. Keep all associated data private.

## Changes from the early Beta example

Bind `eventId`, save the original barcode digest, set the fixed sender destination and adopt the explicit 204 acknowledgement. The bridge now calls the documented single-position [`regenerate_secrets/` endpoint](https://docs.pretix.eu/dev/api/resources/orders.html#generating-new-secrets). The replacement voucher code is independent of any public ticket identifier. Retrieve the voucher through authorized box-office tools. Automated customer delivery and synchronization of admission with a second gate are outside the reference integration.
