# Product roadmap

The first goal is one small team running a free event on its own installation. All versions before 1.0 are beta. A local check validates only the current implementation. Public pilots, external provider checks and physical trials need fresh evidence before release.

## Available in v0.6.0

- **Company website** — Configure one branded deployment with [public site settings](docs/CUSTOMIZATION.md) or [embed event listings and ticket buttons](docs/EMBEDDING.md) in an existing website.
- **At the door** — [Scan a FairPass](docs/VENUE_SCANNING.md) by camera, enter a gate ID, record a signed check-in and reconcile offline scans. A company must currently arrange staff provisioning and sign-in. Disconnected gates cannot share duplicate checks in real time.
- **Hosting** — [Google Cloud, AWS and Azure templates](docs/MULTICLOUD.md) have local mock-plan and container coverage. Live cloud verification remains open.

See the [changelog](CHANGELOG.md) for earlier releases, including ticket policy, lotteries, exchange, global payment adapters and the mobile web wallet.

## v0.7 beta · Rebuild order

1. **P0.1 · Payment, issuance and account safety — local and GitHub CI checks passed.** [Safety notes](docs/PAYMENT_SAFETY.md) cover payment evidence, once-only issuance and transfers, settlement recovery, sign-out and stale requests. GitHub Actions run 50 passed both jobs on the P0.1 branch. Live charging stays closed.
2. **P0.2 · Sign-in and staff access — local and GitHub CI checks passed.** GitHub Actions run 51 passed both jobs and all 25 steps on the P0.2 branch. The [operator guide](docs/STAFF_ACCESS.md) covers first organizer setup, one-use email codes and invitations by event and gate. The automated inbox is private and simulated. Verify delivery, missed codes and revocation with independent real inboxes before a public pilot.
3. **P0.3 · One free event — local and GitHub CI checks passed.** GitHub Actions run 52 passed both jobs and all 25 steps on the P0.3 branch. [Run a free event](docs/FREE_EVENTS.md). An organizer can save a private draft, publish, assign staff and draw a lottery. Fans can claim a direct ticket or collect a win. The wallet issues a rotating QR and the gate records one signed admission per ticket. Tests cover venue time and daylight saving changes, cutoff enforcement, duplicate requests, account erasure, simultaneous admissions and transfer recovery on eligible older events. Repeat with real inboxes and physical scanners.
4. **P0.4 · [Paid pilot](docs/PAID_PILOT.md) — A–E implemented locally.** Keep live payment collection disabled. The next gates are branch CI and P0.4-F in a dedicated Stripe sandbox. See the acceptance criteria below.
5. **P0.5 · Venue rehearsal.** Add device enrollment and retirement to the existing operator, event, gate and assignment checks. Verify credential refresh, camera permission recovery, disconnected duplicate scans, supervisor review and scanner retirement. Repeat on physical phones before any venue claim.
6. **Self-hosting and usability.** Rehearse fresh installation, diagnostics, independent restore and operator handoff. Time first-time organizers publishing in 15 minutes and fans buying in 3 minutes. Record human trials separately from automation. Verify sustained API p95 below 500 ms for registration and checkout under documented load.

### Paid pilot checkpoints

| Phase | What to verify | Evidence |
| --- | --- | --- |
| A · Inventory | Hold the last place once. A cancellation or confirmed unpaid expiry releases a direct hold. A winner keeps the original allocation. | Local database tests |
| B · Checkout | Publish a priced draft, open hosted test checkout and issue one ticket only after verifying the exact payment. | Simulated SDK and browser |
| C · Recovery | Restore after a lost response or restart, replay a signed event and flag late money without issuing a second ticket. | Local database and signed fixture tests |
| D · Refunds and disputes | Freeze the pass, verify a full refund or dispute closure and reject stale credentials. | Simulated provider, gate and webhook tests |
| E · Reconciliation | Filter by reference, event or status, check per-currency totals and retry a status read as organizer. | Local Chromium rehearsal |
| F · External verification | Run a new direct purchase and lottery win with independent inboxes, public HTTPS, Stripe-hosted test payments and a registered endpoint. Rehearse replay, restart, cancellation, refund and dispute closure, reconcile and remove temporary resources. | Pending explicit sandbox setup |

Before F, run privacy and artifact checks, push the reviewed P0.4 branch and verify its exact GitHub Actions run. Keep physical scanner testing under P0.5. No historical sandbox result establishes readiness for this rebuild.

### Before opening a free pilot

- Review the publication scope and retain the existing checks for historical references, caches and prior artifacts. Keep formal releases on hold where verification is outstanding.
- Use an authorized private installation with a public HTTPS origin and separate organizer, fan and operator mailboxes. Record delivery and sign-out without retaining inboxes, QR data or credentials.
- Repeat both admission paths with physical phones and verify denial on a second scan. Complete the offline and conflict drills under P0.5 before relying on disconnected lanes.

### Website editor and venue staff onboarding

**Editor milestone** — An organizer can import a valid `site.local.json`, change the logo, colors and homepage text, preview desktop and mobile layouts and export a file that passes `npm run site:check`. Existing configurations should round-trip without losing other settings.

- Add theme presets, image uploads for logos and banners, drag-to-reorder homepage sections, navigation and footer editing.
- Save drafts privately, review changes, publish a validated version and roll back to the last working site. Restrict publishing to authorized organizers.
- Verify delivery and invitations with separate staff inboxes on a private installation. Rehearse role changes with a dedicated scanner view and confirm an operator cannot see another gate’s records.
- Pilot real phones and keyboard-style QR readers. Test camera permissions, low light, expiring codes, multiple lanes, network loss, restart and reconnect. Add a supervisor view to resolve offline conflicts and count outstanding devices.

**Release checks** — A nontechnical organizer can preview, publish and undo a site change. An invited staff member can scan only the assigned event, a revoked account loses online access, concurrent online submissions issue one receipt and an outage drill accounts for every queued scan.

## v0.8.0 · Multiple companies on one installation

Isolate each company's events, staff, tickets, media, payments and audit records. Add team roles, custom domain routing and platform administration. Verify that one company's users cannot read or modify another company's data, including offline bundles and exported reports.

## v0.9.0 · Themes and integrations

Version the theme and extension interfaces. Add reusable themes, payment adapters, WordPress and Shopify integration examples and documented connections to other ticket issuers. Document compatibility for themes and widgets. Start release-to-release upgrade rehearsals after 1.0.

## v1.0.0 · Production readiness

Validate production staff and customer sign-in, payment and refund flows, webhook recovery, DNS and HTTPS. Run authorized live smoke tests on all three clouds, security review, peak-sale and gate load tests, backup restoration and disaster recovery exercises. Publish measured results and operator runbooks before claiming production readiness.

## v1.1.0 and beyond

Explore native mobile wallets, hardware-backed credentials, Apple Wallet and Google Wallet NFC entry, dedicated reader integrations and Kubernetes deployment with Helm. QR scanning remains the baseline for ordinary phones.
