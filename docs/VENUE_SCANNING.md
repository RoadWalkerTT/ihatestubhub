# Scanning tickets at the door

One phone or tablet per lane can read a FairPass QR in the web browser. The guest opens **Tickets** and presents the current QR. The staff member opens `/staff` on a separate device and signs in with their invited work address. Choose your language in the header. Scan each seat separately.

**For online entry, wait for “Ticket admitted and signed receipt issued” with the correct gate and seat.** Reading a QR or seeing “Verified locally. Entry pending.” does not record admission.

If a guest transferred a ticket or recovered it after expiry, ask the current holder to refresh **Tickets** and show the new QR. Refresh the scanner's verification data while online. A disconnected scanner may still have the earlier credential on file. Two disconnected gates can each accept the same seat locally. Synchronization records one admission and reports the duplicate for review. Check the signed receipt before resolving the conflict.

## Check the scanner before a shift

1. Sign in to `/staff` and choose **Test scanner** above the gate assignments. Organizers can open the same test under **Gate team**. Select **Download test QR** and display the image on another screen or print it at a size similar to a guest’s pass.
2. For a phone or tablet, select **Start Camera**, allow camera access and point the camera at the sample. Look for **Camera read the test code correctly**. Repeat at the actual entrance, including low light and bright reflections. If access fails, check the site’s HTTPS address and browser permissions.
3. Skip this step for phone-only lanes. If staff will use a USB or Bluetooth reader, enable keyboard mode, select **Reader input** and scan. Use Enter or **Check scan** if the reader does not send Enter. Look for **Reader input matches the test code**. A mismatch can indicate a keyboard layout difference, an extra prefix or a truncated scan.
4. Choose **Close test**. Confirm the camera indicator disappears. Then open the assigned gate and check its event and gate ID.

The practice QR contains a fixed public sample. The device compares the input locally and discards it. The test never calls the gate API or adds to the offline queue. A successful match confirms that the reader can capture the sample. Use a separate rehearsal ticket to verify event permissions, entry recording and reconciliation. Keep guest data out of the test.

## Rehearse with sample tickets

1. Follow the [local quickstart](../README.md#quickstart-zero-docker-local-development) with the default theme, mock payments, demo seeding and sandbox mode. Use a disposable in-memory database.
2. Use the [organizer studio](ORGANIZER.md) to invite a fictional work address to an event and gate. Sign in at `/staff` in a separate browser profile. Enter the sandbox test code, choose **Accept invitation**, then **Open scanner**.
3. In the guest profile, open **Tickets** and choose an unlocked pass for that event. The employee's gate ID is read-only. Scan and commit as described below.
4. Present the same current pass again. Expect a duplicate denial. Repeat with another ticket and the wrong event. Expect a denial without a receipt. Use fresh sample tickets for the outage drill.

The original **Venue Ops → Gate Scanner (Staff)** remains available for organizer checks and the demo role switcher. The demo role buttons and preview codes are for local demonstrations only. Keep them off public networks.

## Rehearse with one phone

This disposable exercise uses the production staff interface, a private computer display and a phone camera. Three synthetic purchases use simulated payments, in-memory storage and preassigned staff access. The test needs no personal inboxes, payment credentials or cloud account. For the intended installation, also complete [purchase through admission](DEPLOYMENT.md#purchase-through-admission) with the actual sign-in and payment services.

1. Use a trusted computer with Node.js 22 or newer and a phone with camera access. Give the computer its own internet connection. A hotspot on the test phone will disconnect the computer during the outage. Run `npm ci`, `npm run build` and `npx playwright install chromium`. Install [cloudflared](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/) on the path or set `VENUE_CLOUDFLARED` to the executable.
2. Run `npm run trial:venue`. This command starts a temporary Cloudflare Quick Tunnel. Cloudflare carries the scanner traffic. The operator display, ticket images, staff bearer token, payment settings and organizer routes stay off the public endpoint. Use a private screen and keep the codes out of recordings and messages.
3. Use the phone's regular camera to open the pairing QR. It changes after two minutes and can be redeemed once. If the phone reports a missing or expired code and the computer is still waiting, rescan the current image and open it directly in the browser. Confirm the assigned gate list on the phone and the Direct ticket on the computer. Keep that browser tab open after pairing. A lost session after successful pairing requires a fresh rehearsal.
4. For **Direct**, choose **Open scanner** for gate A, allow camera access and select **Start Camera**. Scan the ticket and choose **Commit Entry (Staff)**. Wait for a signed receipt. Scan and commit the same image again before it expires. Confirm duplicate denial and one admission.
5. Select **Lottery** on the computer. On the phone choose **All gates**, then open Lottery and admit its ticket online.
6. Select **Offline** on the computer and phone. Wait for **Gate data updated** while online. Enable airplane mode and turn off Wi-Fi. Keep the tab open and wait for the offline indicator. Scan, choose **1. Offline Verify** and **Queue Offline**. Scan the same QR again and repeat **1. Offline Verify**. Check the duplicate warning and the single queued item on the phone. The computer still shows the last report received before disconnection. Restore connectivity and choose **Sync 1 Offline Scans**. Wait for one recorded admission and no outstanding conflicts.
7. Check all three tasks on the phone. When each queue is empty and reported, select **Retire this scanner** and confirm. Use **All gates** between tasks. On the computer, choose **Finish**. The operator display requires three verified receipts, one rejected repeat, one admission from the offline batch and all three task retirements.

The controller checks server records. The person holding the phone must separately confirm actual camera capture, airplane mode, local duplicate refusal and the conditions at the entrance. Keep a record of any step that required assistance. Do not treat a simulated browser outage as a physical test.

Closing the control window or pressing Ctrl+C ends the trial. The automatic stop is 40 minutes from launch. Finish reconciliation before that deadline. If the temporary hostname does not resolve or the HTTPS proof fails, the tool closes the tunnel without offering a pairing code. A failed attempt cannot demonstrate physical admission. Use fresh test data for the next attempt.

To test without an external tunnel, run `npm run test:venue` and `npm run test:e2e -- e2e/venue.spec.mts e2e/venue-display.spec.mts` after the build. The browser test passes real QR pixels through a simulated camera stream on loopback HTTPS.

## Rehearse camera recovery and QR expiry

Follow the [one-phone setup](#rehearse-with-one-phone) and run `npm run trial:venue -- --camera`. This opt-in launcher opens a temporary HTTPS tunnel for a single online scanner at **Direct · A**. The supervisor display stays private. Use only the synthetic ticket and keep the phone online. The trial ends after 40 minutes or when you close the display.

1. Pair the phone with the computer's QR using the system camera. In the browser choose **Open scanner** and **Start Camera**, then deny camera access. Check that the prompt explains how to restore it. There should be no scan or admission.
2. Allow the camera for this site in the browser's site settings. If the operating system blocks access for the browser itself, check that permission too. Return to the same scanner and press **Start Camera**. If changing permission reloads the page, reopen **Direct · A** in the paired browser.
3. The private display holds back the first signed QR until its 30-second lifetime and the verifier's 15-second clock allowance have passed. Scan that expired image with the in-page camera and choose **Commit Entry (Staff)**. Expect `TOKEN_EXPIRED`, zero admissions and zero receipts. An expired QR leaves the underlying ticket active.
4. Dim the ambient light and keep the screen readable. Watch the replacement QR update automatically. The rehearsal refreshes it about every 15 seconds. Scan the new image and commit immediately. If another code expires, scan the latest version. Check for one admission and one signed receipt.
5. Confirm there are no pending scans or conflicts. Select **Retire this scanner**, confirm, then choose **Finish** on the computer. Record the lighting, permission denial and recovery separately. The server verifies the submitted codes, admission and retirement. Only an observer can confirm the physical conditions.

Run `npm run test:venue` and `npm run test:e2e -- e2e/venue-camera.spec.mts` after building for a local check with a simulated camera and dimmed QR frames. It waits for real expiry. The [gate integration tests](../apps/api/src/__tests__/gate-admission.integration.test.ts) also cover a ticket whose own status is `EXPIRED`. Refreshing the QR cannot reactivate that ticket.

## Rehearse a duplicate across two phones

Use two separate phones, one supervisor and one synthetic ticket. Keep the computer online independently of the phones. For the local launcher, follow the [one-phone setup](#rehearse-with-one-phone) and run `npm run trial:venue -- --two-phones`. This opt-in command uses a temporary Cloudflare Quick Tunnel and stops after 40 minutes. The private supervisor display holds the ticket and review controls. Only the restricted scanner gateway is public.

1. Open the A pairing image with the first phone and the B image with the second. Each code works once. On the phones, open **Offline · A** and **Offline · B** respectively. Stay online until both scanners show **Gate data updated**. Keep the original tabs open.
2. Switch **both** phones to airplane mode and turn off Wi-Fi. Wait for both offline indicators before scanning. Use **Start Camera** on each phone to scan the same ticket on the computer. Choose **1. Offline Verify**, then **Queue Offline**. Check for exactly one queued scan on *each phone* before restoring either connection. The supervisor only sees the last online reports.
3. Restore both connections, then choose **Sync 1 Offline Scans** on each phone. Either gate can win. Expect one signed admission and a `DUPLICATE_SCAN` on the other phone. Keep both tabs open and online.
4. Compare the admitted gate with the rejected gate and the signed receipt on the private display. Choose **確認拒絕重複驗票** only after checking the original admission. The action records a supervisor decision. It cannot admit another guest. Investigate any missing or inconsistent report before closeout.
5. Allow about 30 seconds for the next device report. Once both phones and the display show zero pending scans and zero conflicts, select **Retire this scanner** on each phone and confirm. Choose **Finish** on the computer. The final check requires one signed offline admission, one reviewed duplicate and two distinct retired device reports.

Disconnected scanners cannot see each other's queues. Two local verifications can succeed before the server detects the duplicate. At a real venue, route guests to a single offline lane or use another supervised fallback to prevent physical double entry. Record the actual device and network conditions separately from server counts.

If a pairing code expires, reload the supervisor display and scan the new image for the unpaired gate. Leave any paired phone on its original tab. For local regression checks after building, run `npm run test:venue` and `npm run test:e2e -- e2e/venue-pair.spec.mts e2e/venue-pair-display.spec.mts`. The browser tests use separate profiles and simulated camera input.

## Rehearsal record

**2026-12-22 UTC** · The local HTTPS browser exercise reconciled three paid test orders with three signed admissions, rejected a second Direct scan and synchronized one queued Offline scan. All three gate assignments were retired. Separate regressions covered a lost reply, a browser restart, rotating QR codes, mixed results and two disconnected gates.

The first physical attempt stopped before pairing. Cloudflare registered a Quick Tunnel, but its public hostname returned NXDOMAIN through the final five-minute check. The tunnel was closed.

**2026-12-22 UTC · Public HTTPS retry.** A temporary Vercel DNS record pointed to a Google Cloud HTTPS proxy in Hong Kong. A private SSH connection forwarded only the scanner gateway to the test computer. The production staff interface, synthetic orders, in-memory API and private operator display ran on that computer. The public endpoint passed the origin proof. Unpaired requests for the control panel, counters, ticket image, staff page, organizer page and events returned HTTP 404.

The first phone attempt on that endpoint reached the pairing page but failed before redemption. The original message did not distinguish an incomplete link from a rejected code. We added separate messages and support for rescanning into the same tab. The operator closed the failed tab and paired successfully with a fresh display. The original failure cause remains unknown.

One phone with preassigned gate access admitted Direct and Lottery tickets online. The operator returned to Direct after a reminder and the server rejected a second check-in. For Offline, the operator confirmed camera capture in airplane mode with Wi-Fi off, a local duplicate warning and exactly one queued item. After reconnection the server saw one pending scan, then one offline admission, zero pending scans and zero conflicts.

The controller verified one order, one ticket, one admission and one signed receipt per event. All three assignments on the same phone reported empty queues and were retired before the operator finished. The display now reminds operators to repeat the Direct scan before changing events.

The HTTPS proxy was stopped and the temporary record removed. The original DNS records matched the baseline. The temporary project had no instances, disks, reserved addresses or snapshots 16 minutes 14 seconds after the VM request. Google Cloud reported `DELETE_REQUESTED` for the project.

This assisted exercise used simulated payments. A [subsequent paid pilot](PAID_SELF_HOSTING.md#paid-purchase-and-phone-admission) verified two online admissions on one phone using actual wallet tickets from direct and lottery Stripe sandbox purchases.

### Two-phone field result

**2026-12-23 UTC** · A temporary Vercel DNS record pointed to an 8 GB Google Cloud VM in Hong Kong. The VM hosted the production build of the staff interface, a restricted HTTPS gateway and an isolated test API with simulated payments. The supervisor display ran over a private SSH connection. Seven unpaired requests covering the dashboard, QR images, staff page and API all returned HTTP 404.

The first pairing attempt returned an invalid or expired code. Both phones paired after the operator reloaded the supervisor display. A local Chromium reproduction showed that the browser could reuse a displayed QR image through two refresh intervals without requesting it again. Both rehearsal displays now request a fresh image URL on each refresh. Browser tests verified the fix locally.

The operator confirmed that both phones were disconnected when they scanned the same synthetic ticket and each queued one scan. The server received two distinct device reports after reconnection.

| Checkpoint | Gate A | Gate B | Signed admissions |
| --- | --- | --- | --- |
| Reconnected before batch sync | 1 pending | 1 pending | 0 |
| Synced | Accepted | `DUPLICATE_SCAN` pending review | 1 |
| Supervisor confirmed rejection and B reported again | Retired | Queue and conflicts cleared | 1 |
| Supervisor finished | Retired | Retired | 1 |

The server verified the original receipt signature, the rejected scan for the same ticket, one supervisor review and both retirements. Final pending scans and conflicts were zero. The operator needed a reminder to check the latest supervisor display before finishing. A local offline scan remains provisional.

After the operator finished, HTTPS was stopped and the test container and temporary DNS record were removed. All five original DNS records matched the baseline. The temporary project had no instances, disks, reserved addresses or snapshots 13 minutes 24 seconds after the VM request. Google Cloud reported `DELETE_REQUESTED` for the project. The local test files and temporary SSH key were removed.

### Camera field result

**2026-12-23 UTC** · One physical phone paired to **Direct · A** on a temporary Vercel hostname. An 8 GB Google Cloud VM in Hong Kong ran the production staff interface and an isolated API with simulated purchases. The scanner gateway passed the HTTPS origin check and refused seven unpaired requests. The supervisor used a private display over SSH.

The operator denied camera access, restored it in the browser and scanned the deliberately expired QR. The server returned HTTP 409 with `TOKEN_EXPIRED` after the credential lifetime and clock allowance had elapsed. Admission and receipt counts stayed at zero. The display then issued fresh QR codes for the same ticket and rotated automatically. The operator confirmed dimming the ambient light and using the phone camera to scan a renewed code. No light meter was used.

The server verified that the accepted credential matched a replacement shown by the display. There was one admission, one verified signed receipt, one retired device and zero pending scans or conflicts at closeout. A separate local API test confirmed that a current code for an expired ticket also fails. The phone exercise covered code expiry on an active ticket.

HTTPS was stopped and the temporary DNS record removed. All five original records matched the baseline. The temporary project had no instances, disks, reserved addresses or snapshots 9 minutes 17 seconds after the VM request. Google Cloud reported `DELETE_REQUESTED` for the project. The temporary local files and SSH key were removed.

Repeat the drill on the [intended deployment](DEPLOYMENT.md#purchase-through-admission) under actual entrance lighting and glare, using each supported network. USB and Bluetooth readers remain unverified. Check each model before using it for admission.

## Prepare company devices

- Serve the ticketing site over HTTPS and allow camera access in the browser. `localhost` works for tests on the same computer. A phone visiting a computer's plain HTTP network address may block the camera.
- Administrators can assign a [gate supervisor](ORGANIZER.md#delegate-company-access) in **Team access**. Supervisors use `/organizer` to manage invitations, device reports and conflict review. Anyone scanning on shift needs a separate staff address with the appropriate assignments or an administrator account.
- [Configure the organizer inbox and email delivery](ORGANIZER.md#configure-a-real-deployment). In **Gate team**, invite a separate address for each employee, select an event and assign a gate. Send the staff sign-in URL privately. Each invitation expires after 48 hours if unaccepted.
- Confirm the employee can sign in at `/staff` and select the assigned gate. Each online entry and offline batch is checked against the current assignment. A fan account cannot record entry. Company administrators can scan all events in their company. Check the company hostname when using a [shared web installation](COMPANIES.md).
- `features.venueOps` and the `"ops"` navigation item control access to the public website's venue controls. The staff portal remains independent of that menu.
- Use a managed device, one active scanner tab per device, a synchronized clock, a charged battery and a backup connection. Check the event and gate ID each shift. The browser remembers the gate label when local storage is available.
- Before opening, rehearse on the actual hardware with test tickets. While online, select the event, check the **Gate data updated** time on the assigned scanner and make a trial scan with the camera. The scanner preloads the fallback QR decoder while connected. Assign a supervisor to review uncertain results and offline conflicts.

## Admit a guest online

1. Check the event name and **Gate ID**. Select **Start Camera** and point the rear camera at the guest's QR. The camera stops after capture.
2. If the camera is unavailable, paste the full FairPass value beginning with `FP1.` into the scanner field. A QR reader configured as a keyboard can type into that field. Test the reader with your devices first. A booking number alone cannot be scanned.
3. Press **Commit Entry (Staff)** once. The server checks the pass against the current ticket and records one entry. Wait for the signed receipt confirmation and verify the gate and seat.
4. After confirmation, start the camera again for the next ticket. If the response times out, follow the recovery steps below.

| Result | Staff action |
| --- | --- |
| Already scanned | Hold entry. Ask the supervisor to check the previous scan. |
| Wrong event or expired pass | Check the event, then have the guest reopen **Tickets** online for the current QR. |
| Revoked or superseded | Ask the current owner for a fresh pass. Escalate unresolved cases to the box office. |
| Missing staff access or gate data | Confirm the account, role, event and connection before resuming. |

## When an online confirmation is missing

An assigned scanner can lose a reply even while the phone shows Wi-Fi. After a connection error or a 10-second timeout, **hold the guest at this lane**. Keep the tab open. Do not send the guest to another scanner or queue the ticket offline.

1. Restore the connection and choose **Check entry status**. This reads current gate data without repeating the admission. If the read fails, keep entry paused and retry the check.
2. If the ticket is already scanned, ask a supervisor to reconcile the entry. The record could belong to another lane. The status check cannot issue a receipt or authorize entry.
3. If no entry appears, the original request could still finish. Ask a supervisor to review the situation. With approval, scan the guest's current QR and commit **online**. Wait for a signed receipt. Refer a duplicate to the supervisor.

The phone saves a hold for the ticket ID under this operator and event before sending the request. It stores no QR in this hold. A fresh code or reopening the scanner in the same browser profile cannot bypass the offline block. Other devices and profiles cannot see this local hold.

For a local rehearsal, run `npm run build` and `npm run test:e2e -- e2e/venue.spec.mts -g "online phone"`. The test uses a simulated phone and local HTTPS. It drops a signed reply after a successful admission and stalls a second ticket's request before it reaches the server. Check that only an explicit retry of the second ticket creates its admission.

## During a network outage

**Two disconnected lanes can both accept the same pass.** Use online check-in wherever possible. If the venue cannot accept this risk, pause entry until connectivity returns. Otherwise, direct guests to a single controlled offline lane.

1. Keep the prepared tab open on the same event. When the browser reports a lost connection, the assigned scanner disables online entry and sync. If the site cannot reach the server even though the browser appears connected, pause online admissions. Reloading the page offline may leave the scanner without its verification data. The device only knows about revocations and check-ins available at its last refresh and its own queue.
2. Capture the QR and tap **1. Offline Verify**. On success, tap **Queue Offline** before the pass expires. Wait for the saved confirmation before following the venue's provisional entry policy. Stop if storage fails.
3. Reconnect each device, confirm the staff session and select **Sync … Offline Scans** for each affected event. Sync before resuming online admissions. The scanner checks the signed ticket ID against its pending queue even if the QR has rotated. Accepted records leave the queue. Rejected or duplicate records stay on the device for supervisor review.
4. Reconcile retained records and attendance with the supervisor before retiring the device. Queues contain pass data in browser storage. Protect the device, avoid sharing profiles and keep pass values out of chat, logs and support tickets. Do not clear storage while any records need review.

### Recover a queue on a shared scanner

New pending scans are stored in IndexedDB in the current browser profile. The site, signed-in operator, event, gate and scanner mode must all match. Switching operators or gates can show an empty queue while the earlier queue is still on the device. A late reply from the previous screen cannot clear the reopened queue. Return to the original lane and sync again.

1. Keep the original browser data and profile. Reconnect, sign in as the original employee and select the original site, event and gate. An assigned scanner and the operator console have separate queues.
2. If **Recover my earlier scans for this gate** appears, check the assignment before selecting it. The scanner copies matching older assigned scans into its current storage. Wait for the pending count, then sync and verify the result with the supervisor. A renewed assignment can recover that employee’s scans for the same event and gate.
3. If a warning says earlier scans have no recorded operator, stop using that console. The scanner keeps the original data and blocks automatic import and submission. Have a supervisor compare the original entry records with signed receipts and attendance before deciding how to reconcile the lane. Use a different prepared scanner to continue admissions.

Treat the browser profile as sensitive. A person with access to device storage may still read pending pass data. Do not export raw browser storage or clear it to dismiss a warning.

## Rehearse recovery before opening

For a paid event, first [follow a test purchase through admission](DEPLOYMENT.md#purchase-through-admission) on the intended HTTPS site. Confirm one receipt and one attendance increase, including after the duplicate scan.

Use test tickets in a separate rehearsal environment. Check the initial attendance and record the device and assigned gate. Keep a supervisor present for the drill.

1. With the scanner ready, disconnect the phone from both mobile data and Wi-Fi. Verify a fresh pass and queue it. Verify it again and check for a duplicate warning. A second disconnected phone cannot see this queue.
2. Restore connectivity. If the browser closed, wait for connectivity before reopening `/staff`. Use the same device, browser profile, site address, employee account, event and gate. Sign in again if needed. Check the queue count before syncing. Private browsing, cleared site data or a different profile can make the queue unavailable.
3. Select **Sync … Offline Scans**. If the response is lost, retry the existing queue item. New scans saved with an ID can acknowledge the original entry without adding a second admission. A fresh scan of the same ticket remains a duplicate. Keep the device available until the supervisor has checked attendance.
4. Verify one additional check-in and an empty queue for the test ticket. For a separate test assignment, revoke access while the phone is offline. Reconnect and verify that the scanner closes when the server reports the revocation. Pending scans stay on the device. Secure it and refer any unresolved records to the supervisor.

A separate automated exercise has two disconnected browser profiles queue the same test pass, reconnect and sync concurrently. Only one entry is recorded. The supervisor reviews the other device’s duplicate, and both queues clear. For a rehearsal on real equipment, use a separate test event with no guests and confirm the same result before opening.

The local Chromium test simulates an hour offline and a dropped sync response, then restarts the browser with the same profile. Run `npm run build` and `npm run test:e2e -- e2e/organizer.spec.ts -g one-hour` to repeat it. Loading the app from a cold start requires connectivity.

## Close a shift

The assigned scanner reports its latest queue count on connection, queue changes and every 30 seconds while open. It sends ticket references and outcomes for rejected items. Full FairPass values stay out of device reports. Reports are grouped by assignment and browser device. A disconnected device can hold additional records.

In **Organizer studio → Gate team**, choose **Refresh**. For each outstanding device, reconnect it, open the same gate and synchronize. Select **Review conflicts**, verify the original entry with a supervisor and choose **Acknowledge rejected scans**. This records the decision in the audit trail. It clears only the matching rejected items on the next device report and never grants entry. Verify empty queues on each actual device before signing out or revoking an assignment.

## Retire scanners before moving servers

For a two-server migration drill, use the [timed physical scanner procedure](FIELD_REHEARSAL.md#run-the-nine-checks) with synthetic tickets.

An empty report can be stale. Collect every device and browser profile, including backups, and stop scanning before switching servers. No server can remotely erase a disconnected device or discover a queue that never reported.

1. Keep the original site online. Close extra tabs. On each assigned scanner, open the original gate in `/staff` and [close the shift](#close-a-shift). Wait for the final empty report. Review every outstanding conflict, including any on an earlier revoked assignment.
2. On each device choose **Retire this scanner** and confirm. This requires connectivity, a readable empty queue and an empty server report within 90 seconds. If the reply is lost, reconnect and retry. A successful retirement closes the reader and is recorded in the audit trail. When the last reported device retires, the assignment closes.
3. Refresh **Gate team** in `/organizer`. Match **Scanner retired** against each device and gate. Resolve accepted assignments without reports by checking the actual device, then opening and retiring its scanner. Revoke unused invitations if they should expire before the move. Pending invitations otherwise follow the copy.
4. Also check any administrator-operated scanners manually. They can have local queues outside staff reports. After every queue is reconciled and attendance is confirmed, sign out, close all tabs and clear the site's data on returned devices. Clearing storage early can destroy the only copy of an admission.
5. On the chosen server, invite gate staff again, sign in, download current gate data and test a sample ticket before admitting guests. Repeat these checks after rollback.

Retirement closes one device report. Access to online scans follows the staff member’s active event and gate assignments. If other devices still use that assignment, sign out on the returned scanner. Revoke the assignment to stop all devices using it.

**Emergency revocation** stops online access but leaves the browser queue intact. If it is safe to restore access, a supervisor can invite the same employee to the same event and gate. Use the original browser and device. Sync, have the supervisor review any rejected entries and retire the replacement scanner. Its final empty report also closes prior reports for that same employee, event, gate and device. A missing device or irrecoverable queue requires operator reconciliation. Leave migration paused.

Run `npm run test:e2e -- e2e/organizer.spec.ts -g retirement` after a build to rehearse duplicate handling, a lost retirement reply and closure on two simulated phones. Run `npm run test:e2e -- e2e/company-scanners.spec.ts` to queue a scan at each of two companies, retire one scanner and verify the other company can still reconcile its original queue. This runs in both directions with matching event slugs and gate labels. The [roadmap](../ROADMAP.md) tracks remaining physical device and network outage trials.
