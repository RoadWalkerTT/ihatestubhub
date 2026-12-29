# Scanning tickets at the door

One phone or tablet per lane can read a FairPass QR in the web browser. The guest opens **Tickets** and presents the current QR. The staff member operates **Venue Ops → Gate Scanner (Staff)** on a separate device. Scan each seat separately.

**For online entry, wait for “Ticket admitted and signed receipt issued” with the correct gate and seat.** Reading a QR or seeing “Verified locally. Entry pending.” does not record admission.

For the [free event rehearsal](FREE_EVENTS.md), use different profiles for the organizer, fan and assigned operator. Check the correct event and gate on each scan. A direct pass is available on issuance. A lottery win must first be claimed in the wallet. Both produce a rotating code, and neither can be transferred.

## Rehearse with sample tickets

1. Follow the [local quickstart](../README.md#quickstart-zero-docker-local-development) with the default theme, mock payments, demo seeding and sandbox mode. Use a disposable in-memory database.
2. Open the site in two separate browser profiles. In the guest profile, open **Tickets** and choose an unlocked pass. In the other profile, open **Venue Ops** and use the sandbox **Gate staff** button. On the default mobile layout, open the venue scanner from **Home**.
3. Select the same **Active Event** on the scanner. Choose an assigned **Gate ID**. The demo provides `GATE-1`, `EAST-02` and `NORTH-03`. Scan and commit as described below.
4. Present the same current pass again. Expect a duplicate denial. Repeat with another ticket and the wrong event. Expect a denial without a receipt. Use fresh sample tickets for the outage drill.

Select **Gate staff** before loading the verification bundle. An unassigned account cannot download gate data or submit scans. Only organizers can view analytics. The sandbox role buttons and preview codes are for demonstrations only. Keep them off public networks.

## Prepare company devices

- Serve the ticketing site over HTTPS and allow camera access in the browser. `localhost` works for tests on the same computer. A phone visiting a computer's plain HTTP network address may block the camera.
- Enable `features.venueOps`. If you customize `navigation`, include `"ops"` to expose the tab. [The example theme](../site.example.json) hides it. [Configure both services](CUSTOMIZATION.md) with the same public JSON.
- [Set up the organizer and mail service](STAFF_ACCESS.md) privately. In **Account**, invite a separate inbox for each operator and assign the event and gate. The operator must sign in and accept within 48 hours. An existing fan can work a gate after accepting. The staff role alone grants no access.
- Only the organizer can view the staff roster and venue telemetry. The organizer can scan any gate on this installation. Use separate installations for independent companies. The server records the operator responsible for online check-in or batch submission.
- Use a managed device, one active scanner tab per device, a synchronized clock, a charged battery and a backup connection. Check the event and gate ID each shift. Confirm the gate again after a change of operator or assignment.
- Before opening, rehearse on the actual hardware with test tickets. While online, select the event, wait for the gate data to load and exercise the camera once to load the QR decoder. Assign a supervisor to review uncertain results and offline conflicts.

## Admit a guest online

1. Check **Active Event** and **Gate ID**. Select **Start Camera** and point the rear camera at the guest's QR. The camera stops after capture.
2. If the camera is unavailable, paste the full FairPass value beginning with `FP1.` into the scanner field. A QR reader configured as a keyboard can type into that field. Test the reader with your devices first. A booking number alone cannot be scanned.
3. Press **Commit Entry (Staff)** once. The server checks the pass against the current ticket and records one entry. Wait for the signed receipt confirmation and verify the gate and seat.
4. Start the camera again for the next ticket. If the response times out, have the supervisor check the recorded entry before allowing another attempt.

| Result | Staff action |
| --- | --- |
| Already scanned | Hold entry. Ask the supervisor to check the previous scan. |
| Wrong event or expired pass | Check the event, then have the guest reopen **Tickets** online for the current QR. |
| Revoked or superseded | Ask the current owner for a fresh pass. Escalate unresolved cases to the box office. |
| Missing staff access or gate data | Confirm the account, role, event and connection before resuming. |

## During a network outage

**Two disconnected lanes can both accept the same pass.** Use online check-in wherever possible. If the venue cannot accept this risk, pause entry until connectivity returns. Otherwise, direct guests to a single controlled offline lane.

1. Keep the prepared tab open on the same event. Reloading the page offline may leave the scanner without its verification data. The device only knows about revocations and check-ins available at its last refresh and its own queue.
2. Capture the QR and tap **1. Offline Verify**. On success, tap **Queue Offline** before the pass expires. Wait for the saved confirmation before following the venue's provisional entry policy. Stop if storage fails.
3. Reconnect each device, sign back in with the **same operator account with the original active assignment** and select **Sync … Offline Scans** for each affected event. Accepted records leave the queue. Rejected or duplicate records stay on the device for supervisor review.
4. Reconcile retained records and attendance with the supervisor before retiring the device. Queues contain pass data in browser storage. Protect the device, avoid sharing profiles and keep pass values out of chat, logs and support tickets. Do not clear storage while any records need review.

The application separates IndexedDB queues by operator and filters staff scans by event, gate and assignment. Sync at most 200 scans per batch. Revoke access after reconciliation when possible. An emergency revocation stops new online admissions and syncs after it commits. It cannot clear an offline device. Sign-out clears the scanner view and leaves unsynced records on the device. Older records without an operator or a matching staff assignment stay untouched. Reinviting staff does not restore access to those records. Keep them for private supervisor review. Browser storage is readable by someone with access to the profile. Use a dedicated profile per operator.

The [roadmap](../ROADMAP.md) tracks external mail verification, physical device trials and offline reconciliation.
