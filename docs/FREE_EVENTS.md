# P0.3 beta · Run a free event

One installation serves one organizing team. Each new free event has one general admission tier, 1–10,000 places and one ticket per fan account. Pick direct entry or a lottery before saving the draft. Neither path collects money, requests payment details or enables transfers, resale or a waitlist.

## Run the complete local rehearsal

Use Node.js 22, the locked dependencies and Playwright Chromium. Leave all service credentials and database settings out of the test environment. The full PostgreSQL suite also needs a local Docker daemon.

```sh
npm ci
npm run build
npx playwright install chromium
npm run test:e2e -- e2e/free-events.spec.ts e2e/venue-time.spec.ts --forbid-only --retries=0
```

The test starts with an empty private installation on loopback. It creates an organizer, signs in with codes from a simulated inbox and uses separate browser profiles for the fan and operator. It publishes two events, decodes their wallet QR images through a simulated camera, admits both tickets once and confirms that repeat scans fail. The browser fixture has no public inbox endpoint. Never put codes, email addresses, ticket data, links containing credentials or browser traces into project files.

## Prepare a private installation

Follow [first organizer setup and email sign-in](STAFF_ACCESS.md). Use HTTPS for a physical phone. Keep the marketplace, wallet and venue operations enabled. Enable the lottery feature for a draw. A custom theme must expose the corresponding views. Keep a dedicated scanner profile and use separate inboxes for any authorized delivery trial.

### 1. Save and publish

1. Sign in as the organizer. Open **Account → Create free event**.
2. Enter the event name, venue, city, capacity and local start time. Verify the venue time zone, especially if the organizer is elsewhere. The form accepts an IANA zone such as `Asia/Hong_Kong` or `UTC`. A skipped or repeated clock time needs a different time. The server stores the UTC instant and venue zone.
3. Choose **Direct entry** or **Lottery**, then **Save draft**. Check the name, clock time, UTC offset, venue and allocation before publication. Drafts survive a reload. Only the organizer can list them.
4. Select **Publish event**. Open **View event** and check the public listing in a separate profile. The public catalog, embedded widget and gate routes exclude drafts. This beta does not offer post-publication editing or reversal.
5. In the staff section, [invite the operator to the published event and gate](STAFF_ACCESS.md#invite-admit-and-revoke). Have them sign in and accept the assignment before opening the gate.

If a save appears to time out, choose **Refresh events** first. Retry the same form only when needed. It reuses its request ID and can recover an identical draft. Reloading the entire page or starting a new form gives a new request ID. Check existing drafts before creating another.

### 2. Get a ticket

| Direct entry | Lottery |
| --- | --- |
| Open the event and sign in as a fan. Choose **Get free ticket**. | Sign in and choose **Enter free lottery**. The registration appears in **Tickets**. |
| The last available place goes to the first successful transaction. | The organizer checks the entry count with **Refresh events**, then selects **Draw lottery → Confirm draw**. This closes registration. |
| Open **View my tickets** and check the assigned seat. | Winners choose **Claim free ticket** in **Tickets**. Other entrants see **Not selected**. No ticket is issued for registration alone. |

The organizer must draw before the event starts and leave enough time for winners to claim. Publication, registration, drawing and claiming close at the scheduled start. Unclaimed wins do not move to another fan in this version. Existing tickets remain available for admission. A check-in never resets the original entitlement. If a response is lost, refresh the event and check the wallet before retrying.

A successful account erasure withdraws pending free lottery entries. An outstanding win defers erasure through its claim window. Active tickets also defer erasure. These controls operate per account. The email trial does not establish a person's real-world identity.

### 3. Verify entry

The fan opens **Tickets → Game Day Pass** and selects the correct event. A free ticket has an immediately available, rotating FairPass. The operator opens **Venue Ops**, selects the assigned event and gate, then uses **Start Camera → Commit Entry**. Check the gate, seat and signed confirmation before admitting the fan. A second submission must be refused. Refresh the fan wallet and verify the checked-in status.

Follow the [venue guide](VENUE_SCANNING.md) for camera permissions and outages. Two disconnected gates can accept the same ticket provisionally. The local camera test establishes online behavior only.

## Integration and scope

- Use the authenticated `GET` and `POST /api/organizer/events` routes and `POST /api/organizer/events/{eventId}/publish`. A draft may include a UUID `requestId` for retries. The legacy `POST /api/events` still publishes immediately. Use the organizer routes for draft review.
- Public events include `publicationStatus`, `allocationMode`, `freeAdmission` and `venueTimeZone`. Only a published direct event created by the free workflow accepts `POST /api/events/{eventId}/direct-claim` with its tier ID. A zero price on an older event does not enable this route.
- Lottery registration, draw and winner claims use the existing routes in `GET /openapi.json`. The rehearsal uses a browser-generated public value for the draw. Independent randomness verification remains open. Never submit private data as a public draw value.
- The [payment and account guide](PAYMENT_SAFETY.md) describes transfer cancellation and expiry recovery for older events where transfers are permitted. These actions do not apply to guided free tickets.

## Verification record · 2026-12-29

| Local check | Result |
| --- | --- |
| Build, type checking, package and browser asset checks | Passed |
| Default suite | 220 passed, including 24 privacy and packaging tests |
| Disposable PostgreSQL 17 | 66 selected integration tests passed with a second database driver |
| Playwright | 24 passed with retries disabled, including the end-to-end free event rehearsal and two venue clock tests |
| Linux containers | Web proxy, unseeded storage and PostgreSQL and Redis outage recovery passed |

The browser rehearsal used Chromium with a 1366 × 900 desktop and 390 × 844 mobile viewport. GitHub Actions run 52 passed all 25 steps on the P0.3 branch. See the [paid pilot](PAID_PILOT.md) for separate checkout requirements. Independent inboxes, public HTTPS, physical scanner hardware, disconnected lanes and a first-time human operator require separate evidence. All versions before 1.0 are beta.
