/**
 * Machine-readable OpenAPI 3.1 specification for the ihatestubhub API.
 * Served live at GET /openapi.json for mobile SDK & external ticketer client generation.
 */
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
      get: { summary: "Signed-in fan’s tickets, listings, incoming transfers, draws and manual offers" }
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
    "/api/identities": {
      get: { summary: "Local demo identities. Empty outside the sandbox in production." },
      post: { summary: "Create a test identity in development or the sandbox" }
    },
    "/api/events": {
      get: { summary: "List events, tiers, policy configs, and Commit-Reveal hashes" },
      post: {
        summary: "Create event (event manager or admin). Only admins may configure issuer integrations.",
        security: [{ bearerAuth: [] }]
      }
    },
    "/api/events/{eventId}/lottery/entries": {
      post: {
        summary: "Submit verified fan entry into Commit-Reveal lottery",
        security: [{ bearerAuth: [] }]
      }
    },
    "/api/events/{eventId}/lottery/draw": {
      post: {
        summary: "Execute deterministic verifiable lottery draw and reveal seed (ORGANIZER_ADMIN)",
        security: [{ bearerAuth: [] }]
      }
    },
    "/api/lottery/{entryId}/claim": {
      post: {
        summary: "Claim a winning allocation or start or resume its hosted checkout",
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
        responses: { "200": { description: "Checkout status PENDING, FAILED, EXPIRED or PAID" } }
      }
    },
    "/api/exchange/listings": {
      post: {
        summary: "Return ACTIVE ticket to Face-Value Exchange Pool (rejects markup > 100%)",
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
        summary: "Join or upgrade the FIFO waitlist for one seat (requestedQuantity must be 1)",
        security: [{ bearerAuth: [] }]
      }
    },
    "/api/waitlist/{entryId}/claim": {
      post: {
        summary: "Complete manual checkout for a 15-minute locked FIFO waitlist offer",
        security: [{ bearerAuth: [] }]
      }
    },
    "/api/transfers": {
      post: {
        summary: "Initiate US-compliant controlled direct transfer (48h exact-email claim)",
        security: [{ bearerAuth: [] }]
      }
    },
    "/api/transfers/{transferId}/accept": {
      post: {
        summary: "Accept controlled transfer with matching verified email",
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
        summary: "Recycle stale 15-minute manual waitlist holds (ORGANIZER_ADMIN)",
        security: [{ bearerAuth: [] }]
      }
    },
    "/api/admin/jobs/release-settlements": {
      post: {
        summary: "Release undisputed post-event deferred seller settlements (ORGANIZER_ADMIN)",
        security: [{ bearerAuth: [] }]
      }
    },
    "/webhooks/stripe": {
      post: { summary: "Verify Stripe Checkout updates and freeze disputed transactions" }
    },
    "/api/privacy/gdpr-erase": {
      post: {
        summary: "Execute EU/UK GDPR Article 17 identity pseudonymization while preserving immutable financial audit trail per Art. 17(3)(b)",
        security: [{ bearerAuth: [] }]
      }
    },
    "/api/events/{eventId}/telemetry": {
      get: { summary: "Venue telemetry and audit ledger for organizers", security: [{ bearerAuth: [] }] }
    }
  }
} as const;
