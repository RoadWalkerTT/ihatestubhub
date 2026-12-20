# Product roadmap

Organizer self-service awaits live email and equipment checks. The v0.8 preview supports independently managed companies and delegated roles. The first platform administration tools are available for local testing. Milestones describe the intended order. They have no committed delivery dates.

## Available in v0.6.0

- **Company website** — Configure one branded deployment with [public site settings](docs/CUSTOMIZATION.md) or [embed event listings and ticket buttons](docs/EMBEDDING.md) in an existing website.
- **At the door** — [Scan a FairPass](docs/VENUE_SCANNING.md) by camera, enter a gate ID, record a signed check-in and reconcile offline scans. A company must currently arrange staff provisioning and sign-in. Disconnected gates cannot share duplicate checks in real time.
- **Hosting** — [Google Cloud, AWS and Azure templates](docs/MULTICLOUD.md) have local mock-plan and container coverage. Live cloud verification remains open.

See the [changelog](CHANGELOG.md) for earlier releases, including ticket policy, lotteries, exchange, global payment adapters and the mobile web wallet.

## v0.7.0 · Organizer self-service · In development

[Organizer studio guide](docs/ORGANIZER.md) · [Gate operations](docs/VENUE_SCANNING.md)

### Implemented and checked locally

- [x] Visual editor with desktop and mobile preview, import and export, presets, logo and banner uploads, section order, navigation, footer and region settings.
- [x] Private drafts, review, organizer-only publishing, stale-edit protection and one-step rollback.
- [x] First-event setup with one ticket tier. Work email sign-in with a configurable code delivery relay. Invitation links are shared manually.
- [x] Event and gate assignments, invitation acceptance, revocation, a dedicated staff scanner and checks for online and offline submissions.
- [x] Queue counts per device and assignment, conflict review and audit records. Acknowledging a rejection never issues an admission.
- [x] Regression tests for publication, role boundaries, duplicate entry, staff onboarding and offline reconciliation. Local cloud plans support optional private sign-in settings.
- [x] Organizer and staff workspaces in English, Traditional Chinese, French, German and Japanese. Browser tests cover sign-in, publishing, rollback, invitation acceptance, gate entry and revocation in each language.
- [x] Local recovery drill with a simulated hour offline, a lost sync reply and a Chromium restart. One confirmed admission survives the retry. Other devices and independent scans still require duplicate review.
- [x] [Scanner test](docs/VENUE_SCANNING.md#check-the-scanner-before-a-shift) for organizers and staff with a downloadable practice QR. Browser coverage includes camera decoding, keyboard input, mismatches and camera shutdown.
- [x] Two offline browser profiles submitted the same ticket concurrently after reconnecting. One admission and one supervisor-reviewed duplicate were recorded.
- [x] [Local HTTPS sign-in check](docs/ORGANIZER.md#verify-email-sign-in) for administrators, all four delegated roles and gate staff using a simulated mail relay. CI runs it after building.

### Remaining before a public v0.7 release

- [ ] Verify delivery and failure handling with the operator's actual email service and HTTPS origin.
- [ ] Pilot cameras and keyboard-style QR readers on physical devices. Test low light, permission changes, expiring codes and multiple lanes.
- [ ] Run the [venue outage drill](docs/VENUE_SCANNING.md#rehearse-recovery-before-opening) on each supported device and network. Have the shift supervisor compare every queue with attendance before closeout. Live report counts can be stale during outages.

## v0.8.0 · Multiple companies on one installation · In development

[Architecture, local demo and migration guide](docs/COMPANIES.md)

- [x] Route an exact hostname to a dedicated API, database and provider configuration. Reject unregistered hosts and mismatched database IDs.
- [x] Isolate site defaults, private drafts, published media, session cookies, event catalogs, wallets, gate reports, offline verification data and audit records. Scope Redis locks and rate limits by company.
- [x] Exercise two sites concurrently in one browser, including same-slug events, different currencies, independent publication, rollback and sign-out.
- [x] Add [company roles](docs/ORGANIZER.md#delegate-company-access) for designers, event managers, gate supervisors and finance staff. Record access changes, invalidate earlier sessions and codes, and test conflicting edits.
- [x] Add [operator commands](docs/COMPANIES.md#manage-company-domains) for registration, DNS ownership checks, TLS certificate validation, scoped API readiness, suspension and verified reactivation. Rehearse locally with simulated DNS and temporary certificates.
- [x] [Provision isolated company stacks](docs/COMPANY_OPERATIONS.md) on one Docker host. Test certificate issuance hooks, automatic renewal checks and local HTTPS rotation.
- [x] Rehearse backup, restore and rollback for one company while a second company stays online. Exclude sessions and sign-in codes and verify the restored order and gate entry.
- [ ] Test isolation of exported reports and offboarding of offline devices.
- [ ] Automate cloud provisioning and registry distribution across web replicas. Verify DNS and certificate renewal on an authorized live domain.
- [ ] Verify independent live payment accounts, refunds and email delivery. Rehearse recovery after loss of an entire host.

## v0.9.0 · Themes and integrations

Version the theme and extension interfaces. Add reusable themes, payment adapters, WordPress and Shopify integration examples and documented connections to other ticket issuers. Test upgrades against older themes and widgets.

## v1.0.0 · Production readiness

Validate production staff and customer sign-in, payment and refund flows, webhook recovery, DNS and HTTPS. Run authorized live smoke tests on all three clouds, security review, peak-sale and gate load tests, backup restoration and disaster recovery exercises. Publish measured results and operator runbooks before claiming production readiness.

## v1.1.0 and beyond

Explore native mobile wallets, hardware-backed credentials, Apple Wallet and Google Wallet NFC entry, dedicated reader integrations and Kubernetes deployment with Helm. QR scanning remains the baseline for ordinary phones.
