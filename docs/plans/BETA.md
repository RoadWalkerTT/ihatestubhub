# Beta execution plan

Use the [roadmap](../../ROADMAP.md#beta-delivery-plan) for status. This plan orders the work by what can run locally and what needs people, devices or external services. All releases before v1.0.0 are Beta. The first required upgrade test starts from v1.0.0 and targets its successor.

The [automated verification record](../BETA_VERIFICATION.md) lists reproducible results, including the checks required before a release. Use the [operator runbook](../OPERATIONS.md) for stop, recovery and reopening decisions.

## v0.7.1 account privacy checks

Follow the [maintenance order](../../ROADMAP.md#v071-maintenance-order). For step A, use a disposable checkout with the locked dependencies, Chromium and OpenSSL. Run these checks in order with synthetic accounts.

```sh
npm run build
npm run typecheck
npm run test --workspace=@ihatestubhub/api -- listing-privacy.integration.test.ts transfer-privacy.integration.test.ts
npm run test:e2e -- e2e/customer.spec.ts e2e/identity.spec.ts e2e/tickets.spec.ts e2e/admission.spec.mts
```

Check the [wallet and erasure rules](../IDENTITY.md#ticket-data-and-account-erasure) through the API and the website. Verify that a second fan cannot select the buyer's wallet and that the buyer, gate worker and administrator cannot read bulk lists. Dismiss the erasure prompt once, confirm it on a disposable account, then reload and check that the session is gone.

Repeat contention checks on a disposable PostgreSQL database with independent connections. Order initiation, acceptance and erasure both ways using a recipient row lock. Erasure must cancel a pending invitation or defer for a newly held ticket. Check that re-registration cannot claim a cancelled invitation, that a duplicate submission succeeds at most once and that every seat has at most one active ticket. Record only counts and outcomes. The embedded database tests alone cannot establish lock ordering across connections.

**Step A local result.** The build and type checks passed. The full workspace rerun passed 350 tests, including 14 privacy cases. All 18 browser cases in the four suites above passed. A separate PostgreSQL 17 exercise ran six orderings five times each. All 30 trials passed, including 15 checks of re-registered wallets. These results apply to the maintenance branch only.

## v0.7.1 ticket transfer checks

For [step B](../../ROADMAP.md#v071-maintenance-order), use synthetic accounts in an isolated checkout. The contention test needs a local Docker Unix socket and an already cached `postgres:17` image. It starts a disposable database bound to loopback, uses three independent connections and removes the container on completion.

```sh
npm run build
npm run typecheck
npm run test --workspace=@ihatestubhub/api -- transfer-lifecycle.integration.test.ts transfer-privacy.integration.test.ts stripe-exchange.integration.test.ts
npm run test:transfer-races
npm test
npm run test:e2e
```

Check claims one millisecond before, exactly at and one millisecond after the deadline. Repeat [recovery](../DEPLOYMENT.md#recover-expired-transfers) after reopening storage. An eligible sender must get one fresh credential. Used, replaced and conflicting seats must stay unavailable. Verify that a stale wallet loses its claim button even without a server refresh.

The PostgreSQL exercise uses observed row locks to order competing claims, expiry, transfer initiation, pool listings, withdrawals, online scans and offline uploads. Check for a single payment, no unintended refunds, at most one live seat and at most one admission. A stale original QR must fail even at its original scan time. [Physical venue checks](../VENUE_SCANNING.md) still apply.

**Step B local result.** The build, type checks, 368 workspace tests and 81 browser tests passed. PostgreSQL 17 passed 15 orderings three times each. All 45 trials used simulated payments. The local database tests also covered a backlog of 101 overdue invitations, stale reservations, a slow charge and a withdrawal followed by relisting.

In a separate restart check, the built API opened a disposable PGlite database containing an overdue invitation. Its scheduled worker restored the seat without an administrator request. Reopening storage confirmed the closed invitation, one new credential version, one recovery audit entry and the original order. These results cover the maintenance branch only.

## v0.7.1 event and venue checks

For step C, use synthetic accounts and simulated payments. Start with the same local prerequisites as step B. Run the browser tests against the newly built API and website.

```sh
npm run build
npm run typecheck
npm run test:transfer-races
npm test
npm run test:e2e
```

1. Check the [sales deadlines](../ORGANIZER.md#sales-deadlines) in the API and an open browser tab. Cross the event start during review and the exchange close during a failed charge. No new sale or replacement charge may start after its deadline. A previously paid checkout must still reconcile once.
2. Choose a venue in another time zone. Check that a skipped time is rejected and both occurrences of a repeated time display their offsets. Compare the published time on the event card, embed, purchase screen and ticket in a browser set to a different time zone.
3. On a [shared scanner](../VENUE_SCANNING.md#recover-a-queue-on-a-shared-scanner), switch sites, employees, events and gates with a scan pending. Delay a sync response across a switch. Only the original operator in the matching context may see or retry that scan. Verify that recovering an older assigned queue requires an explicit action.
4. Use only the keyboard to skip navigation, select a ticket, review a purchase, switch wallet tabs and open a transfer or resale dialog. Check the focus position, accessible names, alerts and Escape behavior. If the selected event disappears at closing, focus should return to the search field.

**Step C local result.** The build, type checks, 386 workspace tests, 15 PostgreSQL race orderings and 91 Chromium tests passed. The tests used simulated providers and browser scanners. They included a slow payment lookup, a failed charge crossing the exchange deadline, a delayed sync response after reopening a scanner and a half-hour daylight saving transition.

**Manual follow-up.** Repeat the keyboard path with VoiceOver or NVDA and listen for the selected seat, quantity, closing notice and any dialog error. On a physical scanner, repeat the account switch and reconnect before retiring the device. Record outcomes and counts only.

## v0.7.1 payment recovery checks

For step D, keep production credentials disconnected. Use synthetic customers, the locally cached PostgreSQL 17 image and the same browser setup as step C. Run the provider suite without flags to use the local simulator.

```sh
npm run build
npm run typecheck
npm test
npm run test:providers
npm run trial:paid-migration
npm run test:transfer-races
npm run test:fan
npm run test:e2e
```

1. Interrupt direct checkout after payment and restart the lottery API with a paid session whose callback never arrived. Verify the exact inventory, order and amount before and after replay. Leave 50 sessions unresolved with identical deadlines and check that the next page still runs.
2. Lose the initial refund response. Send the signed refund callback twice. Delay a verified failure across a competing worker update. Check that the same refund is reviewed, the dispute freeze survives and the dashboard reads existing provider records without initiating money movement.
3. Reopen storage after a non-hosted payment approval but before issuance. Confirm the seat stays reserved for an unknown result, a mismatched amount or a different provider. Run two PostgreSQL workers against the same pending charge. Verify one replacement, one buyer order and one seller refund. Drop a seller refund response and check the retry uses the same operation.
4. Run overlapping maintenance passes and interrupt one of the jobs. Verify other checkouts and seller settlements still progress. Check [Finance](../ORGANIZER.md#review-payment-activity), then use the [recovery guide](../DEPLOYMENT.md#recover-an-interrupted-payment) for unknown outcomes.

**Step D local result.** The build, type checks, simulated provider checks and paid migration rehearsal passed. Two independent PostgreSQL workers recovered the same interrupted payment. The database recorded one replacement ticket, one buyer order and one seller refund. The 15 transfer orderings also passed.

The default workspace run passed all 410 tests, including 197 API tests with two workers and the original five-second test limit. Earlier runs under load timed out while creating fresh databases. The two checkout suites now reuse only an empty PGlite cluster image. Each case loads a separate instance, runs migrations and binds its own company. The isolation test verifies that a newly provisioned operator stays in the original database. Persistent restart cases still create and reopen their own storage.

The full Chromium suite passed all 92 cases in one run. Its 14 scripted fan tests also passed separately with the original 30-second limit. The trial opens the inbox and purchase page together. A forced browser shutdown failure verifies that the next trial can bind its API port and the original environment is restored.

An approval for a different Adyen merchant reference leaves the seat reserved. If a transfer takes the buyer to the event limit while payment is interrupted, recovery waits for room before issuing. Older `SETTLING` holds without a payment record still need manual reconciliation. Keep an unresolved seat reserved until the provider confirms the outcome.

Repeat the [external provider checks](../DEPLOYMENT.md#provider-sandbox-checks) on the intended installation before enabling paid sales. Keep real payment data and provider credentials out of test reports.

## Fan purchase flow

The [P2.4 implementation](../../ROADMAP.md#p24-fan-experience) has passed local scripted checks. Repeat these suites from a built checkout with Chromium and OpenSSL installed. Run the [participant trial](../FAN_TRIAL.md) separately.

```sh
npm run test:payments
npm run test:fan
npm run test:e2e -- e2e/customer.spec.ts e2e/tickets.spec.ts e2e/widgets.spec.ts e2e/admission.spec.mts
```

| Order | Implementation | Regression checks |
| --- | --- | --- |
| P2.4.1 | Keep the fan's selection through email sign-in on mobile. | Choose a non-default tier and multiple tickets. Retry an invalid code, sign in and verify the same selection. Show changes in price or availability before submission. Clear selections on sign-out or company change. |
| P2.4.2 | Add a standalone event page that works from a shared link. | Open it signed out on a phone. Verify the event, venue, time zone, price and next action. Check sold-out, unavailable and wrong-company links. Preserve existing `/?event=` links. |
| P2.4.3 | Add an organizer choice between lottery and direct sales. Reserve direct-sale inventory on the server with an expiry. | Race two customers for the last ticket. Verify purchase limits, cancellation, expiry, late payment and retry. Reconcile any late charge without issuing an oversold ticket. Existing events retain their allocation rules. |
| P2.4.4 | Guide buyers from checkout back to their wallet. | Cancel, resume, retry and replay the payment callback. Confirm exactly one order and ticket for a single-ticket purchase. Show pending or failed states accurately and explain delayed QR release. |
| P2.4.5 | Provide installable React components for listings, details and selection. | Mount on a sample team website. Verify the chosen company, event, language, tier and quantity on the ticketing site. Revalidate all selections there. Keep account credentials and payment details off the embedding site. |
| P2.4.6 | Rehearse the timer locally with simulated services. | Check the ticket is in view and matches the paid order. Test the 180-second boundary, pending returns, released holds, wrong quantities and missing feedback. Keep the human trial open until first-time fans take part. |

## First purchase trial

Start with `npm run trial:fan` for each consenting first-time participant. The [local trial](../FAN_TRIAL.md#run-one-local-participant-trial) uses a phone-sized browser, a simulated inbox and checkout in English or Traditional Chinese. Record results using the [anonymous tally](../FAN_TRIAL.md#interpret-the-result).

After the [P0.4 ticket payment pilot](#paid-ticket-sales) is ready, give new participants a mobile event link, a working test inbox and sandbox payment instructions. Use an available direct-sale ticket. Run without a real charge.

1. Start when the signed-out fan sees the event page. Include ticket selection, sign-in, required verification, checkout and any retries. Keep the clock running across redirects and reloads.
2. Stop when the correct issued ticket appears in the wallet and the server confirms payment. A checkout return or pending order cannot finish the trial. A scheduled QR reveal can occur later.
3. Report completions within **180 seconds** out of all first attempts. Include slower, incomplete and incorrect attempts. Record assistance and waiting time separately. Keep scripted runs, lottery draws and the [organizer's 15-minute trial](../ORGANIZER_TRIAL.md) separate.

Continue with [P0.4 provider verification](#paid-ticket-sales) while arranging participants and independent hosts for [load and recovery checks](#load-and-recovery). Before enabling live direct sales, repeat the [P0.5 admission check](../DEPLOYMENT.md#purchase-through-admission) using a direct purchase in place of the lottery draw.

## Company isolation

The [v0.8 checks](../../ROADMAP.md#company-isolation-checks) passed locally. Repeat them after building and installing Chromium. Run the API suite with simulated providers and the browser suite with disposable company databases.

```sh
npm run test:payments
npm run test:e2e -- e2e/companies.spec.ts e2e/roles.spec.ts e2e/organizer.spec.ts e2e/company-exports.spec.mts e2e/company-scanners.spec.ts e2e/platform.spec.ts
```

- **Downloads** · Compare [website drafts and hosting summaries](../ORGANIZER.md#export-company-data) against the source company on both hosts. Switch the account, change the role and revoke access with the tab still open. Interrupt the session check and invoice read. A failed check must produce no file.
- **Scanners** · Use the same event slug and gate label with separate orders and staff. Queue scans offline on both devices, then [reconcile and retire](../VENUE_SCANNING.md#retire-scanners-before-moving-servers) one. Reject another admission under the closed assignment. Verify the other queue, assignment, audit and counts before syncing it. Repeat with the sites reversed.
- **Providers** · Check separate mail routes, sessions, purchases and refunds with simulated Stripe clients. Deliver signed events to the wrong endpoint and replay them at the right one. Check both ledgers for unexpected changes.

**External verification remains open.** Repeat with two independent Stripe test accounts, separate signing secrets, approved inboxes and the intended email relays. Compare deliveries, charges, tickets and refunds with each company's records. Record counts and outcomes only. Keep credentials, codes, inbox addresses and payloads private.

## Themes and integrations

The v0.9 examples are in the source tree. On a built checkout, run `npm run test:e2e -- e2e/organizer.spec.ts` for [theme import and publication](../CUSTOMIZATION.md#versioned-theme-packages). Run `npm run test:storefronts` for the [WordPress and Shopify examples](../EMBEDDING.md#wordpress-and-shopify). Check a blocked frame as well as a successful ticket selection. Repeat in the operator's actual theme before installing either example.

Use `npm run test:payments` for [adapter and recovery checks](../PAYMENT_ADAPTERS.md). Run `npm test` for the [pretix receiver and exchange lifecycle](../EXTERNAL_ISSUERS.md). Confirm a pending replacement is unusable and recovery cannot issue another voucher. Real authorization, customer delivery and venue admission need dedicated test accounts and equipment.

## Public v0.7 Beta

The release owner needs an operator, venue staff, an HTTPS deployment, approved role-specific inboxes and the actual scanner devices. These checks can proceed alongside local engineering.

The [assisted one-phone rehearsal](../VENUE_SCANNING.md#rehearsal-record) passed on public HTTPS with synthetic purchases. The operator used the camera in airplane mode with Wi-Fi off and confirmed one queued scan after a rejected repeat. The server reconciled three signed admissions and all three assignments were retired.

In the [two-phone rehearsal](../VENUE_SCANNING.md#two-phone-field-result), each disconnected phone queued the same ticket. After synchronization, a supervisor reviewed the duplicate and both scanners retired with one signed admission in total. Repeat the [two-lane exercise](../VENUE_SCANNING.md#rehearse-a-duplicate-across-two-phones) on the venue's equipment and networks. Agree on a single offline lane or pause entry when connectivity fails.

| Exercise | Evidence to record |
| --- | --- |
| [Sign-in and delivery](../ORGANIZER.md#verify-email-sign-in) | Delivery time and correct role for each account. Confirm one-use codes and logout. In staging, interrupt and restore delivery and request a fresh code. |
| [Phone cameras](../VENUE_SCANNING.md#check-the-scanner-before-a-shift) | The [one-phone camera trial](../VENUE_SCANNING.md#camera-field-result) covered permission recovery, dim lighting, expiry rejection and a renewed QR. Check each phone at its assigned entrance. Skip USB and Bluetooth readers unless staff will use them. |
| [Lost online confirmation](../VENUE_SCANNING.md#when-an-online-confirmation-is-missing) | Check a dropped reply and an unreachable server while Wi-Fi stays connected. Confirm the status check never submits another admission. Have a supervisor review the result before any retry. |
| [Venue outage](../VENUE_SCANNING.md#rehearse-recovery-before-opening) | Reconcile disconnected scans after reconnect. Compare attendance with signed admissions and account for every duplicate and remaining queue. |

The local HTTPS relay simulates an outage and refused redirect for each staff role and fan verification level. Same-address recovery is covered by `npm run test:providers`. The [paid Resend rehearsal](../PAID_SELF_HOSTING.md#resend-and-stripe-staging-rehearsal) used aliases on one mailbox. The subsequent [staff-only rehearsal](../DEPLOYMENT.md#staff-inbox-staging-result) verified six separate inboxes, allowed and denied role actions, a gate invitation and six revoked sessions. Repeat sign-in with the intended installation's hostname, proxy and relay.

## First-time users

- **P1.4 installation.** A new operator follows the [fresh host guide](../FRESH_INSTALL.md#try-a-separate-host) through mail setup, second-network login, free publication, restart and restore. Separate hands-on time from provisioning and DNS waits. Record any assistance. The previous assisted login covers one step.
- **P2.3 publishing.** Run `npm run test:organizer` to check the recorder after building. Start `npm run trial:organizer` for each consenting first-time organizer. The [local trial](../ORGANIZER_TRIAL.md#run-one-local-participant-trial) supports English and Traditional Chinese. After P0.4, use new participants for the deployment trial with working email and a prepared payment account. Use a free event. Start when sign-in appears and stop when a signed-out visitor sees the correct listing. Report the number under 15 minutes out of all first attempts, including incomplete or mismatched attempts in the denominator. Use the [results table](../ORGANIZER_TRIAL.md#interpret-the-result) to separate independent, assisted and unknown outcomes for each environment. Time gate invitations separately.

## Paid ticket sales

1. **Self-hosting.** The [local rehearsal](../PAID_SELF_HOSTING.md#local-results) passed with two isolated sites and a separate simulated sale. Run `npm run trial:paid` to repeat it. Follow the [pilot guide](../PAID_SELF_HOSTING.md#prepare-a-separate-pilot) to set up an independent HTTPS site using test data and Stripe test credentials. Keep the free installation available. The free-site migration workflow does not cover provider-bound data.
2. **P0.4.** [External email and Stripe tests](../PAID_SELF_HOSTING.md#external-provider-results) passed against a local API. The [temporary public HTTPS trial](../PAID_SELF_HOSTING.md#public-trial-results) verified hosted Checkout, endpoint registration, a missed callback, paid recovery, Stripe redelivery and a frozen seller settlement. The [Hong Kong cloud pilot](../PAID_SELF_HOSTING.md#cloud-purchase-results) connected real inbox verification, browser purchase, PostgreSQL, Redis, signed redelivery and wallet access in one run. Use [the deployment rehearsal](../PAID_SELF_HOSTING.md#rehearse-a-complete-fan-purchase) to repeat that scenario with a test relay. Next, run [pilot readiness and provider checks](../DEPLOYMENT.md#provider-sandbox-checks) on the intended HTTPS site with its configured mail relay, registered endpoint, PostgreSQL and Redis. Follow one customer from sign-in through a paid ticket and [check recovery against provider records](../DEPLOYMENT.md#payment-recovery-tests). Verify each additional identity or payment service before using it.
3. **P0.5.** The [temporary paid pilot](../PAID_SELF_HOSTING.md#paid-purchase-and-phone-admission) verified direct and lottery sales with one phone, two email aliases and Stripe sandbox redelivery after restart. On the intended site [trace each purchase through admission](../DEPLOYMENT.md#purchase-through-admission) with a physical reader. Include a repeated browser return, compare Finance with attendance and confirm one paid order, one ticket and one admission per sale. Resolve any mismatch before live sales.

## Load and recovery

**P5.2.** [Reproduce the load and recovery checks](../LOAD_TESTING.md) with two isolated companies, two web replicas, PostgreSQL, Redis and simulated payments. Six local stress runs reconciled direct purchases, lottery claims, late refunds and scanner admissions. All 150 writes attempted during each registry outage failed closed. Replaying the interrupted operations preserved the correct counts.

**Local performance.** [Six baseline and six optimized runs](../LOAD_TESTING.md#local-measurements) used identical request counts. Registration p95 fell from 410–632 ms to 257–294 ms. The highest payment status p95 after registry recovery fell from 688 ms to 343 ms. All six optimized runs passed `--check-p95`.

**Sustained load.** The [local one-minute profile](../LOAD_TESTING.md#sustained-measurements) combines 500 entries, 100 buyers and 50 scans per wave. Two optimized runs passed with the slowest API p95 at 475 and 492 ms. Reproduce with `npm run trial:load -- --stress --sustained --check-p95`. Repeat with a separate driver on intended deployment hardware. Require p95 below 500 ms for each successful API operation. Check [company isolation](#company-isolation), inventory, admissions, errors and throughput alongside latency. Track HTML, provider delays, intentional rejections and injected failures separately.

**P5.3.** The [local host loss rehearsal](../DISASTER_RECOVERY.md#local-results) rebuilt both companies from an encrypted copy, reconciled [billing records](../SUBSCRIPTIONS.md#storage-and-recovery), verified ticket ownership and drained both simulated scanner queues. The latest run on `de3ac97` reopened the active site after 23.629 seconds with no observed missing writes. The stale backup check detected one missing draft revision in 9.330 seconds and kept both sites closed.

Repeat the [recovery procedure](../DISASTER_RECOVERY.md#recover-on-a-clean-machine) on an independent host. Include backup retrieval, DNS and TLS, inbox and provider checks, physical scanner reconciliation and a separate record of the latest acknowledged writes. Measure total downtime and data loss per company before reopening approved routes.

## Optional managed hosting

The [paid move rehearsal](../PAID_MIGRATION.md), [timer simulation](../SUBSCRIPTIONS.md#billing-timer-rehearsal) and [cost comparison](../MANAGED_HOSTING.md#compare-measured-and-actual-costs) run with synthetic data. Provider-bound migration remains disabled. Before enabling a paid move, verify provider account ownership, delayed callbacks, settlement and rollback with isolated installations.

- **P3.5.** Use [two independent servers and physical scanners](../FIELD_REHEARSAL.md). Record the interruption, rollback, signed admission and device retirement results. Keep provider-bound moves out of the free-event exercise.
- **P4.4.** Run the [operator timer](../SUBSCRIPTIONS.md#schedule-the-operator-command), confirm one invoice in an approved inbox, retry delivery and restore a separate protected snapshot. Reconcile the invoice and receipt before restarting the timer. [Automatic collection](../HOSTING_COLLECTION.md#verification-boundaries) remains sandbox-only.
- **Hosting costs.** Compare P5.2 resource use during idle, sale and entry periods with [actual per-company costs](../MANAGED_HOSTING.md#estimate-isolated-hosting-costs) before considering shared storage.

## Cloud deployments

**P5.4.** The [local rehearsal](../CLOUD_PROVISIONING.md#local-results) passed mock plans for three generated Terraform directories. Repeat provisioning retained nine Docker containers, three networks, three volumes and all three private drafts. Two web processes checked company routing over HTTPS, wrong-certificate rejection, certificate rotation and registry recovery. Retrying a delayed registration preserved the original registrations and a later suspension.

Keep a separate live result for Cloud Run, ECS on Fargate and Azure Container Apps. Start with the [infrastructure requirements](../CLOUD_PROVISIONING.md#before-a-live-deployment). Confirm the correct provider account and state, then check the unchanged deployment produces a Terraform plan with no changes. On each authorized deployment, verify image startup, private routing across hosts, registry availability, DNS, certificate renewal and recovery. Record the outcome and cleanup for each provider. A single Compute Engine installation cannot establish any of these managed-service results.

Keep raw records private. Publish only the revision, environment, timings, aggregate counts, assistance, failures and cleanup status. Omit personal details, credentials, identifiers and ticket data.
