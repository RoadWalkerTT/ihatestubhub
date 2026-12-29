import { checkoutStatuses } from "./db/schema.js";

/**
 * Machine-readable OpenAPI 3.1 specification for the ihatestubhub API.
 * Served live at GET /openapi.json for mobile SDK & external ticketer client generation.
 */
const security = [{ bearerAuth: [] }, { cookieAuth: [] }];
const eventPath = { name: "eventId", in: "path", required: true, schema: { type: "string" } };
const assignmentPath = { name: "id", in: "path", required: true, schema: { type: "string" } };
const emailField = { type: "string", format: "email", maxLength: 254 };
const gateField = { type: "string", pattern: "^[A-Za-z0-9_-]{1,40}$" };
const authErrors = {
  "401": { description: "Missing, stale or revoked session" },
  "403": { description: "Missing event, gate or organizer access" }
};
function jsonBody(properties: Record<string, unknown>) {
  return { required: true, content: { "application/json": {
    schema: { type: "object", properties, required: Object.keys(properties) }
  } } };
}

function jsonResponse<T>(description: string, schema: T) {
  return { description, content: { "application/json": { schema } } };
}

const instant = { type: "string", format: "date-time" };
const uuid = { type: "string", format: "uuid" };
const selectionId = { type: "string", minLength: 1, maxLength: 80 };
const eventRef = { $ref: "#/components/schemas/Event" };
const eventResult = { type: "object", required: ["event"], properties: { event: eventRef } };
const eventList = {
  type: "object", required: ["events"], properties: { events: { type: "array", items: eventRef } }
};
const checkoutSchema = {
  type: "object", additionalProperties: false,
  required: ["id", "eventId", "tierId", "orderId", "amountCents", "currency", "status", "createdAt", "expiresAt", "refundedCents"],
  properties: {
    id: uuid, eventId: selectionId, tierId: selectionId,
    orderId: { type: ["string", "null"], description: "Present after issuance, otherwise null." },
    amountCents: { type: "integer", minimum: 100 }, currency: { type: "string" },
    status: { type: "string", enum: checkoutStatuses },
    createdAt: instant, expiresAt: instant, refundedCents: { type: "integer", minimum: 0 }
  }
};
const checkoutRef = { $ref: "#/components/schemas/Checkout" };
const checkoutResult = {
  type: "object", additionalProperties: false, required: ["checkout"], properties: { checkout: checkoutRef }
};
const fanResult = {
  ...checkoutResult,
  properties: {
    checkout: checkoutRef,
    url: { type: "string", format: "uri", description: "Temporary link for this buyer’s open checkout only. Never log or store it." }
  }
};
const checkoutList = {
  type: "object", additionalProperties: false, required: ["checkouts"],
  properties: { checkouts: { type: "array", items: checkoutRef } }
};
const organizerList = {
  ...checkoutList, properties: { checkouts: { type: "array", items: { $ref: "#/components/schemas/OrganizerPayment" } } }
};
const expectedIdentity = {
  name: "X-Expected-Identity-Id", in: "header", required: false, schema: { type: "string" },
  description: "Reject changes to the signed-in identity. This header cannot authorize an account."
};
const checkoutPath = [{ name: "id", in: "path", required: true, schema: uuid }, expectedIdentity];
const checkoutErrors = {
  ...authErrors, "429": { description: "Too many payment requests" },
  "409": { description: "Unavailable or unconfirmed. Refresh status before another attempt." }
};

export const OPENAPI_SPEC = {
  openapi: "3.1.0",
  info: {
    title: "ihatestubhub Fair-Value Ticketing & Anti-Scalping Engine API",
    version: "0.6.0",
    license: {
      name: "Apache-2.0",
      url: "https://www.apache.org/licenses/LICENSE-2.0"
    },
    description:
      "For an active account, send X-Expected-Identity-Id to reject a changed session with HTTP 401. Use X-Session-Mode cookie on sign-in to suppress bearer tokens in JSON. Closed-loop verified lottery, confirmed payment and atomic ticket exchange with post-commit settlement, jurisdiction-aware policy enforcement, and Open FairPass Ed25519 offline gate verification."
  },
  components: {
    schemas: {
      Event: {
        type: "object",
        required: ["id", "name", "startsAt", "currency", "publicationStatus", "allocationMode", "freeAdmission", "paidAdmission", "tiers"],
        properties: {
          id: { type: "string" }, name: { type: "string" }, slug: { type: "string" },
          venueName: { type: "string" }, city: { type: "string" }, venueTimeZone: { type: ["string", "null"] },
          startsAt: instant, currency: { type: "string" }, createdAt: instant,
          publicationStatus: { type: "string", enum: ["DRAFT", "PUBLISHED"] },
          allocationMode: { type: "string", enum: ["DIRECT", "LOTTERY"] },
          paidAdmission: { type: "boolean", description: "Use hosted checkout for direct or winning lottery seats." },
          freeAdmission: { type: "boolean", description: "Guided free admission. Both flags are false on legacy events." },
          tiers: { type: "array", items: { type: "object", properties: {
            id: { type: "string" }, name: { type: "string" }, eventId: { type: "string" },
            faceValueCents: { type: "integer" }, totalCapacity: { type: "integer" }, allocatedCount: { type: "integer" }
          } } },
          lotteryEntryCount: { type: "integer" }, lotteryStatus: { type: "string" }, policyConfig: { type: "object" }
        }
      },
      Checkout: checkoutSchema,
      OrganizerPayment: {
        ...checkoutSchema,
        required: [...checkoutSchema.required, "canRefund"],
        properties: { ...checkoutSchema.properties, canRefund: { type: "boolean",
          description: "Current eligibility hint. The refund operation checks eligibility again." } }
      }
    },
    securitySchemes: {
      stripeSignature: {
        type: "apiKey", in: "header", name: "Stripe-Signature",
        description: "Timestamped signature over the exact request body, verified within five minutes."
      },
      cookieAuth: { type: "apiKey", in: "cookie", name: "fth_session" },
      bearerAuth: {
        type: "http",
        scheme: "bearer",
        description: "Opaque session token minted via /api/auth/otp/verify or /api/auth/passkey/verify"
      }
    }
  },
  paths: {
    "/health": {
      get: {
        summary: "Service health and configured capabilities",
        responses: { "200": jsonResponse("Configuration flags, independent of provider availability", {
          type: "object", required: ["status", "defaultCurrency", "hostedCheckout", "emailSignInEnabled"],
          properties: {
            status: { const: "ok" }, service: { type: "string" }, version: { type: "string" },
            authMode: { type: "string" }, defaultCurrency: { type: "string" },
            hostedCheckout: { type: "boolean", description: "Hosted sandbox checkout is configured for the default currency." },
            emailSignInEnabled: { type: "boolean" }, demoSandboxMode: { type: "boolean" },
            dbDriver: { type: "string" }, coordinator: { type: "string" }, paymentProvider: { type: "string" },
            presets: { type: "array", items: { type: "string" } }
          }
        }) }
      }
    },
    "/ready": {
      get: {
        summary: "Check database and configured coordinator",
        responses: { "200": { description: "Ready" }, "503": { description: "Dependency unavailable" } }
      }
    },
    "/openapi.json": {
      get: { summary: "OpenAPI 3.1 machine-readable specification" }
    },
    "/api/auth/session": {
      get: { summary: "Current session identity, or null for a guest" }
    },
    "/api/auth/logout": {
      post: { summary: "Revoke the current session and clear its cookie" }
    },
    "/api/wallet": {
      get: {
        summary: "Signed-in fan’s tickets, listings, incoming transfers, draws and manual offers",
        security: [{ bearerAuth: [] }, { cookieAuth: [] }]
      }
    },
    "/api/tickets": {
      get: { summary: "List only the current account’s tickets", security: [{ bearerAuth: [] }, { cookieAuth: [] }] }
    },
    "/api/events/{eventId}/lottery": {
      get: { summary: "List only the current account’s lottery entries", security: [{ bearerAuth: [] }, { cookieAuth: [] }] }
    },
    "/api/events/{eventId}/exchange": {
      get: { summary: "List only the current account’s listings and waitlist positions", security: [{ bearerAuth: [] }, { cookieAuth: [] }] }
    },
    "/api/events/{eventId}/transfers": {
      get: { summary: "List sent transfers and unexpired incoming invitations", security: [{ bearerAuth: [] }, { cookieAuth: [] }] }
    },
    "/api/demo/reset": {
      post: {
        summary: "Reset seeded 6-country sandbox state (only enabled when DEMO_SANDBOX_MODE=true; returns 404 otherwise)"
      }
    },
    "/api/auth/otp/request": {
      post: {
        summary: "Request a six-digit email code. Resend after 60 seconds.",
        requestBody: jsonBody({ email: emailField }),
        responses: { "201": { description: "Opaque challengeId and expiresAt, independent of account or delivery status" } }
      }
    },
    "/api/auth/otp/verify": {
      post: {
        summary: "Use a code once within ten minutes and five attempts to replace the browser session",
        requestBody: jsonBody({ challengeId: { type: "string" }, code: { type: "string", pattern: "^[0-9]{6}$" } }),
        responses: { "200": { description: "Session issued" }, "400": { description: "Invalid or expired code" } }
      }
    },
    "/api/auth/passkey/register": {
      post: {
        summary: "Bind an Ed25519 Passkey public key to the authenticated identity",
        security: [{ bearerAuth: [] }, { cookieAuth: [] }]
      }
    },
    "/api/auth/passkey/challenge": {
      post: { summary: "Request random challenge nonce for Passkey authentication" }
    },
    "/api/auth/passkey/verify": {
      post: { summary: "Verify Ed25519 Passkey signature and mint session token" }
    },
    "/api/auth/me": {
      get: {
        summary: "Return authenticated verified identity and RBAC role",
        security: [{ bearerAuth: [] }, { cookieAuth: [] }]
      }
    },
    "/api/identities": {
      get: { summary: "Synthetic demo identities, empty outside isolated demos." },
      post: { summary: "Register verified fan identity (VoIP blocked, salted hash dedup)" }
    },
    "/api/organizer/events": {
      get: {
        summary: "List guided drafts and published events for this installation's organizer", security,
        responses: { "200": jsonResponse("Guided events with tiers and entry counts", eventList), ...authErrors }
      },
      post: {
        summary: "Create a private free or paid draft with one tier and a one-ticket limit", security,
        requestBody: { required: true, content: { "application/json": { schema: {
          type: "object", additionalProperties: false,
          required: ["name", "venueName", "city", "startsAt", "venueTimeZone", "allocationMode", "capacity"],
          properties: {
            requestId: { type: "string", format: "uuid", description: "Reuse for retries of the same draft form" },
            name: { type: "string", minLength: 1, maxLength: 100 },
            venueName: { type: "string", minLength: 1, maxLength: 100 },
            city: { type: "string", minLength: 1, maxLength: 100 },
            startsAt: { type: "string", format: "date-time", description: "Future UTC instant with Z suffix" },
            venueTimeZone: { type: "string", description: "IANA time zone or UTC" },
            allocationMode: { type: "string", enum: ["DIRECT", "LOTTERY"] },
            capacity: { type: "integer", minimum: 1, maximum: 10000 },
            priceCents: { type: "integer", minimum: 100, maximum: 9_999_999,
              description: "Omit for free admission. Paid events require hostedCheckout and use defaultCurrency." }
          }
        } } } },
        responses: { "201": jsonResponse("Draft saved or identical draft recovered", eventResult),
          "400": { description: "Invalid draft input" }, "409": { description: "Draft or deadline conflict, or hosted checkout unavailable" }, ...authErrors }
      }
    },
    "/api/organizer/events/{eventId}/publish": {
      post: {
        summary: "Publish a future guided event once. Paid events require more than 35 minutes until start.", security, parameters: [eventPath],
        responses: { "200": jsonResponse("Visible in the public event list", eventResult),
          "409": { description: "Event unavailable for publication" }, ...authErrors }
      }
    },
    "/api/events/{eventId}/direct-claim": {
      post: {
        summary: "Claim one free direct ticket for the signed-in fan", security, parameters: [eventPath],
        requestBody: jsonBody({ tierId: { type: "string", minLength: 1, maxLength: 80 } }),
        responses: { "201": { description: "Ticket issued without a payment request" },
          "404": { description: "Event unavailable" }, "409": { description: "Wrong mode, closed, sold out or already claimed" },
          ...authErrors }
      }
    },
    "/api/events": {
      get: { summary: "List published events, allocation modes, venue times, tiers, policies and lottery commitments",
        responses: { "200": jsonResponse("Public catalog", eventList) } },
      post: {
        summary: "Create event with jurisdiction-validated policy config (ORGANIZER_ADMIN)",
        security: [{ bearerAuth: [] }, { cookieAuth: [] }]
      }
    },
    "/api/events/{eventId}/lottery/entries": {
      post: {
        summary: "Enter once per fan. Guided events allow one seat and close at start for free events or 35 minutes earlier for paid events.",
        parameters: [eventPath], security,
        requestBody: jsonBody({ tierId: { type: "string" }, requestedQuantity: { type: "integer", minimum: 1 } }),
        responses: { "201": { description: "Lottery entry registered" }, "409": { description: "Wrong mode or closed" }, ...authErrors }
      }
    },
    "/api/events/{eventId}/lottery/draw": {
      post: {
        summary: "Draw once and reveal the seed (organizer only)", parameters: [eventPath], security,
        requestBody: jsonBody({ publicBeacon: { type: "string", minLength: 3, maxLength: 200 } }),
        responses: { "200": { description: "Draw results with entry IDs" }, "409": { description: "Draw unavailable" }, ...authErrors }
      }
    },
    "/api/lottery/{entryId}/claim": {
      post: {
        summary: "Claim a free or legacy win. For paidAdmission, use POST /api/checkouts with lotteryEntryId.",
        parameters: [{ name: "entryId", in: "path", required: true, schema: { type: "string" } }],
        responses: {
          "201": { description: "Tickets issued, with payment confirmed if required" },
          "409": { description: "Claim closed or payment unconfirmed. Check wallet before retrying." }
        },
        security: [{ bearerAuth: [] }, { cookieAuth: [] }]
      }
    },
    "/api/checkouts": {
      get: {
        summary: "List only the signed-in fan’s checkouts", security, parameters: [expectedIdentity],
        responses: { "200": jsonResponse("Newest first", checkoutList), ...authErrors, "429": checkoutErrors["429"] }
      },
      post: {
        summary: "Reserve one paid seat for the signed-in fan for 35 minutes", security, parameters: [expectedIdentity],
        description: "Reuse the same requestId and selection after an interruption. The server determines price and currency. A browser return never proves payment.",
        requestBody: { required: true, content: { "application/json": { schema: {
          type: "object", additionalProperties: false, required: ["requestId", "eventId", "tierId"],
          properties: {
            requestId: uuid, eventId: selectionId, tierId: selectionId,
            lotteryEntryId: { ...selectionId, description: "Required for the fan’s winning allocation. Omit for direct admission." }
          }
        } } } },
        responses: { "200": jsonResponse("Reservation created or recovered", fanResult),
          "400": { description: "Invalid selection" }, ...checkoutErrors }
      }
    },
    "/api/checkouts/{id}/sync": {
      post: {
        summary: "Check the fan’s payment and recover any missing ticket", security, parameters: checkoutPath,
        responses: { "200": jsonResponse("Current payment and optional resume link", fanResult), ...checkoutErrors }
      }
    },
    "/api/checkouts/{id}/cancel": {
      post: {
        summary: "Request cancellation of the fan’s unsettled checkout", security, parameters: checkoutPath,
        responses: { "200": jsonResponse("Check status for cancellation or a concurrent payment", checkoutResult), ...checkoutErrors }
      }
    },
    "/api/organizer/payments": {
      get: {
        summary: "List payment records for this installation (ORGANIZER_ADMIN)", security, parameters: [expectedIdentity],
        responses: { "200": jsonResponse("Newest first, without buyer details or payment links", organizerList),
          ...authErrors, "429": checkoutErrors["429"] }
      }
    },
    "/api/organizer/payments/{id}/sync": {
      post: {
        summary: "Reconcile a checkout and ticket status (ORGANIZER_ADMIN)", security, parameters: checkoutPath,
        responses: { "200": jsonResponse("Current reconciliation result", checkoutResult), ...checkoutErrors }
      }
    },
    "/api/organizer/payments/{id}/refund": {
      post: {
        summary: "Request a full refund of an eligible payment (ORGANIZER_ADMIN)", security, parameters: checkoutPath,
        responses: { "200": jsonResponse("Check status for pending, completed or review required", checkoutResult), ...checkoutErrors }
      }
    },
    "/api/exchange/listings": {
      post: {
        summary: "Return ACTIVE ticket to Face-Value Exchange Pool (rejects markup > 100%)",
        security: [{ bearerAuth: [] }, { cookieAuth: [] }]
      }
    },
    "/api/exchange/listings/{listingId}/withdraw": {
      post: {
        summary: "Withdraw unsold ticket from pool and increment credential version",
        security: [{ bearerAuth: [] }, { cookieAuth: [] }]
      }
    },
    "/api/events/{eventId}/waitlist": {
      post: {
        summary: "Join or upgrade the FIFO waitlist for one seat (requestedQuantity must be 1)",
        security: [{ bearerAuth: [] }, { cookieAuth: [] }]
      }
    },
    "/api/waitlist/{entryId}/claim": {
      post: {
        summary: "Complete manual checkout for a 15-minute locked FIFO waitlist offer",
        responses: {
          "200": { description: "Payment confirmed and tickets issued" },
          "409": { description: "Payment not confirmed. Check payment status before retrying." }
        },
        security: [{ bearerAuth: [] }, { cookieAuth: [] }]
      }
    },
    "/api/transfers": {
      post: {
        summary: "Initiate US-compliant controlled direct transfer (48h exact-email claim)",
        security: [{ bearerAuth: [] }, { cookieAuth: [] }]
      }
    },
    "/api/transfers/{transferId}/cancel": {
      post: {
        summary: "Sender cancels a pending transfer and restores the original ticket with a new credential version",
        security, parameters: [{ name: "transferId", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "Cancelled" }, "400": { description: "No matching pending transfer" }, ...authErrors }
      }
    },
    "/api/transfers/{transferId}/accept": {
      post: {
        summary: "Accept controlled transfer with matching verified email",
        security: [{ bearerAuth: [] }, { cookieAuth: [] }]
      }
    },
    "/api/tickets/{ticketId}/fairpass": {
      post: {
        summary: "Issue short-TTL Ed25519 Open FairPass credential (enforces delayed reveal)",
        security: [{ bearerAuth: [] }, { cookieAuth: [] }]
      }
    },
    "/api/staff/me": {
      get: { summary: "My pending invitations and active assignments", security,
        responses: { "200": { description: "Assignment ID, event, gate, status and invitation expiration" }, ...authErrors } }
    },
    "/api/staff/{id}/accept": {
      post: { summary: "Accept an invitation as its signed-in recipient", security, parameters: [assignmentPath],
        responses: { "200": { description: "Active assignment" }, "409": { description: "Invitation unavailable" }, ...authErrors } }
    },
    "/api/events/{eventId}/staff": {
      parameters: [eventPath],
      get: { summary: "Organizer roster for one event", security,
        responses: { "200": { description: "Assignments and recipient addresses" }, ...authErrors } },
      post: { summary: "Invite an operator for one event and gate for acceptance within 48 hours", security,
        requestBody: jsonBody({ email: emailField, gateId: gateField }),
        responses: { "201": { description: "Invitation recorded" }, "409": { description: "Invitation unavailable" },
          "503": { description: "Email unavailable" }, ...authErrors } }
    },
    "/api/events/{eventId}/staff/{id}/revoke": {
      post: { summary: "Revoke a pending or active gate assignment", security, parameters: [eventPath, assignmentPath],
        responses: { "200": { description: "Revoked" }, "409": { description: "Assignment unavailable" }, ...authErrors } }
    },
    "/api/events/{eventId}/gate/bundle": {
      get: { summary: "Event verification bundle for assigned operators and organizers", security, parameters: [eventPath],
        responses: { "200": { description: "Verification data and revocations for one event" }, ...authErrors } }
    },
    "/api/events/{eventId}/gate/checkin": {
      post: {
        summary: "Check in with an active event and gate assignment or organizer access",
        parameters: [eventPath], requestBody: jsonBody({ token: { type: "string", minLength: 10, maxLength: 4096 }, gateId: gateField }),
        security, responses: { "200": { description: "Admitted with signed receipt" },
          "409": { description: "Entry denied" }, ...authErrors }
      }
    },
    "/api/events/{eventId}/gate/sync-batch": {
      post: {
        summary: "Sync up to 200 scans. Operators must provide the current assignmentId per scan.",
        parameters: [eventPath], requestBody: jsonBody({ scans: { type: "array", minItems: 1, maxItems: 200, items: {
          type: "object", required: ["token", "gateId", "scannedAtUnixSec"],
          properties: { token: { type: "string", minLength: 10, maxLength: 4096 }, gateId: gateField,
            assignmentId: { type: "string", minLength: 1, maxLength: 64, description: "Required except for organizers" },
            scannedAtUnixSec: { type: "integer", minimum: 1, description: "During the grant and at most 60 seconds ahead of server time" } }
        } } }),
        security, responses: { "200": { description: "Per-scan outcomes in submission order" },
          "400": { description: "Invalid batch" }, ...authErrors }
      }
    },
    "/api/admin/jobs/expire-offers": {
      post: {
        summary: "Recycle stale 15-minute manual waitlist holds (ORGANIZER_ADMIN)",
        security: [{ bearerAuth: [] }, { cookieAuth: [] }]
      }
    },
    "/api/admin/jobs/release-settlements": {
      post: {
        summary: "Release undisputed post-event deferred seller settlements (ORGANIZER_ADMIN)",
        security: [{ bearerAuth: [] }, { cookieAuth: [] }]
      }
    },
    "/webhooks/stripe": {
      post: {
        summary: "Reconcile signed sandbox Checkout, refund and dispute notifications",
        security: [{ stripeSignature: [] }],
        description: "Send the original JSON bytes, up to 512 KiB. Hosted checkout requires livemode false. Duplicate notifications can be acknowledged safely.",
        requestBody: { required: true, content: { "application/json": { schema: {
          type: "object", required: ["id", "type", "data"], properties: {
            id: { type: "string", minLength: 1, maxLength: 180 },
            type: { type: "string", maxLength: 120 }, livemode: { const: false },
            data: { type: "object", required: ["object"], properties: { object: { type: "object" } } }
          }
        } } } },
        responses: {
          "200": jsonResponse("Notification acknowledged", {
            type: "object", required: ["processed"], properties: { processed: { const: true } }
          }),
          "400": { description: "Invalid signature, body or mode" },
          "413": { description: "Notification exceeds 512 KiB" },
          "503": { description: "Reconciliation pending. Retry delivery." }
        }
      }
    },
    "/api/privacy/gdpr-erase": {
      post: {
        summary: "Execute EU/UK GDPR Article 17 identity pseudonymization while preserving immutable financial audit trail per Art. 17(3)(b)",
        security: [{ bearerAuth: [] }, { cookieAuth: [] }]
      }
    },
    "/api/events/{eventId}/telemetry": {
      get: { summary: "Venue telemetry and audit ledger for organizers", security, parameters: [eventPath],
        responses: { "200": { description: "Venue telemetry" }, ...authErrors } }
    }
  }
} as const;
