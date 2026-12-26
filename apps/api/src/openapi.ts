/**
 * Machine-readable OpenAPI 3.1 specification for the ihatestubhub API.
 * Served live at GET /openapi.json for mobile SDK & external ticketer client generation.
 */
export const OPENAPI_SPEC = {
  openapi: "3.1.0",
  info: {
    title: "ihatestubhub Fair-Value Ticketing & Anti-Scalping Engine API",
    version: "0.7.0",
    license: {
      name: "Apache-2.0",
      url: "https://www.apache.org/licenses/LICENSE-2.0"
    },
    description:
      "Closed-loop verified lottery, zero-escrow atomic Refund-and-Reissue face-value exchange, jurisdiction-aware policy enforcement, and Open FairPass Ed25519 offline gate verification."
  },
  components: {
    securitySchemes: {
      bearerAuth: {
        type: "http",
        scheme: "bearer",
        description: "Opaque session token minted via /api/auth/otp/verify or /api/auth/passkey/verify"
      }
    }
  },
  paths: {
    "/health": {
      get: { summary: "Service health, coordinator mode, and payment provider metadata" }
    },
    "/ready": {
      get: {
        summary: "Check database and configured coordinator",
        responses: { "200": { description: "Ready" }, "503": { description: "Dependency unavailable" } }
      }
    },
    "/api/pilot": {
      get: { summary: "Show the isolated pilot origin and enabled providers. Disabled by default." }
    },
    "/api/pilot/receipts": {
      post: {
        summary: "Check signed test callbacks for a pilot run using its runId, sessionId, refundId and intentId",
        responses: {
          "200": { description: "Expiry, refund and dispute receipt flags" },
          "400": { description: "Invalid run or provider references" },
          "404": { description: "Pilot disabled" }
        }
      }
    },
    "/openapi.json": {
      get: { summary: "OpenAPI 3.1 machine-readable specification" }
    },
    "/api/site": {
      get: { summary: "Current public site override or null when deployment settings apply" }
    },
    "/api/organizer/members": {
      get: { summary: "List company delegates and their access revisions (admin)", security: [{ bearerAuth: [] }] },
      post: { summary: "Grant a new work address a designer, event manager, gate supervisor or finance role (admin)", security: [{ bearerAuth: [] }] }
    },
    "/api/organizer/members/{id}": {
      post: { summary: "Change, remove or restore a role at the current revision and end previous sessions (admin)", security: [{ bearerAuth: [] }] }
    },
    "/api/organizer/issuer": {
      get: { summary: "List reserved external exchange tickets awaiting confirmation (admin)", security: [{ bearerAuth: [] }] }
    },
    "/api/organizer/issuer/{ticketId}/retry": {
      post: {
        summary: "Retry external issuer confirmation without repeating payment (admin)",
        security: [{ bearerAuth: [] }],
        parameters: [{ name: "ticketId", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "Confirmed" }, "409": { description: "Unavailable or already processed" } }
      }
    },
    "/api/organizer/payments": {
      get: { summary: "List company payment attempts and recent checks by view, q and page (finance or admin)", security: [{ bearerAuth: [] }] }
    },
    "/api/organizer/payments/{kind}/{id}/recheck": {
      post: { summary: "Verify an existing payment or refund and audit the result (admin)", security: [{ bearerAuth: [] }] }
    },
    "/api/organizer/finance": {
      get: { summary: "Read gross paid orders and settlement balances per event in minor units (finance or admin)", security: [{ bearerAuth: [] }] }
    },
    "/api/organizer/site": {
      get: { summary: "Read organizer draft and publication revision", security: [{ bearerAuth: [] }] },
      post: { summary: "Save a draft (designer or admin), publish or roll back (admin) at a specific revision", security: [{ bearerAuth: [] }] }
    },
    "/api/organizer/images": {
      post: { summary: "Upload a private logo or banner of at most 1 MiB", security: [{ bearerAuth: [] }] }
    },
    "/api/site/images/{id}": {
      get: { summary: "Read a published logo or banner. Other images require organizer access." }
    },
    "/api/organizer/staff": {
      get: { summary: "Review assignments and latest scanner reports", security: [{ bearerAuth: [] }] },
      post: { summary: "Invite a work address to one event and gate for acceptance within 48 hours", security: [{ bearerAuth: [] }] }
    },
    "/api/organizer/staff/{id}/revoke": {
      post: { summary: "Revoke an invitation or active gate assignment", security: [{ bearerAuth: [] }] }
    },
    "/api/staff/assignments": {
      get: { summary: "List the signed-in employee’s own assignments", security: [{ bearerAuth: [] }] }
    },
    "/api/staff/assignments/{id}/accept": {
      post: { summary: "Accept a pending invitation", security: [{ bearerAuth: [] }] }
    },
    "/api/staff/assignments/{id}/report": {
      post: { summary: "Report device queue counts and rejected scan references", security: [{ bearerAuth: [] }] }
    },
    "/api/organizer/reports/{id}/review": {
      post: { summary: "Acknowledge a specific revision of rejected scans without admitting tickets", security: [{ bearerAuth: [] }] }
    },
    "/api/auth/session": {
      get: { summary: "Current session identity, or null for a guest" }
    },
    "/api/wallet": {
      get: {
        summary: "Signed-in fan’s tickets, listings, incoming transfers, draws and manual offers",
        security: [{ bearerAuth: [] }]
      }
    },
    "/api/demo/reset": {
      post: {
        summary: "Reset seeded 6-country sandbox state (only enabled when DEMO_SANDBOX_MODE=true; returns 404 otherwise)"
      }
    },
    "/api/auth/fan/request": {
      post: {
        summary: "Send a customer email code. Verification creates a FAN account only for an unclaimed address.",
        requestBody: { required: true, content: { "application/json": {
          schema: { type: "object", required: ["email"], properties: { email: { type: "string", format: "email" } } }
        } } },
        responses: { "201": { description: "Challenge ID and expiry for OTP verification" } }
      }
    },
    "/api/auth/otp/request": {
      post: { summary: "Request time-limited 6-digit OTP verification challenge" }
    },
    "/api/auth/otp/verify": {
      post: { summary: "Verify OTP and mint HttpOnly cookie + Bearer session token" }
    },
    "/api/auth/passkey/register": {
      post: {
        summary: "Bind an Ed25519 Passkey public key to the authenticated identity",
        security: [{ bearerAuth: [] }]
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
        security: [{ bearerAuth: [] }]
      }
    },
    "/api/auth/verification": {
      get: { summary: "Fan’s current identity, available verification methods and pending check", security: [{ bearerAuth: [] }] },
      post: {
        summary: "Open a hosted identity check for the authenticated fan",
        security: [{ bearerAuth: [] }],
        requestBody: { required: true, content: { "application/json": {
          schema: { type: "object", required: ["method"], properties: { method: { type: "string", enum: ["sms", "kyc"] } } }
        } } },
        responses: { "201": { description: "Temporary provider link and check expiry" } }
      }
    },
    "/api/auth/verification/cancel": {
      post: { summary: "Invalidate the fan’s pending verification by checkId", security: [{ bearerAuth: [] }] }
    },
    "/webhooks/identity": {
      post: { summary: "Receive a verification result using the per-check callback bearer credential" }
    },
    "/api/identities": {
      get: { summary: "Local demo identities. Empty outside the sandbox in production." },
      post: { summary: "Create a test identity in development or the sandbox" }
    },
    "/api/events": {
      get: { summary: "List events, tiers, policy configs, and Commit-Reveal hashes" },
      post: {
        summary: "Create event (event manager or admin). Only admins may configure issuer integrations.",
        description: "Provide a future startsAt instant in UTC and an optional named venue timeZone.",
        security: [{ bearerAuth: [] }]
      }
    },
    "/api/events/{eventId}/purchase": {
      post: {
        summary: "Reserve a direct purchase at the quoted total. Reuse the request ID on retry.",
        description: "New direct sales close at startsAt. Retrying an existing request can still return its result.",
        parameters: [{ in: "path", name: "eventId", required: true, schema: { type: "string" } }],
        security: [{ bearerAuth: [] }],
        requestBody: { required: true, content: { "application/json": { schema: {
          type: "object", required: ["tierId", "quantity", "amountCents", "currency", "requestId"],
          properties: {
            tierId: { type: "string" }, quantity: { type: "integer", minimum: 1 },
            amountCents: { type: "integer", minimum: 0 }, currency: { type: "string" },
            requestId: { type: "string", format: "uuid" }
          }
        } } } },
        responses: {
          "200": { description: "Issued order or terminal purchase status" },
          "202": { description: "Reservation with checkoutId, expiresAt and optional checkoutUrl" }
        }
      }
    },
    "/api/checkout/{id}/cancel": {
      post: {
        summary: "Request cancellation of a direct reservation and reconcile racing payments",
        parameters: [{ in: "path", name: "id", required: true, schema: { type: "string", format: "uuid" } }],
        security: [{ bearerAuth: [] }],
        responses: { "200": { description: "Reconciled purchase status" } }
      }
    },
    "/api/events/{eventId}/lottery/entries": {
      post: {
        summary: "Submit a verified fan entry before event start while the lottery is open",
        security: [{ bearerAuth: [] }]
      }
    },
    "/api/events/{eventId}/lottery/draw": {
      post: {
        summary: "Draw the lottery and reveal the seed before event start (ORGANIZER_ADMIN)",
        security: [{ bearerAuth: [] }]
      }
    },
    "/api/lottery/{entryId}/claim": {
      post: {
        summary: "Claim a winning allocation or start or resume its hosted checkout",
        description: "New claims close at startsAt. Use the status endpoint to reconcile a previous payment.",
        parameters: [{ in: "path", name: "entryId", required: true, schema: { type: "string" } }],
        security: [{ bearerAuth: [] }],
        responses: {
          "201": { description: "Issued order and tickets" },
          "202": { description: "Checkout ID, status and an optional URL for an open session" }
        }
      }
    },
    "/api/checkout/{id}/status": {
      post: {
        summary: "Recheck the signed-in customer's payment and issue confirmed tickets once",
        parameters: [{ in: "path", name: "id", required: true, schema: { type: "string", format: "uuid" } }],
        security: [{ bearerAuth: [] }],
        responses: { "200": { description: "Checkout status PENDING, FAILED, EXPIRED, CANCELLED, READY for setup, PAID for issuance, REFUND_PENDING, REFUND_REVIEW or REFUNDED" } }
      }
    },
    "/api/events/{eventId}/exchange": {
      get: {
        summary: "Open listing and waiting entry counts for an event",
        parameters: [{ name: "eventId", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "openListings and waitingEntries counts. Disposable demos return sample rows." } }
      }
    },
    "/api/exchange/listings": {
      post: {
        summary: "Return ACTIVE ticket to Face-Value Exchange Pool (rejects markup > 100%)",
        description: "The event policy sets the pool opening time and the exclusive closing time.",
        security: [{ bearerAuth: [] }]
      }
    },
    "/api/exchange/listings/{listingId}/withdraw": {
      post: {
        summary: "Withdraw unsold ticket from pool and increment credential version",
        security: [{ bearerAuth: [] }]
      }
    },
    "/api/events/{eventId}/waitlist": {
      post: {
        summary: "Join the single-seat waitlist. Stripe Auto-Buy requires an explicit total in minor units.",
        description: "Enrollment can precede the pool opening and ends at the event's exchange cutoff.",
        parameters: [{ in: "path", name: "eventId", required: true, schema: { type: "string" } }],
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["tierId"],
                properties: {
                  tierId: { type: "string" },
                  requestedQuantity: { type: "integer", const: 1 },
                  autoBuy: { type: "boolean", default: false },
                  autoBuyMaxCents: { type: "integer", minimum: 1 }
                }
              }
            }
          }
        },
        responses: {
          "201": { description: "Waitlist entry and any offer" },
          "202": { description: "Hosted payment setup with checkoutId, status and optional checkoutUrl" }
        }
      }
    },
    "/api/waitlist/{entryId}/cancel": {
      post: {
        summary: "Cancel a waiting Stripe entry and revoke Auto-Buy before a match",
        security: [{ bearerAuth: [] }],
        parameters: [{ in: "path", name: "entryId", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "Waitlist entry cancelled" } }
      }
    },
    "/api/waitlist/{entryId}/claim": {
      post: {
        summary: "Start or resume manual checkout for a reserved offer",
        description: "New payments require both an unexpired reservation and an open exchange window.",
        security: [{ bearerAuth: [] }],
        parameters: [{ in: "path", name: "entryId", required: true, schema: { type: "string" } }],
        responses: {
          "200": { description: "Completed exchange" },
          "202": { description: "Hosted exchange payment with checkoutId, status and optional checkoutUrl" }
        }
      }
    },
    "/api/transfers": {
      post: {
        summary: "Reserve a ticket for a matching recipient until the event policy deadline",
        responses: { "201": { description: "Transfer ID, status and expiresAt timestamp" } },
        security: [{ bearerAuth: [] }]
      }
    },
    "/api/transfers/{transferId}/accept": {
      post: {
        summary: "Accept controlled transfer with matching verified email",
        responses: {
          "200": { description: "Original ticket revoked and one replacement issued" },
          "400": { description: "Invitation expired, unavailable or ineligible. Refresh the wallet." }
        },
        security: [{ bearerAuth: [] }]
      }
    },
    "/api/tickets/{ticketId}/fairpass": {
      post: {
        summary: "Issue short-TTL Ed25519 Open FairPass credential (enforces delayed reveal)",
        security: [{ bearerAuth: [] }]
      }
    },
    "/api/events/{eventId}/gate/bundle": {
      get: { summary: "Staff event verification bundle and revocation list", security: [{ bearerAuth: [] }] }
    },
    "/api/events/{eventId}/gate/checkin": {
      post: {
        summary: "Verify FairPass and commit gate check-in with signed receipt (GATE_STAFF or ORGANIZER_ADMIN)",
        security: [{ bearerAuth: [] }]
      }
    },
    "/api/events/{eventId}/gate/sync-batch": {
      post: {
        summary: "Reconcile batched offline gate scans and audit cross-gate collisions (GATE_STAFF or ORGANIZER_ADMIN)",
        security: [{ bearerAuth: [] }]
      }
    },
    "/api/admin/jobs/expire-offers": {
      post: {
        summary: "Expire transfer invitations, reconcile payments and recycle waitlist offers (ORGANIZER_ADMIN)",
        responses: {
          "200": { description: "Counts for expiredTransferCount, restoredTicketCount, expiredCount and rematchedCount" }
        },
        security: [{ bearerAuth: [] }]
      }
    },
    "/api/admin/jobs/release-settlements": {
      post: {
        summary: "Release due undisputed seller settlements and reconcile pending refunds (ORGANIZER_ADMIN)",
        security: [{ bearerAuth: [] }]
      }
    },
    "/webhooks/stripe": {
      post: { summary: "Verify Stripe checkout, refund and dispute updates" }
    },
    "/api/privacy/gdpr-erase": {
      post: {
        summary: "Pseudonymize the local account, cancel incoming invitations and revoke sessions",
        responses: {
          "200": { description: "Account erased. Order and audit references retained." },
          "400": { description: "Erasure deferred for active tickets or unsettled payments." }
        },
        security: [{ bearerAuth: [] }]
      }
    },
    "/api/events/{eventId}/telemetry": {
      get: { summary: "Venue telemetry and audit ledger for organizers", security: [{ bearerAuth: [] }] }
    }
  }
} as const;
