# Organizer studio and staff access

The organizer studio works on standalone deployments and [shared web installations](COMPANIES.md). Company administrators manage their own site and delegate work to colleagues. Scanner access is assigned by event and gate.

## Try the local demo

1. Complete the [quickstart](../README.md#quickstart-zero-docker-local-development) using the isolated, seeded sandbox.
2. Open [Organizer studio](http://localhost:3000/organizer), select **Use demo organizer**, request a code and enter the test code shown on screen. The local demo never sends mail. Use fictional addresses only.
3. Select **Get started** to [publish a free event](#publish-your-first-free-event), **Site editor** to customize the website or **Gate team** to manage entrances.
4. Try the staff flow in a separate browser profile at [Staff sign-in](http://localhost:3000/staff). Each profile has its own session. The sandbox shares its database across profiles. Resetting the sandbox removes edits, images, assignments and reports.

## Publish your first free event

Sign in as a company administrator at `/organizer` and choose **Get started**. On a new site without a website name or events, the guide opens automatically. You can also open **Site editor → Templates** to try a different design.

| Template | Artwork and type | First section below the banner |
| --- | --- | --- |
| Live music | Indigo and coral waveform with system type | Events |
| Performing arts | Burgundy and gold arches with serif type | Trust information |
| Community | Yellow and teal hills with rounded type | Events |

1. Select a template, enter the website name and choose **Open in site editor**. Review the banner, text and colors in both previews. **Undo** reverses the change before saving. To reuse your site, select **Keep current design**. Entering a new name with that option changes only the name.
2. The guide shows one primary action at a time. Choose **Save draft** for a private preview. Review the changes, then choose **Publish** and **Confirm publish** to update the public site. Select **Continue to event**. Keeping the live design unchanged skips this step. Import, export and rollback remain available in **Site editor**.
3. If the guide reports hidden events, return to **Site editor → Features & region**. Enable **Marketplace** and **Lottery**, save and publish the changes, then continue. Both features are needed for a new lottery to appear on the homepage. If Lottery is disabled and Marketplace and Wallet are enabled, the guide also offers **First come, first served**.
4. Enter the event name, city, venue and capacity. Select the venue’s **Event time zone** and enter the local start time there. The guide suggests a website slug based on the name and known event addresses. Edit it if needed. A custom slug stays fixed when you rename the event. **Use suggested address** restores automatic suggestions.
5. Choose the policy and check any required [identity services](IDENTITY.md). Email-only entry requires an explicit choice where available. **Ticket options** lets you change the ticket tier and currency. Admission is free. **Publish event** immediately opens registration or direct sales according to **Ticket sales**. Rolling back the website leaves the event in place.
6. Select **View live site** to see the homepage in a new tab. To check what visitors see, open the homepage in a signed-out browser.
7. Invite staff now or later from **Gate team**. Check the selected event, enter the staff member’s dedicated work address and gate ID, then choose **Create invitation**. Share the **Staff sign-in link** privately. The system sends no invitation email. The staff member signs in at `/staff` and accepts within 48 hours. [Rehearse a scan](VENUE_SCANNING.md) before opening the gate.

To resume, open **Get started**. A saved design draft reopens in the editor. After event publication, reloading the same tab can return you to the invitation step. The guide stores only the public event ID in tab storage. If the event is already live, choose **Use an existing event** or open **Gate team** to avoid creating a duplicate.

## Choose how to sell tickets

When creating an event, use **Ticket sales** to choose the allocation method. Existing events retain **Lottery**. Choose **First come, first served** for direct sales with Marketplace and Wallet enabled. The choice applies to the whole event.

**Event time zone** starts with your device’s zone. Change it to the venue’s zone before publishing and check the preview with its UTC offset. For a Hong Kong event, select `Asia/Hong_Kong` even if you are publishing from another country. If the clocks move forward and skip the selected time, choose another start. If they move back and repeat it, select the intended offset. Event dates, tickets and deadlines follow the saved venue zone. Older events without a stored zone use UTC.

Share `/events/<slug>` on the company's web origin. The event manager can open the link from **Company events**. Fans review the price, quantity, availability and identity requirement before confirming. Free direct tickets are issued immediately. Paid direct orders use hosted checkout. A reservation lasts up to ten minutes and always ends by showtime. A buyer can hold one pending purchase per event and buy again within the event’s ownership limit. The event form creates one tier. The event API accepts multiple tiers.

Sold-out paid tiers offer the one-ticket resale waitlist once all seats have been issued. A temporary hold does not open that queue. Free direct tickets cannot be resold. See [payment recovery](DEPLOYMENT.md#recover-an-interrupted-checkout) for pending or late confirmations.

### Sales deadlines

Publish a future start time. New direct purchases, lottery registration, draws and new claims close at the exact start of the event. Allow time for winners to claim before then. A fan who leaves the review screen open will see the action disabled at the cutoff. The server checks the deadline independently.

The exchange uses its own opening and closing times. Fans can join an eligible waitlist before resale opens. Listings and matches require an open exchange. A manual offer lasts at most 15 minutes and ends no later than the exchange cutoff. For example, a 19:00 start with a 30-minute resale window after kickoff allows an offer at 19:25 to last only until 19:30. At 19:30 the fan can no longer start payment.

If a browser or payment provider was slow, check **Finance → Payment activity** before asking anyone to pay again. The worker requests expiry of outstanding lottery checkout sessions and checks the resulting payment status. A verified payment can still be reconciled after the cutoff. Direct sales retain their existing late-payment refund rules.

For paid events, complete the [payment rehearsal](DEPLOYMENT.md#purchase-through-admission) first. Administrators can then use **Gate team → Create an event**. Event managers can use **Company events**.

For a usability trial, follow [the first-event timing guide](ORGANIZER_TRIAL.md). It provides a disposable site and test inbox for a first-time organizer.

## Delegate company access

Sign in as the company administrator at `/organizer`. Select **Team access**, enter a dedicated work email, choose a role and select **Add member**. Verify the address before saving. Access takes effect immediately. Share the **Organizer sign-in link** privately. The link contains no credentials. The colleague requests their own code at that address. Adding a member sends no invitation email.

| Role | Workspace and permissions |
| --- | --- |
| Company administrator | All company tools, including **Team access**, site publication, rollback, issuer integration settings and gate administration. Provision this role through private deployment settings. |
| Website designer | **Site editor** to upload artwork, preview changes and save the shared private draft. An administrator reviews and publishes it. |
| Event manager | **Company events** to list shows and create a live event with its ticket tier and policy. A new event appears immediately. The administrator retains lottery draws and issuer webhook configuration. |
| Gate supervisor | **Gate team** to invite staff, revoke assignments, view device reports and review conflicts across this company. A separate gate assignment and work address are required to scan. |
| Finance | **Finance** to view paid order counts, gross charges before refunds, pending settlements and disputed settlements for each event in its own currency. View [payment activity](#review-payment-activity) and check history with read-only access. Buyer details and provider identifiers stay private. |
| Gate staff | `/staff` to accept invitations and scan at assigned entrances. Use **Gate team** to manage these assignments. |

Each delegated address holds one role per company. An existing customer, administrator or scanner address cannot be converted into a delegate. The same address can have a different role on another company’s site. Use a separate browser profile to try another role on the same site. In the sandbox, use fictional addresses only.

To change a role, open **Team access → Edit access**, select the new role or **Remove access**, then **Confirm change**. Changes invalidate sessions, pending codes and registered passkeys for that member. Removed members stay listed for reactivation. Select **Refresh** if another administrator edited the same record. The company audit log records the administrator and member IDs, previous and new roles, and revision. Removing a supervisor leaves existing gate assignments in place. Revoke those separately if needed.

## Export company data

Use **Export JSON** on the intended company's hostname. Both downloads require an online check that the same account and role are still signed in. If access changes, sign in again. If the connection fails, keep the tab open and retry. Files already saved remain on the device. Store them privately.

| Download | Who can export | Contents |
| --- | --- | --- |
| **Site editor** · `site.local.json` | Company administrator or website designer | The current valid settings, including unsaved edits, text, styling and image paths. Uploaded image files and draft history stay on the server. |
| **Hosting** · `hosting-YYYY-MM.json` | Company administrator or finance staff on a subscribed site | The latest plan, UTC usage, renewal terms and invoice history. The filename uses the current billing month. Card details, payment consent and ticket revenue are excluded. |

Ticket sales, payment activity and gate reports are available to their authorized roles on screen. The studio does not offer sales, attendance or customer-list downloads.

## Review hosting invoices

On a [subscribed managed site](SUBSCRIPTIONS.md), organizers and finance staff can open **Hosting**. It shows the monthly price, events created this UTC month, upcoming plan or cancellation, and invoice amounts, deadlines and status. Choose **Export JSON** to save a private copy. Use **Refresh** after the hosting operator records a payment. If you receive an invoice by email, compare its ID, amount and currency with **Hosting** before arranging payment. For a correction, give the operator the invoice ID through your usual private channel.

Overdue invoices, effective cancellation or a full allowance pause new event creation. Existing tickets, scanning, sync and payment callbacks continue. Use **Finance** for ticket revenue. Self-hosted sites have no hosting plan or subscription limit.

### Try automatic hosting payments

These controls appear only for an administrator on a [private test company](HOSTING_COLLECTION.md#rehearse-with-an-organizer). Use test cards only. Choose **Set up with Stripe**, return to **Hosting**, check the monthly amount and start month, then approve. The first payment can run immediately. **Update card** requires a fresh approval. **Turn off automatic payments** stops new charges and leaves the plan and any payment in progress unchanged.

After a decline, update the card and choose **Retry payment**. For a bank challenge, choose **Authenticate with Stripe**, finish with the original method and select **Check payment status** back in Hosting. **Request refund** sends a full refund request for operator review. If a dispute appears, contact the operator. Automatic payments stay off until the dispute is resolved and you approve again.

## Review payment activity

Before selling paid tickets, [rehearse one purchase through admission](DEPLOYMENT.md#purchase-through-admission). Use an actual test order for the Finance check. The automated provider probes create no customer orders.

If a buyer reports an interrupted payment, [check the recovery steps](DEPLOYMENT.md#recover-an-interrupted-payment) before asking them to pay again. A non-hosted exchange with an uncertain result stays visible under **Unresolved** while the seat remains reserved. Its row has no manual recheck button. After automatic recovery the row leaves this list. Confirm the replacement ticket and payment in the event records.

Open **Organizer studio → Finance**. The activity list covers this company's paid direct purchases, hosted lottery purchases, resale checkouts, Auto-Buy and native Stripe seller refunds. Event totals remain below the list. A setup amount is the customer's Auto-Buy limit. Only paid orders count toward gross charges.

1. Start with **Unresolved**. **Issuance failed** isolates verified payments that could not produce a ticket. **Open refunds** includes pending, disputed and flagged refunds. These two filters are subsets of the unresolved count. **All activity** also includes completed attempts and future scheduled refunds.
2. Search by event name or part of the local reference. Expand a row for its full reference and up to five recent administrator checks. Use **Refresh** to reload activity and totals. Amounts use each event's currency.
3. For **Paid · issuance failed**, investigate the allocation or exchange reservation before retrying. An administrator can choose **Recheck status** to read the existing provider record and finish issuance. A recheck cannot start, confirm or cancel a charge, create a refund, or activate Auto-Buy. Finance staff can review results and send an administrator the local reference.
4. For a refund marked **Needs review**, recheck the existing refund if available. If the provider reference is missing, follow [refund recovery](DEPLOYMENT.md#stripe-exchange-and-refund-recovery). A dispute hold blocks rechecks. Leave a missing checkout binding or pending Auto-Buy setup to the customer, signed callbacks or the recovery worker.
5. After a successful recovery, find the record under **All activity**. Check history shows the time, operator ID, outcome and change in status. **Started** without a result can indicate an interrupted check. Refresh the record before retrying. **Recheck failed** leaves the item available for investigation.

The list retains each paid direct checkout attempt and shows the current checkout attempt for each lottery entry. If a buyer starts again after expiry or failure, the new attempt replaces the old one in the list. The database retains prior operator checks in `payment_rechecks` independently of the attempt. Avoid sharing financial activity outside the company.

## Choose your workspace language

Choose English, Traditional Chinese, French, German or Japanese in the header on `/organizer` or `/staff`. The workspace starts in the published site language and remembers the employee’s selection in that browser profile when storage is available. Both workspaces share the preference. An employee can change it during a shift without losing the queue.

To change what customers see, set **Language** in the site editor, check the preview and publish. Workspace language changes leave the preview and public website alone. Supply event names, ticket tiers and custom site copy in the languages your audience needs.

## Customize and publish

- Start from the current website or import a public JSON file. **Use defaults** restores the deployment configuration in the editor. The [configuration guide](CUSTOMIZATION.md) explains paths, enabled features and importable fields.
- Choose a theme, change the logo or upload a banner. Uploads accept JPEG, PNG and WebP up to 1 MiB each. They are stored in the database. Administrators and designers can read unpublished images. A published logo or banner becomes public. Use artwork intended for public display. Replacing the image does not recall previously downloaded copies.
- Drag the homepage sections or use their up and down arrows. Edit the navigation, footer and region. Switching off **Venue Ops on public site** hides its public controls. Staff still have their dedicated sign-in page. Currency defaults apply to newly created events when no explicit currency is chosen.
- Review both desktop and mobile layouts. The preview is read-only. **Save draft** keeps one private draft shared by the company’s administrators and designers. If a designer just saved changes, reload the editor before reviewing the draft. Unsaved edits belong to the current tab.
- Choose **Publish** and confirm the affected settings. Visitors receive the published configuration on their next page load. This includes the event catalog and widgets. **Roll back** restores the previous publication once. Rolling back the first publication restores the deployment defaults. Event data, assignments and check-ins stay unchanged.
- If another organizer saved first, export your edits and reload before reconciling changes. JSON exports contain image paths. Copy or re-upload artwork when moving to another installation. Retain database backups for longer history and uploaded files.

## Set up a gate

1. As an administrator or gate supervisor, open **Gate team** and select an existing event. Administrators can also choose **Create an event** here. Event managers create events under **Company events**. The quick form creates one ticket tier, using the device's local time zone and the selected currency. Confirm the event details and policy preset before choosing **Publish event**. The event starts with an open lottery. Website rollback does not remove events.
2. Enter the employee's dedicated work email, choose the event, enter a gate ID such as `NORTH-03` and select **Create invitation**. A fan or organizer address cannot be promoted into a gate credential. Create additional invitations for additional gates.
3. Share the **Staff sign-in link** privately. Creating an invitation records the assignment. The organizer sends the link. The link has no credentials. The employee signs in using their invited address, accepts within 48 hours and opens their assigned scanner.
4. Follow the [gate checklist](VENUE_SCANNING.md). **Refresh** shows the latest device reports. Unreported or disconnected devices can have additional scans. Check each physical device before closing.
5. After a shift, sync the queues and review rejected scans before revoking access. **Revoke** ends the specific invitation or assignment. Other gates remain available. An offline device can hold older verification data until it reconnects. If access was revoked with scans outstanding, secure the device for supervisor reconciliation.

Before moving servers, [retire every scanner](VENUE_SCANNING.md#retire-scanners-before-moving-servers) while the original site is online. Check **Scanner retired** for each assigned device. A zero queue count alone is insufficient.

## Customer access

Customers use **Account** on your site to request a six-digit code and verify their inbox. First-time verification creates a fan account. Keep staff addresses separate. Customers who only verify an inbox have the `EMAIL_ONLY` level. They cannot enter a lottery, join a waitlist or accept a transfer requiring SMS or government ID verification.

A buyer who loses verification can be skipped during matching. Auto-Buy stops retrying unconfirmed payments. If payment already succeeded, review the order in **Finance**. Confirm the customer's verification with the chosen provider before rechecking issuance. Do not ask the customer to pay twice.

When creating an event, presets requiring SMS show an unchecked **Allow entry with email verification alone** option. Select it only if your event permits email-only verification. One mailbox per account cannot enforce one ticket allocation per person. Government ID presets keep the stricter requirement. To offer stronger checks, configure [hosted verification](IDENTITY.md) for this company before opening registration. Customers can start verification from **Account** or during ticket review. Ask them to complete the provider’s steps and select **Check status**. If the provider link is lost, they can return to **Account** and choose **Start over**.

## Configure a real deployment

For a new free-event site on one server, follow the [guided setup and first sign-in](SELF_HOSTING.md). It provisions the initial organizer and configures the delivery relay from private inputs.

Use HTTPS and private, persistent PostgreSQL storage. Keep sandbox mode and demo seeding disabled. Follow the [deployment checklist](DEPLOYMENT.md#production-go-live-checklist). Deploy the web service and API together. Startup adds `access_revision` to identities, sessions and sign-in challenges with a default of zero for existing records. Upgrade all API replicas before assigning roles. Startup also creates missing tables and adds the OTP attempt column and optional `offline_scan_id` and `operator_id` columns on `gate_checkins`. Back up the database before upgrading. Existing staff accounts need assignments before online entry. Sync old queues before upgrading. Scans queued without an ID still follow the original duplicate review process.

Set these private runtime values for the API in your hosting environment or [cloud secret manager](MULTICLOUD.md#private-configuration). Keep all of them out of `SITE_CONFIG_JSON`, public environment variables and version control.

| Variable | Purpose |
| --- | --- |
| `ORGANIZER_EMAIL` | Creates the initial organizer account at startup. Use a dedicated work address. An existing account with another role cannot be promoted. Removing the setting does not revoke the account. |
| `OTP_DELIVERY_URL` | HTTPS endpoint of the operator's transactional email relay, without query parameters or embedded credentials. |
| `OTP_DELIVERY_TOKEN` | Bearer credential used by the API to authenticate to that relay. |

The API posts a JSON object containing `email`, `code` and `expiresAt` to the relay. It requires a successful HTTP response within eight seconds and refuses redirects. The relay must deliver the code to the requested inbox without retaining codes in logs. A code expires after ten minutes, permits five verification attempts and can be redeemed once. Failed delivery invalidates the challenge. Production with sandbox mode disabled never returns a test code.

Prefer the built-in web proxy for same-origin sessions and uploaded images. If a browser addresses the API directly, set `WEB_ORIGIN` to the exact trusted web origin on the API. Ensure the reverse proxy preserves the front-end Host header. The site configuration falls back to `SITE_CONFIG_JSON` if the API is unavailable.

## Verify email sign-in

Run `npm run build` followed by `npm run test:signin` with an OpenSSL executable supporting `req -addext` on the path. The check starts temporary HTTPS listeners on loopback, including a simulated verification provider. It exercises production sign-in with an in-memory database and a simulated mail relay. It verifies customer enrollment, administrator access, all four delegated roles, gate staff access, secure session cookies, sign-out, single-use codes, rejected requests from another origin, delivery errors and redirects. It creates its own temporary certificate and credentials. No real inbox, cloud account or application secrets are needed.

For employees, [verify separate staff inboxes](DEPLOYMENT.md#verify-separate-staff-inboxes) with an administrator and the selected staff. The full exercise covers six independent inboxes and requires no payment account. For customers, follow the [opt-in inbox check](DEPLOYMENT.md#provider-sandbox-checks) with a dedicated customer address. For a disposable paid pilot with Resend, use the [seven-role rehearsal](DEPLOYMENT.md#rehearse-resend-delivery-for-seven-roles).

Before a public rollout, use the intended HTTPS origin with an authorized test inbox for each role. Check delivery time, redeem the code once, confirm the assigned role and sign out. In a staging environment, simulate provider failure and verify that the browser receives no code or provider details. Restore the relay and request a fresh code. Keep addresses, credentials and codes out of logs and issue reports.

Follow the [scanner check](VENUE_SCANNING.md#check-the-scanner-before-a-shift) and outage rehearsal on the physical devices that will be used at the venue.
