# Product roadmap

Our goal is to let a small team run its own ticketing site. Keep the Apache-2.0 self-hosted edition independent of the hosted service, including sign-in, ticket issuance, scanning, branding and data export. Offer managed hosting for teams that prefer to delegate operations. Both editions use the same ticketing code.

## Beta delivery plan

**[v0.7.0 Beta](docs/releases/v0.7.0.md) is the latest source tag.** Keep this tag unchanged. Public rollout and live sales are on hold. Use isolated installations with synthetic data for rehearsals. A checked box records only the environment and scenario named in that item.

[Automated Beta verification](docs/BETA_VERIFICATION.md) covers the work that can run without a participant, real provider account or live infrastructure. The [operator runbook](docs/OPERATIONS.md) lists the evidence needed to open, pause and recover each service. Versions v0.8 and v0.9 remain untagged.

### v0.7.1 maintenance order

Keep **v0.8 development paused** through maintenance and the final privacy review. The letters below identify steps in one Beta maintenance release.

| Order | Scope | Acceptance |
| --- | --- | --- |
| A · Passed locally | [Account privacy and data access](docs/IDENTITY.md#ticket-data-and-account-erasure) | [Local checks](docs/plans/BETA.md#v071-account-privacy-checks) covered private API and proxy access by role, wallet ownership, erasure, outstanding invitations and reuse of an email address. |
| B · Passed locally | Ticket transfers and admission | [Local checks](docs/plans/BETA.md#v071-ticket-transfer-checks) covered deadlines, restart recovery, one-time admission and competing transfers, listings and withdrawals. PostgreSQL passed 45 trials on independent connections. |
| C · Passed locally | Event and venue behavior | [Local checks](docs/plans/BETA.md#v071-event-and-venue-checks) covered sales and resale deadlines, venue time changes, shared scanner queues, keyboard navigation and accessible names. Screen reader and physical scanner checks remain open. |
| D · Passed locally | Payment recovery | [Local checks](docs/plans/BETA.md#v071-payment-recovery-checks) passed with default time limits, including 410 workspace and 92 Chromium tests. Two PostgreSQL workers recovered one sale with one seller refund. [Reconcile unverified holds](docs/DEPLOYMENT.md#recover-an-interrupted-payment) before releasing seats. |
| E · Next | Deployment and release checks | Verify readiness failures, independent backup restoration and CI against the exact revision to be released. |
| RC | Candidate verification | Repeat full regression, privacy and artifact checks. Verify remote history and outstanding external cleanup separately before publication. |
| Beta | People and venue | Run [first-time user trials](docs/plans/BETA.md#first-time-users) and [deployment and venue checks](#remaining-before-a-public-v07-release). Enable paid sales only after the intended installation passes its payment checks. |

### Previous milestones and rehearsals

1. [P2.4 · Fan experience](#p24-fan-experience). Local implementation and [scripted rehearsal](docs/FAN_TRIAL.md) complete. First-time fan and deployment trials remain open.
2. [v0.8 · Company isolation](#company-isolation-checks). Two-company downloads, scanner retirement and simulated providers passed locally. Independent provider sandboxes and inboxes remain open.
3. [P5.2 · Load testing](docs/LOAD_TESTING.md#local-measurements). All six optimized local runs passed reconciliation and kept every successful API operation below 500 ms at p95. The [sustained local workload](docs/LOAD_TESTING.md#sustained-measurements) also met the target after changes to registration, purchase, gate and routing code. Repeat on representative hardware.
4. [P5.3 · Disaster recovery](docs/DISASTER_RECOVERY.md#local-results). Local recovery and missing-write detection passed. Repeat on independent hardware with off-host backups and physical scanners.
5. [P5.4 · Multi-host provisioning](docs/CLOUD_PROVISIONING.md#local-results). Three generated mock plans and repeated local deployment passed. Each provider still needs an authorized live trial.
6. [P1 · Paid self-hosting](docs/PAID_SELF_HOSTING.md#local-results). Local installation, simulated ticket sales, refund and admission passed. The free site remained available through the pilot restart.
7. [P0.4 · External services](docs/PAID_SELF_HOSTING.md#external-provider-results). Customer email, CLI-forwarded Stripe events, reservation expiry, paid Auto-Buy recovery and seller refund passed with a local API.
8. [P0.4 · Public HTTPS trial](docs/PAID_SELF_HOSTING.md#public-trial-results). Hosted Checkout, registered Stripe webhook, payment recovery, provider redelivery and dispute freezing passed through a temporary public tunnel.
9. [P0.4 · Cloud purchase](docs/PAID_SELF_HOSTING.md#cloud-purchase-results). A fan signed in by real email and bought a ticket on the Hong Kong pilot. The wallet showed the original ticket with a visible QR after an application restart and signed Stripe redelivery.
10. [v0.9 · Themes and integrations](#v090--themes-and-integrations-p2-and-later). Studio import, embedded storefronts, payment contracts and a simulated issuer lifecycle passed locally. The [verification record](docs/BETA_VERIFICATION.md) also covers paid migration, scheduled billing and cost analysis.
11. [P0.4 and v0.7 · Resend staging](docs/PAID_SELF_HOSTING.md#resend-and-stripe-staging-rehearsal). Seven roles signed in through one real mailbox. The Hong Kong pilot verified Stripe Checkout, redelivery, payment recovery, a seller refund and a disputed exchange.
12. [P0.5 and v0.7 · One physical phone](docs/VENUE_SCANNING.md#rehearsal-record). A phone using public HTTPS admitted three synthetic tickets, rejected online and offline repeats, synchronized a single queued scan and retired all three assignments.
13. [P0.4 and P0.5 · Paid purchase and phone admission](docs/PAID_SELF_HOSTING.md#paid-purchase-and-phone-admission). The temporary Hong Kong deployment reconciled two Stripe sandbox purchases, two wallet tickets and two signed admissions after restart and redelivery. One phone rejected a repeat scan of each ticket.
14. [v0.7 · Two physical phones](docs/VENUE_SCANNING.md#two-phone-field-result). Two disconnected phones each queued the same synthetic ticket. Reconnection produced one signed admission and one duplicate. A supervisor confirmed the rejection and both scanners retired with empty queues.
15. [v0.7 · Six real staff inboxes](docs/DEPLOYMENT.md#staff-inbox-staging-result). Six authorized inboxes received one sign-in code each through Resend. All six roles passed access checks, rejected code reuse and signed out. The gate staff member accepted the invitation.
16. [v0.7 · Physical camera and rotating QR](docs/VENUE_SCANNING.md#camera-field-result). One phone recovered from a permission denial and scanned a renewed QR under dimmed lighting. The expired code produced no admission. The renewed code produced one signed admission.
17. [v0.7 · Missing online confirmation](docs/VENUE_SCANNING.md#when-an-online-confirmation-is-missing). An assigned phone can check the admission record without resubmitting the scan. A ticket with an unresolved online attempt stays blocked for offline entry on that scanner.

Plan the following trials as people, devices and services become available. Follow the maintenance order above before opening a public site.

| Workstream | What to do next | What it establishes |
| --- | --- | --- |
| Public v0.7 Beta | [Verify the intended email service and rehearse entry at a venue](#remaining-before-a-public-v07-release). | Staff can sign in, scan and reconcile an outage on the actual equipment. |
| Small teams | Arrange [first-time installation and publishing trials](docs/plans/BETA.md#first-time-users) for P1.4 and P2.3. Schedule the [P2.4 fan trial](docs/plans/BETA.md#first-purchase-trial) once the payment pilot is ready. | Measure installation assistance, time to publish and time to buy separately. All three human results are pending. |
| Paid ticket sales | Use the [P1 self-hosted payment pilot](docs/PAID_SELF_HOSTING.md). Finish [P0.4 customer, Stripe and recovery checks](#p0-launch-checks), then P0.5 on the intended deployment. | One single-ticket payment produces one ticket and one admission, even after retries. |
| Optional hosting | Schedule P3.5 field migration and P4.4 invoice delivery separately. | Operators have evidence for the hosting features they enable. Free self-hosting stays independent. |

The [Beta execution plan](docs/plans/BETA.md) lists the test environments, dependencies and evidence to collect. The checklists below track completion.

## Release policy

All versions before v1.0.0 are **Beta**. During Beta, verify fresh installations, sign-in, restart, backup and restore. Neither Beta releases nor v1.0.0 require an upgrade from an earlier version. Use v1.0.0 as the baseline for [subsequent releases](#after-v100).

## Small-team priorities

| Priority | Outcome | Acceptance criteria |
| --- | --- | --- |
| **P0 · In progress** | Trustworthy sign-in and checkout | A customer can sign in without demo access. Only confirmed payments produce paid orders and usable tickets. Repeated callbacks cannot duplicate issuance. |
| **P1 · In progress** | Guided self-hosting | A small team can install on its own server, configure email and payments, check readiness and restore a backup without a hosted account. |
| **P2 · In progress** | Organizer onboarding and fan experience | Test two first-time tasks. An organizer publishes in under 15 minutes with a prepared payment account. A fan completes a direct purchase within 3 minutes. |
| **P3 · In progress** | Optional managed hosting | Add hosted onboarding, organization management and tested migration in both directions. Measure per-company costs before pooling resources. Keep isolated storage available. |
| **P4 · In progress** | Subscriptions and platform administration | Separate hosting invoices and usage limits from organizer ticket revenue. A past-due subscription must preserve existing tickets, gate entry, synchronization, payment callbacks and data export. Reserve emergency suspension for explicit operator action. |
| **P5 · In progress** | Scaling and cloud operations | Automate company provisioning and registry distribution across web replicas. Repeat the local load checks on deployment hardware, rehearse disaster recovery on an independent host and verify the three cloud targets before managed rollout. |

### P0 launch checks

The checks below distinguish local simulations, the [ticket sales pilot](docs/DEPLOYMENT.md#customer-sign-in-and-primary-checkout) and the intended installation. P1.4 organizer mail and P4.6 hosting subscriptions use separate accounts and flows.

- [x] Complete customer email enrollment, sign-in, sign-out and session recovery without an on-screen code. Require explicit organizer opt-in for email-only entry and preserve stricter event presets.
- [x] For primary lottery wins, send buyers to Stripe Checkout and verify the provider session and payment before issuing tickets. Reuse open attempts and issue once across concurrent returns and webhooks.
- [x] Exercise failed, incomplete, duplicate and delayed payments, mismatched amounts, wrong owners, independent companies and invalid callbacks. Block simulated charges on private production sites.
- [x] Add [Stripe resale and Auto-Buy](docs/DEPLOYMENT.md#stripe-exchange-and-refund-recovery) with a one-seat limit, explicit price consent, cancellation before matching and provider-confirmed release of expired reservations.
- [x] Save seller refund obligations with ticket reissue. Reconcile pending refunds by provider ID, recover a lost response through a signed event and flag uncertain results for review. Test concurrent callbacks, delayed charges, failed refunds and duplicate disputes.
- [x] Add [company payment activity](docs/ORGANIZER.md#review-payment-activity) for administrators and read-only finance staff. Audit rechecks of unresolved payments, failed issuance and refunds. Recover from simulated outages and a PostgreSQL-backed process restart without a second charge.
- [x] Run the [local payment recovery tests](docs/DEPLOYMENT.md#payment-recovery-tests) for cancelled checkouts, Auto-Buy, delayed refunds, disputes and repeated or out-of-order Stripe webhooks. Verify recovery after a process restart.
- [x] Run the Stripe adapter with simulated HTTP responses and exercise the HTTPS mail relay through failure and recovery. Add [separate opt-in Stripe and inbox checks](docs/DEPLOYMENT.md#provider-sandbox-checks).
- [x] Exercise all three stored verification levels for lottery and waitlist access. Recheck eligibility for winning claims, transfers, Auto-Buy retries and paid ticket issuance. Recover paid orders after verification is restored.
- [x] **P0.3** · Add [pluggable identity verification](docs/IDENTITY.md) with optional SMS and government ID relays. Exercise provider callbacks, expiry, revocation, duplicate identities and account erasure locally. Keep email-only onboarding available.
- [x] **P0.4 · Local rehearsal** · Add [offline launch checks and an opt-in pilot](docs/DEPLOYMENT.md#provider-sandbox-checks). Test signed expiry, refund and dispute callbacks, wrong payment modes, duplicate deliveries and company isolation with simulated providers.
- [x] **P0.4 · Customer inbox** · [A real customer email](docs/PAID_SELF_HOSTING.md#external-provider-results) completed fan sign-in over loopback HTTPS. The secure session, verification level, replay rejection and logout passed on the second delivery attempt.
- [x] **P0.4 · Ticket payment sandbox** · The ticketing API verified [CLI-forwarded Stripe expiry, refund and dispute events](docs/DEPLOYMENT.md#forward-stripe-sandbox-events-locally) in a dedicated sandbox.
- [x] **P0.4 · Sandbox order recovery** · [Recover a missed expiry and a confirmed Auto-Buy payment](docs/PAID_SELF_HOSTING.md#external-provider-results) after reopening storage. Signed replays left one replacement ticket and one seller refund.
- [x] **P0.4 · Public HTTPS trial** · [Complete hosted Checkout and verify the registered sandbox endpoint](docs/PAID_SELF_HOSTING.md#public-trial-results). After interrupted delivery and restart, organizer recovery and Stripe redelivery left one direct order and ticket. A disputed exchange froze seller settlement and blocked repeated release attempts.
- [x] **P0.4 · Cloud purchase** · A [temporary Hong Kong deployment](docs/PAID_SELF_HOSTING.md#cloud-purchase-results) used the production website and API with PostgreSQL and Redis. One real inbox verification and one sandbox Checkout produced one paid order and one active ticket. The wallet and QR returned after restart and redelivery. Logout revoked access.
- [x] **P0.4 · Transactional email staging** · The [Resend pilot](docs/PAID_SELF_HOSTING.md#resend-and-stripe-staging-rehearsal) used a verified sending subdomain and the VM's own HTTPS proxy. Stripe redelivery left one fan ticket. Separate PostgreSQL exchange tests verified payment recovery, seller refund and dispute freezing.
- [ ] **P0.4 · Intended deployment** · Repeat [customer email](docs/DEPLOYMENT.md#test-inbox-and-customer-identity), hosted payment and [registered endpoint checks](docs/DEPLOYMENT.md#stripe-test-account) on the intended HTTPS installation with PostgreSQL, Redis and its own proxy. Trace a fan's full purchase and [verify recovery and holds](docs/DEPLOYMENT.md#payment-recovery-tests) there.
- [x] **P0.5 · Local regression** · [Rehearse direct and lottery purchases through admission](docs/DEPLOYMENT.md#purchase-through-admission) over loopback HTTPS. An interrupted checkout resumes once. Repeated callbacks and returns produce one paid order and one ticket. The staff scanner decodes the wallet QR, rejects the wrong gate and duplicate scan, and records one signed admission.
- [x] **P0.5 · Guided scanner rehearsal** · Add a [one-phone exercise](docs/VENUE_SCANNING.md#rehearse-with-one-phone) with a private ticket display, single-use pairing and simulated purchases. The loopback browser test verifies three distinct signed admissions, one rejected repeat, one offline sync and three task retirements.
- [x] **P0.5 · Physical phone rehearsal** · [One phone over public HTTPS](docs/VENUE_SCANNING.md#rehearsal-record) completed the guided exercise with simulated purchases. Three orders reconciled to three tickets, admissions and signed receipts with no remaining queue or conflicts.
- [x] **P0.4 and P0.5 · Paid staging rehearsal** · [Direct and lottery purchases](docs/PAID_SELF_HOSTING.md#paid-purchase-and-phone-admission) used real email, registered Stripe sandbox callbacks and an online phone scanner on one temporary site. Both sales survived restart and event redelivery. Each produced one ticket and one signed admission.
- [ ] **P0.5 · Deployment rehearsal** · Follow the [purchase through admission checklist](docs/DEPLOYMENT.md#purchase-through-admission) on the intended HTTPS site with a test account and physical scanner. Confirm one paid order, one ticket and one admission. Repeat for direct sales. Complete the [launch checklist](docs/DEPLOYMENT.md#production-go-live-checklist) before accepting live orders.

#### Checks for optional providers

- [ ] **P0.3 · Identity provider** · [Verify approval, failure and revocation](docs/IDENTITY.md#test-before-enabling-a-restricted-event) for each required SMS or government ID service before a restricted event.
- [ ] **Adyen** · Verify customer authorization, settlement, refunds and recovery before enabling sales.
- [ ] **TapPay** · Verify customer authorization, settlement, refunds and recovery before enabling sales.

### P1 · Guided self-hosting

The [single-team installer](docs/SELF_HOSTING.md) defaults to free events. The [guided paid pilot](docs/PAID_SELF_HOSTING.md) uses separate storage and Stripe test credentials. External P0 checks and a separate sales deployment are required before live payments.

- [x] **P1.1** · Guide a first-time operator from a private installation to organizer sign-in. Rehearse setup, code delivery, login, restart and logout with disposable Docker services and a local HTTPS relay. Keep credentials outside the checkout.
- [x] **P1.2** · Show [local readiness results, fixes and retry commands](docs/SELF_HOSTING.md#read-the-readiness-report). Rehearse outdated API settings and recovery from a stopped service. Identify optional payment and identity services in [offline provider checks](docs/DEPLOYMENT.md#provider-sandbox-checks).
- [x] **P1.3 · Local rehearsal** · [Back up, restore and upgrade a copy](docs/SELF_HOSTING.md#back-up-and-rehearse-a-restore). Verify that published settings, issued tickets and signed admissions survive. Exercise failed activation and rollback with the previous images.
- [x] **P1.4 · Clean installation rehearsal** · The [isolated local trial](docs/FRESH_INSTALL.md#local-results) installed a committed source archive with an empty npm cache and new Docker storage. HTTPS, organizer code sign-in, free event publication, restart and backup restoration passed. A second run upgraded from an earlier installer commit and rolled back.
- [x] **P1.4 · Independent VM installation** · A [fresh Hong Kong VM](docs/FRESH_INSTALL.md#hong-kong-vm-results) installed the published commit with no cached images. Private HTTPS, test mail, free event publication, restart and backup restoration passed in 313 seconds. A second run verified a cross-commit upgrade and rollback in 455 seconds.
- [x] **P1.4 · Public verification tools** · Add [public DNS and certificate checks](docs/SELF_HOSTING.md#public-operator-check) with a fresh organizer login. Test private address rejection, local certificate rejection and cancellation.
- [x] **P1.4 · Assisted public rehearsal** · Verify [public HTTPS and SMTP delivery](docs/FRESH_INSTALL.md#public-https-and-email-rehearsal) on a temporary subdomain. Check routing from the Hong Kong host and a separate machine. Automate login using an isolated mailbox, publish a free event, sign out, restart and restore a backup.
- [x] **P1.4 · Assisted mobile sign-in** · A participant [received a real email and signed in over mobile data](docs/FRESH_INSTALL.md#assisted-mobile-sign-in). The server verified public HTTPS, a fresh organizer code and an active session. Public readiness passed again after restart.
- [x] **P1.4 · Restricted checkout permissions** · [Start the non-root API after a private archive extraction](docs/FRESH_INSTALL.md#run-locally). Recheck HTTPS login, publication, restart and restore. Report missing database schema separately from lost connectivity.
- [ ] **P1.4 · First-time operator verification** · Have a new operator [install on a separate machine](docs/FRESH_INSTALL.md#try-a-separate-host), configure mail and run `npm run setup -- verify-public`. In the same trial, publish a free event, check it after restart from a second network and rehearse backup restoration. [Record time, assistance and blockers](docs/FRESH_INSTALL.md#record-the-operator-result).
- [x] **P1 · Paid self-hosting, local rehearsal** · [Configure an isolated ticket pilot](docs/PAID_SELF_HOSTING.md) without a hosting account. Check both sites, test-mode readiness, private sign-in, signed callback replay, pilot restart and simulated purchase through admission. Follow the [external checks](docs/PAID_SELF_HOSTING.md#external-checks-still-required) before enabling sales.

### P2 · Website templates, organizer onboarding and fan experience

- [x] **P2.1** · Offer three [editable website templates](docs/CUSTOMIZATION.md#visual-editor) with local artwork and starter text in five languages. Preview changes, undo, save a shared private draft and confirm publication.
- [x] **P2.2 · Local rehearsal** · [Guide an administrator](docs/ORGANIZER.md#publish-your-first-free-event) through publishing a free event and inviting staff to its gate. Test resuming after a reload, mobile layouts and role restrictions.
- [x] **P2.3 · Local rehearsal** · [Measure sign-in through the first publicly visible event](docs/ORGANIZER_TRIAL.md) on desktop and phone layouts. Check the published template, free event, gate invitation and 15-minute boundary with simulated providers.
- [x] **P2.3 · First-event guide** · Show the next editor action, suggest an editable event address, flag hidden listings and offer a live-site link before staff invitations. [Scripted trials](docs/ORGANIZER_TRIAL.md#scripted-results) check the public site name and event in a separate signed-out browser on desktop and mobile layouts.
- [x] **P2.3 · Participant trial preparation** · [Ten automated checks passed](docs/ORGANIZER_TRIAL.md#scripted-results). The local brief, inbox and studio support English and Traditional Chinese. Verify the first event even when the website is published later. Record help with publication separately from gate invitations. No first-time participant results yet.
- [ ] **P2.3 · First-time organizers** · Run [the local participant trial](docs/ORGANIZER_TRIAL.md#run-one-local-participant-trial) with new participants. Report independent and assisted outcomes, incomplete attempts and gate invitations.
- [ ] **P2.3 · Pilot timing** · After P0.4, repeat with first-time organizers on an [isolated deployment with a prepared payment account and working inbox](docs/ORGANIZER_TRIAL.md#verify-the-deployment-target). Measure from the sign-in form to the correct event visible on a signed-out homepage. The target is strictly under 15 minutes.

#### P2.4 Fan experience

The Beta supports [lottery and direct sales](docs/ORGANIZER.md#choose-how-to-sell-tickets), resale waitlists and the mobile wallet. The [local regression suite](docs/plans/BETA.md#fan-purchase-flow) uses simulated email and payments. Real customer and admission checks remain under P0.4 and P0.5.

- [x] **P2.4.1 · Mobile sign-in** · Preserve the event, ticket tier and quantity through sign-in. Recheck price, eligibility and availability before confirmation.
- [x] **P2.4.2 · Event details** · Give each event a shareable page with venue, local start time, pricing, availability, entry rules and the correct purchase or registration action.
- [x] **P2.4.3 · Direct sales** · Let organizers opt into first-come, first-served sales per event. Keep the lottery as the default. Enforce purchase limits and prevent overselling when holds expire or buyers retry.
- [x] **P2.4.4 · Payment and tickets** · Show how to recover a cancelled, failed or pending payment. After confirmed payment, link to the issued ticket and explain when its QR code becomes available.
- [x] **P2.4.5 · React components** · Package [reusable listings, event details and ticket selection](packages/react/README.md) for team websites. Hand off sign-in and payment to the ticketing site.
- [x] **P2.4.6 · Local rehearsal** · [13 automated checks passed](docs/FAN_TRIAL.md#scripted-evidence). English and Traditional Chinese purchases on phone and desktop layouts retained their language across checkout. The timer requires a paid order and a matching ticket in view. Wrong quantities, wrong stands, unfinished purchases and tickets below the fold cannot pass.
- [x] **P2.4.6 · Participant trial preparation** · Provide a bilingual task, simulated inbox and checkout. Preserve the timer across retries and distinguish missing feedback from unassisted completion. No first-time fans have been timed.
- [ ] **P2.4.6 · First-time fans** · [Run local participant trials](docs/FAN_TRIAL.md#run-one-local-participant-trial) with a fresh profile per fan. Report how many first attempts reached the correct wallet ticket within 180 seconds, including all incomplete and incorrect attempts in the denominator.
- [ ] **P2.4.6 · Pilot timing** · [Time new participants](docs/plans/BETA.md#first-purchase-trial) on the P0.4 pilot with a real inbox and sandbox payment. Report those outcomes separately from local trials.

### P3 · Optional managed hosting

- [x] **P3.1 · Operator-assisted onboarding** · [Start a shared website and onboard a team](docs/MANAGED_HOSTING.md#bring-a-team-online) with isolated services, private mail settings and a pending domain. Exercise organizer sign-in through the web proxy after simulated DNS and TLS verification.
- [x] **P3.2 · Organization management** · Check the route, private API, organizer, published site, events and gate assignments. [Sample each stack](docs/MANAGED_HOSTING.md#estimate-isolated-hosting-costs) and estimate monthly cost using operator-supplied rates.
- [x] **P3.3 · Same-host rehearsal** · [Stage free-event sites in both directions](docs/MANAGED_HOSTING.md#move-a-free-event-site) while retaining the original databases. Check branding, tickets, signed admissions, gate assignments and fresh sign-in.
- [x] **P3.4 · Separate-server workflow** · [Rehearse encrypted migration and verified rollback](docs/MIGRATION.md) between isolated local installations. [Retire offline scanners](docs/VENUE_SCANNING.md#retire-scanners-before-moving-servers) and block transfer while reported devices or accepted assignments remain open.
- [x] **P3.5 · Local preparation** · Time a clean rollback separately from fault tests. Check private activation, old session rejection, ticket and signed admission preservation, fresh sign-in and scanner access after a reverse move.
- [ ] **P3.5 · Field verification** · Run the [timed two-server trial](docs/FIELD_REHEARSAL.md) with independent machines, verified transport, HTTPS routing and two physical scanners. Confirm one admission per ticket and record the interruption and rollback durations before moving a live team.
- [x] **Paid migration · Offline check** · [Exercise encrypted transfer, recovery and reverse transfer](docs/PAID_MIGRATION.md) with pending orders, a held refund and simulated callbacks. Reject account mismatches and stale rollback.
- [ ] **Paid migration** · Before supporting provider-bound moves, prove that callbacks, unsettled transactions and account ownership reconcile after transfer and rollback. Current migration supports free-event sites only.
- [x] **Hosting costs · Local analysis** · [Collect resource samples and compare costs](docs/MANAGED_HOSTING.md#compare-measured-and-actual-costs) with a synthetic bill, including missing data.
- [ ] **Hosting costs** · Compare P5.2 sales and scanning measurements against [actual hosting and support costs](docs/MANAGED_HOSTING.md#estimate-isolated-hosting-costs) before deciding whether to pool resources. Keep the isolated option.

### P4 · Subscriptions and platform administration

Manual billing is the default. [Automatic collection](docs/HOSTING_COLLECTION.md#verification-boundaries) remains sandbox-only. Enabling it for live companies would require a separate rollout decision.

- [x] **P4.1 · Operator billing** · Offer [opt-in monthly plans](docs/SUBSCRIPTIONS.md) on managed stacks. List accounts, issue missing months once, schedule changes or cancellation, and manually settle or void invoices outside ticket payments.
- [x] **P4.2 · Organizer visibility** · Show plans, event usage and exportable invoices in [Hosting](docs/ORGANIZER.md#review-hosting-invoices) for organizers and finance staff. Keep self-hosting independent.
- [x] **P4.3 · Service continuity** · Limit only new event creation. Rehearse simultaneous requests, an overdue account, gate and sync activity, ticket callbacks, data access, recovery and the upgrade of an existing stack locally.
- [x] **P4.4 · Billing operations rehearsal** · Add [opt-in scheduling and delivery](docs/SUBSCRIPTIONS.md#schedule-the-operator-command), independent receipt matching and private snapshots. The [local rehearsal](docs/SUBSCRIPTIONS.md#local-checks) verifies two missed renewals, a lost relay reply, cancellation and a missing billing file during admission, including duplicate rejection after recovery.
- [x] **P4.4 · Local schedule** · [Rehearse the shipped timer command](docs/SUBSCRIPTIONS.md#billing-timer-rehearsal) with a private local relay. Check concurrent launch rejection, retry, deduplication, recovery and opt-out.
- [ ] **P4.4 · Deployment check** · Before enabling a real company, confirm a timer run on the operator host, receipt in an approved test inbox, relay deduplication and restoration of a separate protected backup.
- [x] **P4.5 · Local collection rehearsal** · Rehearse [optional automatic hosting payments](docs/HOSTING_COLLECTION.md) for a disposable company. Check duplicate and delayed callbacks, ambiguous responses, declines, explicit retry, cancellation and return to manual billing. Keep ticket payments separate.
- [x] **P4.5 · External sandbox verification** · The [dedicated Stripe sandbox trial](docs/HOSTING_COLLECTION.md#external-verification-result) confirmed one USD 19 test payment, a signed callback, repeat billing without a duplicate, cancellation and customer cleanup.
- [x] **P4.6 · Organizer consent and payment recovery** · [Rehearse in Chromium](docs/HOSTING_COLLECTION.md#rehearse-organizer-consent-locally) with simulated Stripe pages. Verify administrator approval and withdrawal, card changes, bank authentication, operator-reviewed refunds and dispute handling. Keep finance read-only and preserve manual payments and ticket access.
- [x] **P4.6 · Recovery rehearsal** · `npm run trial:recovery` exercises four disposable scenarios locally. Cover a delayed bank rejection of a previously confirmed refund in regression tests.
- [x] **P4.6 · External recovery callbacks** · The [temporary Stripe sandbox](docs/HOSTING_COLLECTION.md#p46-external-verification-result) verified incomplete setup rejection, a decline and replacement on the same invoice, a single refund after retry, authentication handoff and a signed dispute opening. Collection paused, conflicting refunds were blocked and test customers were removed.
- [x] **P4.6 · External dispute closure** · The operator reported a [successful Stripe sandbox run](docs/HOSTING_COLLECTION.md#p46-external-verification-result). The receiver verified signed closure and a matching `won` decision. Collection stayed paused through the next simulated renewal. The trial confirmed zero refunds and removed its test customer.
- [x] **P4.6 · Guided organizer rehearsal** · The [local simulation](docs/HOSTING_COLLECTION.md#guided-check-on-one-computer) verified sign-in, two approvals, a signed authentication request and payment, withdrawal and the next billing run. CI runs this check without Stripe credentials.
- [x] **P4.6 · Hosted organizer verification** · The operator [confirmed a successful interactive Stripe sandbox trial](docs/HOSTING_COLLECTION.md#hosted-organizer-result). Hosted consent, card replacement, a 3D Secure challenge and signed payment passed. Withdrawal prevented a second debit during the simulated renewal. The trial deleted the test customer. Live collection remains disabled.

### P5 scaling and cloud operations

- [x] **P5.1 · Batch provisioning** · [Plan and apply](docs/REPLICAS.md#prepare-a-batch) isolated company stacks on one operator host. Keep new sites pending, retry failed builds independently and preserve emergency suspensions.
- [x] **P5.1 · Web replicas** · [Rehearse two web processes](docs/REPLICAS.md#run-local-checks) with private route lookups, key rotation, suspension and recovery after a registry outage.
- [x] **P5.2 · Local sales and gate load** · [Measure two companies across two replicas](docs/LOAD_TESTING.md#local-measurements) with 1,000 visitors, 500 lottery entries, 100 buyers and 50 scanners. Check last-seat races, expired holds, late refunds, offline replay and mixed traffic against both databases.
- [x] **P5.2 · Local registry outage** · Measure slow lookups, suspend one company and stop the reader. Reject all 150 interrupted writes, preserve suspension on restart, then reconcile purchases and admissions after retries.
- [x] **P5.2 · Local API latency** · [Repeat six comparable stress runs](docs/LOAD_TESTING.md#local-measurements) after optimizing registration and checkout. Registration p95 reached 257–294 ms. The highest API p95 was 370 ms during mixed sales and admission.
- [x] **P5.2 · Local sustained load** · [Run 650 workers for a continuous minute](docs/LOAD_TESTING.md#sustained-measurements). Two optimized runs reconciled 83,500 entries, 16,700 paid orders and 8,350 admissions in total. The highest successful API p95 per run was 475 ms and 492 ms. The record includes earlier misses and an interrupted run.
- [ ] **P5.2 · Sustained load** · Repeat on representative infrastructure with a separate load generator. Check p95 below 500 ms per successful API operation, reconcile every sale and admission, and measure provider delays separately.
- [x] **P5.3 · Local host loss** · [Recover two companies on fresh volumes](docs/DISASTER_RECOVERY.md#local-results) from an encrypted copy. Reconcile billing, ownership and four signed admissions. Reopen the formerly active site after 23.629 seconds with no observed missing writes. Keep the suspended site closed.
- [x] **P5.3 · Stale backup** · Detect one missing draft revision in 9.330 seconds. Keep both routes closed and API workers stopped.
- [ ] **P5.3 · Independent host** · [Restore from off-host storage](docs/DISASTER_RECOVERY.md#recover-on-a-clean-machine) on a separate machine. Include real DNS, TLS, test inboxes, provider reconciliation and physical scanners. Record the full outage and missing writes per company.
- [x] **P5.4 · Local provisioning** · [Generate isolated Terraform directories](docs/CLOUD_PROVISIONING.md) for Cloud Run, ECS on Fargate and Container Apps. Run mock plans with generated inputs and repeat three local deployments without creating duplicate containers, volumes or networks.
- [x] **P5.4 · Private HTTPS rehearsal** · Check two web replicas, three scoped APIs, a delayed registration, certificate rotation and registry recovery on one computer. Preserve emergency suspension on retry.

#### P5.4 deployment checks

Use the [cloud checklist](docs/plans/BETA.md#cloud-deployments) for each authorized target. Verify private routing between separate hosts, a repeat Terraform plan with no changes, DNS, certificate renewal and cleanup. The P1.4 Hong Kong VM verified a single-server installation. All three managed deployment targets still need live checks.

- [ ] Google Cloud Run
- [ ] AWS ECS on Fargate
- [ ] Azure Container Apps

## Available in v0.6.0

- **Company website** — Configure one branded deployment with [public site settings](docs/CUSTOMIZATION.md) or [embed event listings and ticket buttons](docs/EMBEDDING.md) in an existing website.
- **At the door** — [Scan a FairPass](docs/VENUE_SCANNING.md) by camera, enter a gate ID, record a signed check-in and reconcile offline scans. A company must currently arrange staff provisioning and sign-in. Disconnected gates cannot share duplicate checks in real time.
- **Hosting** — [Google Cloud, AWS and Azure templates](docs/MULTICLOUD.md) have local mock-plan and container coverage. Live cloud verification remains open.

See the [changelog](CHANGELOG.md) for earlier releases, including ticket policy, lotteries, exchange, global payment adapters and the mobile web wallet.

## v0.7.0 · Organizer self-service · Beta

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
- [x] [Local HTTPS recovery for lost online confirmations](docs/VENUE_SCANNING.md#when-an-online-confirmation-is-missing). Check admission without replaying a write. Keep unresolved tickets out of the offline queue after QR rotation and browser reload.
- [x] [Scanner test](docs/VENUE_SCANNING.md#check-the-scanner-before-a-shift) for organizers and staff with a downloadable practice QR. Browser coverage includes camera decoding, keyboard input, mismatches and camera shutdown.
- [x] Two offline browser profiles submitted the same ticket concurrently after reconnecting. One admission and one supervisor-reviewed duplicate were recorded.
- [x] Block a repeat on the same scanner after reconnecting with a pending queue, including a refreshed QR for the same ticket. Remember confirmed admissions when a subsequent refresh fails or a batch has both successes and conflicts.
- [x] Exercise fallback camera decoding when the browser's built-in detector fails mid-scan. The test uses a simulated video stream and a wallet QR.
- [x] [Local HTTPS sign-in check](docs/ORGANIZER.md#verify-email-sign-in) for administrators, all four delegated roles and gate staff using a simulated mail relay. CI runs it after building.
- [x] Rehearse failed delivery, redirect refusal, same-address sign-in recovery and logout locally for six staff roles and three fan verification levels.

### Remaining before a public v0.7 release

- [ ] Complete [v0.7.1 maintenance and candidate verification](#v071-maintenance-order) before public use.
- [x] Exercise the [Resend pilot relay and staff sign-in flow](docs/DEPLOYMENT.md#rehearse-resend-delivery-for-seven-roles) offline. Cover the approved recipient list, concurrent sends, delivery failures, role grants, gate invitation acceptance, code replay and logout.
- [x] Verify [seven roles in staging](docs/PAID_SELF_HOSTING.md#resend-and-stripe-staging-rehearsal) with one real mailbox, single-use codes, revocation, administrator relay recovery and gate invitation acceptance.
- [x] Rehearse [independent staff sign-in](docs/DEPLOYMENT.md#verify-separate-staff-inboxes) locally with six simulated inboxes, allowed and denied role actions, one accepted gate invitation, six consumed codes and six revoked sessions. Support partial staff trials without a payment account.
- [x] Confirm [role-specific delivery in staging](docs/DEPLOYMENT.md#staff-inbox-staging-result) through public HTTPS with six operator-confirmed independent staff inboxes. Check each role's permissions, code reuse rejection and session revocation.
- [ ] Repeat [staff sign-in](docs/ORGANIZER.md#verify-email-sign-in) on the intended installation with its permanent hostname, mail relay and authorized staff.
- [x] Complete an [assisted camera and outage rehearsal](docs/VENUE_SCANNING.md#rehearsal-record) on one physical phone. The operator confirmed airplane mode with Wi-Fi off, local duplicate refusal and one queued scan. Reconnection and retirement passed.
- [x] Reconcile [two physical phones scanning one ticket offline](docs/VENUE_SCANNING.md#two-phone-field-result) on temporary public HTTPS. Verify a single signed admission, an audited duplicate review and two retired devices with no pending scans or conflicts.
- [x] Verify [camera permission recovery, low light and rotating codes](docs/VENUE_SCANNING.md#camera-field-result) with one physical phone on temporary HTTPS. Confirm expiry rejection, one signed admission and scanner retirement.
- [ ] Check each entrance with the assigned phones under actual lighting and glare. [USB and Bluetooth readers](docs/VENUE_SCANNING.md#check-the-scanner-before-a-shift) are optional and unverified. Test them only if the venue plans to use them.
- [ ] Run the [venue outage drill](docs/VENUE_SCANNING.md#rehearse-recovery-before-opening) on each supported device and network. Have the shift supervisor compare every queue with attendance before closeout. Live report counts can be stale during outages.

## v0.8.0 · Multiple companies on one installation · Paused

[Architecture, local demo and migration guide](docs/COMPANIES.md)

- [x] Route an exact hostname to a dedicated API, database and provider configuration. Reject unregistered hosts and mismatched database IDs.
- [x] Isolate site defaults, private drafts, published media, session cookies, event catalogs, wallets, gate reports, offline verification data and audit records. Scope Redis locks and rate limits by company.
- [x] Exercise two sites concurrently in one browser, including same-slug events, different currencies, independent publication, rollback and sign-out.
- [x] Add [company roles](docs/ORGANIZER.md#delegate-company-access) for designers, event managers, gate supervisors and finance staff. Record access changes, invalidate earlier sessions and codes, and test conflicting edits.
- [x] Add [operator commands](docs/COMPANIES.md#manage-company-domains) for registration, DNS ownership checks, TLS certificate validation, scoped API readiness, suspension and verified reactivation. Rehearse locally with simulated DNS and temporary certificates.
- [x] [Provision isolated company stacks](docs/COMPANY_OPERATIONS.md) on one Docker host. Test certificate issuance hooks, automatic renewal checks and local HTTPS rotation.
- [x] Rehearse backup, restore and rollback for one company while a second company stays online. Exclude sessions and sign-in codes and verify the restored order and gate entry.
- [x] Distribute verified routes to [two local web replicas](docs/REPLICAS.md) without copying the operator registry.

### Company isolation checks

- [x] **Studio downloads** · Compare both [permitted JSON exports](docs/ORGANIZER.md#export-company-data) with their source company in Chromium. Verify changed roles, revoked access, account switches, unavailable services and unsaved website edits. Sales and attendance reports remain view-only.
- [x] **Scanner retirement** · [Reconcile and retire the last scanner on an assignment](docs/VENUE_SCANNING.md#retire-scanners-before-moving-servers) in each direction. Verify the other company's offline queue, assignment and admission count stay intact, then reconcile it. This covers simulated devices.
- [x] **Simulated providers** · Exercise [separate mail relays and Stripe accounts](docs/COMPANIES.md#regression-checks), including purchases, exchanges, seller refunds, misrouted callbacks and replay.
- [ ] **External providers** · Repeat with two independent payment sandboxes, separate webhook endpoints and approved test inboxes. Verify where each message, charge and refund actually arrives.

The [P5.3 and P5.4 checks](#p5-scaling-and-cloud-operations) also cover v0.8 host loss, private routing, DNS and certificate renewal.

## v0.9.0 · Themes and integrations (P2 and later)

- [x] Ship [versioned themes and extension slots](docs/CUSTOMIZATION.md#versioned-theme-packages) with a reusable [Matchday theme](examples/themes/matchday.json). Check mobile preview, safe rendering and rollback.
- [x] Document [how to add a payment adapter](docs/PAYMENT_ADAPTERS.md). Verify the hosted contract with Stripe fixtures, P0 payment recovery and admission. Keep experimental providers out of live sales.
- [x] Include [WordPress and Shopify examples](docs/EMBEDDING.md#wordpress-and-shopify). Render both locally and test browser handoff and fallback links. Store installation remains site-specific.
- [x] Document [a pretix test connection](docs/EXTERNAL_ISSUERS.md). Simulate barcode rotation, a lost voucher response, restart and one admission. Live issuer delivery and independent entry systems still need field validation.

## v1.0.0 · Production readiness for self-hosting and optional hosting

- [ ] Confirm staff and customer access, DNS and HTTPS on each intended deployment. Complete the applicable [P0 checks](#p0-launch-checks) for ticket sales, refunds and webhook recovery.
- [x] Run [automated release checks](docs/BETA_VERIFICATION.md) for dependency advisories, repository privacy, permissions, company isolation, payment recovery and issuer confirmation.
- [ ] Review security on the release candidate and resolve release-blocking findings.
- [ ] Publish measured [P5 results](#p5-scaling-and-cloud-operations) for peak sales, gate entry, restore, disaster recovery and authorized smoke tests on all three clouds.
- [x] Include the [operator runbook](docs/OPERATIONS.md) with tested limits, recovery steps and remaining restrictions for self-hosted and managed installations.

## After v1.0.0

- [ ] **Release upgrades** · Starting with the first release after v1.0.0, [test upgrade and rollback](docs/FRESH_INSTALL.md#release-upgrades-after-v100) from the previous stable release. Check that published events, themes and embedded widgets still work.

## v1.1.0 and beyond

Explore native mobile wallets, hardware-backed credentials, Apple Wallet and Google Wallet NFC entry, dedicated reader integrations and Kubernetes deployment with Helm. QR scanning remains the baseline for ordinary phones.
