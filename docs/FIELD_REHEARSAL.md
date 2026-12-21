# Two-server migration field rehearsal

Use a disposable **free-event** organization, two independent servers, two physical scanners and one timekeeper. This exercise tests a guided-to-managed move with rollback, then a separate managed-to-guided move with a committed destination. Only an operator who has observed the hardware and both servers can attest to a field result.

[Print or fill in the two-page checklist](assets/two-server-rehearsal.pdf). Page 1 follows the timer. Page 2 has separate scanner columns and four timing fields. Save completed copies outside the checkout.

## Choose a run

| Run from the checkout | What happens |
| --- | --- |
| `npm run trial:migration -- local` | Runs the [disposable setup suite](SELF_HOSTING.md#test-the-installer-locally), including a fresh timed transfer between Docker projects. Uses a local mail receiver, file copies and simulated device reports. |
| `npm run test:e2e -- e2e/organizer.spec.ts` | Exercises QR input, an outage, a browser restart, duplicate handling and retirement in Chromium. |
| `npm run trial:migration -- field` | Starts a timekeeper in an interactive terminal. Operators execute the [migration commands](MIGRATION.md#transfer-and-verify) separately. The timer has no server access and never changes routing. |

For local runs, follow the [build and Docker prerequisites](MANAGED_HOSTING.md#rehearse-locally) and install the project's Playwright Chromium browser for the browser checks. Installation, earlier fault tests and scanner preparation are outside the timed window. A scripted run cannot verify real machines, transfer channels, DNS, public TLS, inbox delivery or physical readers.

### Local reference run

One disposable Docker run took **40.009 s** from the pause signal through verified recovery, including **17.764 s** from the rollback decision. The private copy was verified after 22.245 s. The destination issued its release 4.354 s into rollback. Both original tickets and the existing signed admission matched. The reverse move admitted the remaining ticket once, including a retry and a duplicate attempt. These timings describe one local run with two synthetic tickets and no network transfer between real machines. Set any operational time budget separately.

## Team and equipment

- **Timekeeper** keeps one terminal awake and watches both operators. Use Node.js 22+ on the same revision as the servers. Open the [migration guide](MIGRATION.md) and [venue guide](VENUE_SCANNING.md) offline before starting.
- **Server operators** control the test routes. Agree who can close and reopen traffic. Check independent hosts, Docker volumes and backups. Confirm the same release, public hostname, defaults, original organizer inbox, mail-only settings and clocks. Verify each SSH host key independently before sending files. Check the HTTPS certificate, DNS and relay using only test accounts.
- **Gate supervisor** has two charged, supported phones or readers with separate browser profiles, two work accounts, one screen for presenting passes and an independent connection to check public routing. Use `/staff` on each device. Keep one scanner tab per profile.
- **Test data** consists of one free event, two issued tickets, no existing admissions and no real customers. Choose an event with credentials available throughout the trial. Prepare a separate disposable organization for the reverse exercise. Keep its hostname and inbox paired across that exercise's two installations. Never move an abandoned copy back over a newer site.

## Run the nine checks

Start `npm run trial:migration -- field`. Enter exactly `yes` after verifying each prompt, except for the two clock starts where you enter it **immediately before** giving the signal. Input is hidden. Any other answer stops the trial. Use the numbered steps below in order.

1. **Preflight.** On the guided server, confirm the test site loads and the organizer can sign in through the test mailbox. Check the expected site from the independent connection. Confirm the managed destination is pending or suspended, and that requesting the intended host there cannot reach the site. Verify restorable backups and the previous routing settings.
2. **Scanners retired.** Run **Test scanner** on both devices. Invite the two staff accounts to distinct gates and accept. Load fresh gate data. Disconnect both devices from all networks, scan the same fresh test pass on both and queue it once per device. Reconnect each, synchronize and [review the duplicate](VENUE_SCANNING.md#close-a-shift). Confirm exactly one admission and one active ticket. Compare the signed receipt in the private audit view. [Retire both devices](VENUE_SCANNING.md#retire-scanners-before-moving-servers). Verify two retirements, no outstanding scans and no accepted open assignments before pausing. Keep the original sessions available to test rejection.
3. **Start the pause clock.** Confirm, signal the routing operator, close public traffic and stop both applications. Stop any external writers. Verify the source cannot accept new admissions.
4. **Private verification.** Run steps 1 through 5 of [transfer and verify](MIGRATION.md#transfer-and-verify). Copy only the private request to the source, then the encrypted package to the destination through the verified channels. Compare both ticket states and the original signed admission using the migration checks. Confirm both public routes are closed and the private destination is healthy. **Do not run `move-finish` in this leg.**
5. **Start the rollback clock.** Confirm immediately before the destination operator stops the private destination.
6. **Destination released.** Execute [rollback](MIGRATION.md#roll-back-before-committing) on the destination. Confirm the previous selection, stopped destination and private release file. Confirm the prompt before delivering the release to the source.
7. **Source verified.** Transfer the release, run `move-reopen` and restore only the source route. Check the original site over HTTPS and the closed destination independently. Check both old sessions are rejected. Sign in again with a fresh organizer code. Confirm two original tickets, the unchanged signed admission and exactly one remaining active ticket. Confirm the prompt to stop both clocks.
8. **Reverse verified.** Use the separate managed test organization with two tickets and one signed admission. Reconcile and retire its scanners. Repeat the migration from managed hosting to a fresh guided site. Confirm both public routes stay closed during verification. After operator review, run `move-finish` only on that guided destination. Verify the new route, ticket states, receipt and organizer login. Check the managed source stays stopped.
9. **Entry verified.** Invite staff again and confirm both physical scanners have current data. Queue the remaining ticket offline on both, reconnect and synchronize. Retry the original queue item if its reply was lost. Verify one new admission and one duplicate. Resolve the conflict, confirm two total admissions, empty queues and retire the devices again. Sign out and secure the devices.

## Stop and recover

Stop the timer on any failed or uncertain check. The timer never triggers a rollback. If routes overlap, close them both. Keep unresolved queues on the original devices. Preserve the databases, audit history and private transfer files. Reconcile writes with the organizer. Follow the [recovery instructions](MIGRATION.md#roll-back-before-committing) for the last verified stage. After `move-finish` the source remains blocked and returning requires a fresh migration.

## Interpret the result

Keep only the `Migration trial` summary. It contains the mode, result, first unconfirmed step, fixed fixture counts and elapsed milliseconds. Omit names, device IDs, hosts, email, timestamps, codes, ticket references, signatures and file contents. Keep local and operator results separate.

| Timing in milliseconds | Start | End |
| --- | --- | --- |
| `pauseToPrivateVerification` | Pause signal | Candidate privately verified |
| `rollbackToRelease` | Rollback signal | Destination restored and release ready |
| `rollbackToVerifiedSource` | Rollback signal | Source records, access and routing verified |
| `pauseToVerifiedSource` | Pause signal | Same verified source |

The last interval includes the rollback. Do not add the two durations. The timing covers operator verification as well as service recovery. A missing milestone is `null`. `incomplete` identifies a stopped run. `passed` requires all nine checks, including the untimed reverse and gate checks. A field report records operator attestations. The CLI cannot independently detect a physical reader or validate a human response. An interrupted run cannot resume its original clock. Keep the [field milestone](../ROADMAP.md#p3--optional-managed-hosting) open until the independent trial passes.
