# P0.2 beta · Email sign-in and gate staff

Use this guide for one organizer on one installation. Start with separate, disposable browser profiles. The local test provides its own events and simulated inbox. Real delivery, independent mailboxes and physical scanners need separate trials. Live sales remain closed.

## Reproduce the private rehearsal

Use Node.js 22, the locked dependencies, Playwright Chromium and a local Docker daemon for the PostgreSQL check. Run these commands from the repository root without database or provider credentials.

```sh
npm ci
npm run build
npm run typecheck
npm test
npm run test:issuance:postgres
npx playwright install chromium
npm run test:e2e -- e2e/staff.spec.ts --forbid-only --retries=0
```

The browser fixture runs the built website and API on loopback with a fresh database. A private channel inside the test runner delivers synthetic codes. There is no web inbox, shared code or external send. Desktop and mobile-sized browser sessions sign in independently. The test holds a valid permission response until after revocation and checks that it cannot reopen the scanner. Both browsers then sign out and register new fans. The new sessions must have no staff assignments or organizer privileges.

The disposable demo is a separate walkthrough. It may preview codes and switch personas. Use synthetic data only. It never sends mail. Never point it at a persistent database.

## Set up the first organizer

Use a private, empty installation and an operator with database access. Back up existing data before initializing a service. Initialization runs the same schema setup as the API.

1. Build the API with `npm run build`. Turn off both `DEMO_SANDBOX_MODE` and `SEED_DEMO_DATA`.
2. Inject exactly one persistent database setting into the command environment. Use `DATABASE_URL` for PostgreSQL or `PGLITE_DATA_DIR` for a local rehearsal. Close any process using the same PGlite directory first.
3. Run `npm run organizer:init` with a trusted private input stream containing just the organizer's new email address. For example, an operator can run `npm run organizer:init < "$PRIVATE_ORGANIZER_INPUT"` with a restricted input file outside the checkout. Keep the address out of command arguments, shell history, logs and Git.
4. Expect a confirmation without an address. The command rejects interactive input, extra arguments, an existing organizer and an address that already belongs to an account. It never promotes a fan. There is no public administrator setup endpoint.

A suspended organizer still prevents setup. A completed account erasure retires the role and invalidates old sessions. Only a database operator can initialize a replacement when no organizer remains. Do not erase accounts to recover a lost mailbox. Recover access with the mailbox owner first.

## Optional delivery for an authorized trial

Keep ingress private and follow the [deployment checklist](DEPLOYMENT.md#production-go-live-checklist). Use separate test inboxes with permission. A configured server can send real messages and incur provider charges.

- Keep the demo and seed flags off. Set a stable private `IDENTITY_PEPPER` shared by all API replicas. Preserve the installation's existing production secrets. Leave `PAYMENT_PROVIDER=mock` for an infrastructure rehearsal. Simulated charging is disabled outside the disposable demo.
- Inject `RESEND_API_KEY`, `MAIL_FROM` and `PUBLIC_WEB_URL` into the API process only. Use a sending-only key for a verified test domain, a plain sender address and the canonical HTTPS website origin without a path, credentials, query or fragment. Never place these values in public site settings or client builds.
- Leaving all three mail settings empty disables delivery. Incomplete settings fail startup outside the sandbox. Check `emailSignInEnabled` on `GET /health` after restarting. This flag reports configuration only. Verify actual receipt and successful sign-in before opening a venue.
- The provider receives the recipient, sender, site origin and either a short-lived code or the invitation deadline. The Resend invitation omits the event and gate. The recipient reviews those details after signing in. Keep message bodies, codes, recipient lists and provider logs private. Disable delivery after a trial and revoke temporary keys.

## Sign in and recover access

Open **Account** and enter the inbox for the existing account. New fans can register first. Invited operators already have an account. Choose **Send code**, enter the six digits in the original tab and choose **Verify code**. Sign out before sharing a device.

A code works once, within ten minutes. Five wrong six-digit entries invalidate the challenge. Wait 60 seconds between requests. A newly issued code replaces the previous one. An unknown address, a suppressed resend or a delivery failure produces the same request response. The response alone cannot confirm delivery.

If no code arrives, check the address, inbox and spam folder. After the cooldown, use **Resend code** and enter the latest code. If the tab was closed, sign in again with the same email. An interrupted or unconfirmed send leaves the code unusable. If repeated delivery fails, have the operator check sender and service configuration privately. There is no fallback code or email-change shortcut.

## Invite, admit and revoke

1. After [publishing a free event](FREE_EVENTS.md), the organizer opens **Account**, selects an existing **Staff event**, enters **Staff email** and **Assigned gate**, then chooses **Send invitation**. Gate labels accept 1–40 ASCII letters, digits, underscores or hyphens. The server stores uppercase labels. Send a separate invitation for each gate.
2. The recipient signs in to the invited inbox and opens **Account → My gate assignments**. Review the event and gate, then **Accept invitation** within 48 hours. The invitation message itself grants no access. An existing fan keeps their role and wallet. A new invitee receives an email-only account.
3. Open **Venue Ops** and select an assigned event and gate. Follow the [scanning guide](VENUE_SCANNING.md). A staff role alone grants no entry rights. A signed-in organizer has installation-wide access, including rosters, recipient addresses and telemetry. Use separate deployments for unrelated organizers.
4. Reconcile queues before ending a shift. In **Account**, the organizer chooses **Revoke** and confirms. Pending and active assignments can be revoked. Accepted access continues until revocation or account erasure. Revoking one gate leaves other grants and the user's account intact.

An expired or revoked invitation needs a fresh invitation and acceptance. If the server reports a conflict, refresh the event roster before retrying. A failed invitation send rolls back the new invitation and any newly created account. Mail acceptance and the database commit are separate operations. A delayed message may point to an invitation that no longer exists. The current roster is authoritative.

## API and offline limits

See `GET /openapi.json` for request shapes. Session identity determines the caller.

| Operation | Authorization |
| --- | --- |
| `POST /api/auth/otp/request` and `/api/auth/otp/verify` | Request a challenge, then submit its ID and six-digit code. Browser clients use the session cookie. |
| `GET /api/staff/me` and `POST /api/staff/{id}/accept` | Signed-in recipient only. No other staff addresses appear. |
| `GET` or `POST /api/events/{eventId}/staff` and `POST /api/events/{eventId}/staff/{id}/revoke` | Organizer only. Audit records identify the actor, event, assignment and gate. |
| Event `gate/bundle`, `gate/checkin` and `gate/sync-batch` | Organizer or active staff. Bundle access requires an assignment for the event. Entry also checks the gate. |

Every staff scan in a batch must carry the original active `assignmentId`, matching event and gate, and a timestamp within the grant. A batch contains 1–200 scans. An unauthorized scan blocks the whole batch before admission. Validly authorized batches report per-scan outcomes in input order. Overlapping batches lock tickets in consistent order. Scanner time is self-reported to the second. Synchronize the device clock before use.

A disconnected phone cannot receive a revocation or learn about another gate's admission. Reconnect and refresh before resuming online work. Revocation blocks new server operations after it commits. Offline storage can still contain private pass data. Changing accounts or issuing a new grant never reassigns the old queue. Keep the device for supervisor review and avoid clearing browser storage while records remain unresolved.

## Local verification · 2026-12-29

The local beta passed the build, typecheck, 200 tests including the privacy suite, 46 PostgreSQL checks and 21 Chromium scenarios with retries disabled. The PostgreSQL run repeats selected integration cases with a second database driver. The container rehearsal covered the web proxy, PostgreSQL and Redis dependency recovery. GitHub Actions run 51 subsequently passed both jobs on the P0.2 branch. External delivery, live providers, hardware and a public deployment remain unverified.
