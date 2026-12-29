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
      "For an active account, send X-Expected-Identity-Id to reject a changed session with HTTP 401. Use X-Session-Mode cookie on sign-in to suppress bearer tokens in JSON. Closed-loop verified lottery, confirmed payment and atomic ticket exchange with post-commit settlement, jurisdiction-aware policy enforcement, and Open FairPass Ed25519 offline gate verification."
  },
  components: {
    securitySchemes: {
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
      post: { summary: "Request time-limited 6-digit OTP verification challenge" }
    },
    "/api/auth/otp/verify": {
      post: { summary: "Verify OTP and replace the current browser session" }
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
    "/api/events": {
      get: { summary: "List events, tiers, policy configs, and Commit-Reveal hashes" },
      post: {
        summary: "Create event with jurisdiction-validated policy config (ORGANIZER_ADMIN)",
        security: [{ bearerAuth: [] }, { cookieAuth: [] }]
      }
    },
    "/api/events/{eventId}/lottery/entries": {
      post: {
        summary: "Submit verified fan entry into Commit-Reveal lottery",
        security: [{ bearerAuth: [] }, { cookieAuth: [] }]
      }
    },
    "/api/events/{eventId}/lottery/draw": {
      post: {
        summary: "Execute deterministic verifiable lottery draw and reveal seed (ORGANIZER_ADMIN)",
        security: [{ bearerAuth: [] }, { cookieAuth: [] }]
      }
    },
    "/api/lottery/{entryId}/claim": {
      post: {
        summary: "Pay face value and mint primary tickets for a winning lottery allocation",
        responses: {
          "201": { description: "Payment confirmed and tickets issued" },
          "409": { description: "Payment not confirmed. Check payment status before retrying." }
        },
        security: [{ bearerAuth: [] }, { cookieAuth: [] }]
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
    "/api/events/{eventId}/gate/bundle": {
      get: { summary: "Staff event verification bundle and revocation list", security: [{ bearerAuth: [] }, { cookieAuth: [] }] }
    },
    "/api/events/{eventId}/gate/checkin": {
      post: {
        summary: "Verify FairPass and commit gate check-in with signed receipt (GATE_STAFF or ORGANIZER_ADMIN)",
        security: [{ bearerAuth: [] }, { cookieAuth: [] }]
      }
    },
    "/api/events/{eventId}/gate/sync-batch": {
      post: {
        summary: "Reconcile batched offline gate scans and audit cross-gate collisions (GATE_STAFF or ORGANIZER_ADMIN)",
        security: [{ bearerAuth: [] }, { cookieAuth: [] }]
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
      post: { summary: "HMAC-SHA256 verified Stripe webhook receiver for chargeback dispute freeze" }
    },
    "/api/privacy/gdpr-erase": {
      post: {
        summary: "Execute EU/UK GDPR Article 17 identity pseudonymization while preserving immutable financial audit trail per Art. 17(3)(b)",
        security: [{ bearerAuth: [] }, { cookieAuth: [] }]
      }
    },
    "/api/events/{eventId}/telemetry": {
      get: { summary: "Venue telemetry and audit ledger for staff", security: [{ bearerAuth: [] }, { cookieAuth: [] }] }
    }
  }
} as const;
