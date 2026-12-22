# Managed hosting subscriptions

An operator can issue monthly hosting invoices, send them through an optional HTTPS mail relay and match payments received elsewhere. Real invoices use manual settlement. Operators can [rehearse automatic collection](HOSTING_COLLECTION.md) on a disposable company in a separate Stripe sandbox. Hosting never changes ticket prices or takes a share of ticket revenue. The [self-hosted edition](SELF_HOSTING.md) needs no subscription. Newly managed companies also start without a plan or event limit.

## Before the first invoice

Use the private operator account and the same `COMPANY_ROUTES_FILE` and `COMPANY_STATE_DIR` as [company operations](COMPANY_OPERATIONS.md). Run from the checkout after building the workspaces. Keep the state, command output and downloads outside the public website and repository. Only the operator changes plan terms. Organizers and finance staff have [read-only access](ORGANIZER.md#review-hosting-invoices) on the shared website. In a [private sandbox rehearsal](HOSTING_COLLECTION.md#rehearse-with-an-organizer), administrators can also approve or withdraw payments, update cards, complete authentication and request a test refund.

```sh
npm run --silent company -- accounts
npm run --silent company -- account harbor
```

Replace `harbor` with the company ID. `accounts` lists route status separately from subscription status, plan and renewal codes, overdue invoice count and unpaid amounts in minor units grouped by currency. `account` returns one company's current and next plan, change history and invoices as JSON. `unmanaged` means the registry has no matching company directory. Confirm the state root and inventory before billing. A manually registered API has no managed subscription commands.

**Older stacks** show `upgrade_required`. Schedule an upgrade outside sales and entry, back up the ticket database and operator state, and build the updated shared website. For a registered, initialized stack on a pending or already suspended route, run `npm run company -- enable-hosting harbor` once. This rebuilds the company API against retained storage and adds the read-only mount. It leaves the account unsubscribed. An active route requires a planned maintenance window. Follow [company operations](COMPANY_OPERATIONS.md) for suspension, private checks and verified reopening. Suspension blocks all public traffic including callbacks. Never suspend a route to collect an invoice.

## Set the terms

Agree a price, monthly allowance and payment deadline with the organizer first. The command takes `ID CODE CURRENCY PRICE_MINOR MONTHLY_EVENTS TERMS_DAYS`. Use a generic plan code beginning with a lowercase letter, up to 24 lowercase letters, digits or hyphens. Both the price and event allowance must be positive integers. Use hundredths for USD, GBP, EUR and AUD, or whole units for JPY and TWD. Terms run from 0 to 365 days. Zero makes a new invoice immediately overdue.

The example below bills USD 19 for the current UTC calendar month, allows four events and gives seven days to pay. It is illustrative. No default price is configured.

```sh
npm run company -- subscribe harbor community USD 1900 4 7
npm run company -- account harbor
```

- **Subscribe** starts immediately and issues the full first month, even mid-month. There is no proration. Events already created this month count. A second subscription while active is rejected.
- **Change** with `npm run company -- change-plan harbor venue USD 3500 10 14` to set next month's terms. Previously issued invoices keep their original amounts, currencies and deadlines.
- **Cancel** with `npm run company -- cancel-plan harbor` to stop renewal from the first of next month. The last scheduled change for that month wins. To undo a scheduled cancellation before it takes effect, use `change-plan`. Once canceled, use `subscribe` to restart. Months without service are skipped. Open debt survives a plan change, cancellation or restart.

## Choose how to run billing

Use one schedule per company. The private CLI uses the same registry and state root as company operations.

| Command after `npm run --silent company --` | Who is included | What it does |
| --- | --- | --- |
| `bill harbor` | One company | Issue missing months without sending mail |
| `bill-all` | All managed subscriptions, including manual accounts | Issue missing months without sending mail |
| `billing-run` | Companies with private delivery settings or an approved sandbox plan | Issue missing months, check sandbox payments and hand outstanding manual invoices to the configured relay |
| `deliver harbor` | One configured company | Retry outstanding invoices without issuing any months |

The commands catch up each subscribed UTC month through the current month once. A late run starts each deadline at actual issuance. A canceled plan can still have unbilled prior months. Old paid or void invoices stay closed. Review unmanaged and older stacks separately.

The [collection pilot](HOSTING_COLLECTION.md#practice-the-operator-commands) is restricted to pending test sites. It skips older balances and invoices already accepted by the relay. While collection controls an invoice, both delivery commands withhold manual payment instructions. Disabling collection still allows checks for unresolved payments.

**Existing operators** can keep manual billing. Before enabling delivery, review all outstanding invoices. The first run sends all open or overdue manual invoices without recorded relay acceptance, including those issued before the upgrade. Check for previously sent mail outside the system. Use a relay that can recognize prior invoice IDs or finish reconciliation before opting in.

## Configure invoice delivery

Verify the destination with the organizer privately. Create `billing-delivery.private.json` in the company's 0700 operator directory, alongside `instance.private.json`. Use a regular file with mode 0600. Only the following four JSON fields are accepted.

| Field | Required value |
| --- | --- |
| `company` | This company's registry ID |
| `recipient` | One verified billing inbox |
| `url` | The dedicated HTTPS invoice relay endpoint, without credentials, query or fragment |
| `token` | The relay's private bearer credential, 16–1,024 printable ASCII characters without spaces |

Use a dedicated billing relay. Never reuse sign-in codes, ticket payment credentials or the customer OTP endpoint. Keep these settings, payment records and command output off the web mount and out of source control. Removing the file opts out of future scheduled runs. It does not cancel the plan. Continue manual billing or use `cancel-plan`.

### Relay contract

Each HTTPS POST has bearer authorization, JSON content and an `Idempotency-Key` equal to the invoice UUID. The payload contains `to`, `company`, `subject`, `text` and an `invoice` object with `id`, `period`, `code`, `amountMinor`, `currency`, `monthlyEvents`, `issuedAt` and `dueAt`. Times are UTC epoch milliseconds. The English text directs the recipient to the organizer studio. The relay gets no sign-in links, customer records or ticket sales.

The relay must durably deduplicate by invoice ID and return a 2xx response only after accepting the message. Return success for an identical retry without sending a second message. Keep that deduplication record through recovery. Redirects, timeouts after eight seconds and other HTTP responses leave the invoice pending. A lost response can cause the same request to arrive again. `relayAcceptedAt` in `account` records the handoff. Verify actual delivery and bounces at the relay. Acknowledgement never settles an invoice.

## Schedule the operator command

The repository includes an optional Linux [user service](../deploy/systemd/fairfirst-billing.service) and [timer](../deploy/systemd/fairfirst-billing.timer). They run `billing-run` at 00:10 UTC daily and catch up after downtime. Neither is enabled by installation. On other hosts, use the same command in a scheduler under the private operator account.

1. Run `npm ci` and `npm run build` in the checkout. Confirm the service's `WorkingDirectory` and absolute Node.js 22+ executable on this host. Adjust the installed copy if needed.
2. Put only `COMPANY_ROUTES_FILE` and `COMPANY_STATE_DIR` in `~/.config/fairfirst/operator.env` as absolute paths, one `KEY=value` per line. Protect it with mode 0600. Ensure the user service manager stays available when signed out.
3. Run the [disposable timer rehearsal](#billing-timer-rehearsal). Review every company's opt-in and open invoices. Enabling the timer can trigger a catch-up run immediately. For an approved installation, use the following steps from the project root.

```sh
mkdir -p ~/.config/systemd/user
cp deploy/systemd/fairfirst-billing.service deploy/systemd/fairfirst-billing.timer ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now fairfirst-billing.timer
systemctl --user list-timers fairfirst-billing.timer
journalctl --user -u fairfirst-billing.service
```

Stop future runs with `systemctl --user disable --now fairfirst-billing.timer`. Wait for any active service to finish before recovery. A stopped timer does not stop a subscription.

**If a run fails**, inspect the reported companies with `account ID` and verify private settings, permissions, account storage and relay health. The run continues with other companies and exits nonzero. Correct the fault and rerun `billing-run`. To retry only delivery, use `deliver ID`. The billing lock excludes overlapping senders, and short registry locks protect updates. A relay call does not hold the registry lock. If a process was interrupted, confirm no writer is running before clearing a stale `.billing.lock` or `.lock` beside the registry. Review each `skipped` company against the expected inventory.

## Reconcile a payment

Verify receipt in full against a trusted, independent payment record. Copy the invoice UUID from `account`. Use **one** action per invoice. For a provider-managed test invoice, first [sync and release it](HOSTING_COLLECTION.md#recover-a-payment). Only proceed if the invoice remains open and shows `released`.

For a checked match, place one independently obtained payment in `receipt.private.json` beside the private instance state, mode 0600. Use exactly `company`, `invoiceId`, `currency`, integer `amountMinor` and `reference`. The reference must be a stable, unique payment identifier across this operator's companies, beginning with a letter or digit, up to 128 letters, digits, dots, underscores, colons or hyphens. Do not include personal data, account numbers or provider credentials. These checks compare the supplied record. The CLI cannot verify its origin or the actual transfer.

Run `npm run company -- reconcile harbor INVOICE_UUID`. The invoice must be open and every value must match. An exact retry for the same receipt is safe. A conflicting reference, a reused receipt or an incorrect amount leaves the invoice unchanged. Check `receiptMatched` and `resolvedAt`, then archive the original receipt privately. The operator store keeps a fingerprint and its invoice binding. To record a verified payment manually without importing a receipt, use `settle`.

| Action | Command | Effect |
| --- | --- | --- |
| Confirm receipt in full | `npm run company -- settle harbor INVOICE_UUID` | Record the payment time and mark paid |
| Withdraw an incorrect open invoice | `npm run company -- void-invoice harbor INVOICE_UUID` | Record the time and remove the unpaid balance |

Repeating the same action is safe. A conflicting action or an invoice belonging to another company is refused. These commands never move money or process refunds. Partial payments, credits, live automatic collection and tax documents are outside this preview. Keep payment instructions, personal details and provider credentials out of plan codes, command arguments and the repository.

## What happens at the limit

Each API counts event records created in the selected company database between consecutive UTC month boundaries. Event date, currency, attendance, ticket count and ticket revenue do not affect the limit. Event creation, tiers and audit history use one transaction so simultaneous requests cannot both take the last slot. A database switch changes the events being counted.

| Condition | New events | Existing operations |
| --- | --- | --- |
| No subscription | Unlimited | Available |
| Active with allowance remaining | Available | Available |
| Monthly limit reached | Wait for the next UTC month | Available |
| Any open invoice at or past its deadline | Paused until all overdue invoices are settled or void | Available |
| Cancellation effective | Paused until resubscription and clearance of overdue balances | Available |
| Missing, invalid or mismatched managed account file | Unavailable until repaired | Available |

Billing never suspends or resumes a route. Existing operations include sign-in, ticket access and sales for existing events, gate entry, offline synchronization, payment callbacks, finance exports and backups. A separate explicit operator suspension closes public access. Reopening still requires normal verification. After any change, refresh **Hosting** to see the current result.

## Storage and recovery

The operator stores `hosting/account.json` in each company's private state directory. The account is bound to both the company ID and the local Compose project. Only that company's API receives its `hosting` directory read-only. The directory and account file are readable by the container user (0755 and 0644), so keep **both parent directories at 0700**. Keep this directory dedicated to the account. Never place it under the shared web mount. Changes use atomic replacement and take effect without restarting the API.

### Back up the operator records

Every billing change writes a private snapshot before publishing the updated company file. Run `npm run company -- billing-backup harbor` to initialize an older account or verify the current snapshot. It returns a revision. The matching `billing-REVISION.private.json` contains the company ledger, relay acknowledgements and receipt fingerprints. `billing-head.private.json` selects the current revision. For a sandbox company, the private snapshot also includes the approved plan, provider identifiers and payment attempts. Delivery credentials, signing secrets, API keys and the inbox stay outside both files.

Keep consistent protected copies of these files, the matching instance state and the state root's `receipt-*.private.json` reservations in independent backup storage. Pause writers during the copy. Back up relay settings through your private configuration process. The local snapshots share a disk with the instance. Budget space for one full snapshot per change and manage retention after validating off-host copies. Retain the current revision. A checksum detects a corrupted copy. Restore only from a trusted source.

For complete [operator host recovery](DISASTER_RECOVERY.md), capture the ledger, its current revision, private delivery settings, all receipt reservations and ticket data in the same maintenance window. The host recovery command checks their consistency before initializing replacement storage. Reconcile newer provider and relay activity independently.

Ticket database backups, restores and transfers do not copy or reset subscriptions. Coordinate cancellation and final billing separately when moving to self-hosting.

### Recover a lost account file

1. Pause the billing schedule and writers. Leave the site running. Check the company and project, current revision, independent receipts and relay log. Preserve any damaged file privately before moving it out of the API mount.
2. For a missing `hosting/account.json`, run `npm run company -- billing-restore harbor`. Only the selected, intact snapshot bound to that company and project can be published. The command refuses to overwrite any existing file or symlink. It creates no invoices, sends no mail and never changes site routing.
3. Compare `account harbor` with independent records, including invoice IDs, amounts, settlements, scheduled changes and relay acceptance times. Refresh **Hosting** and verify normal venue access. Resume the scheduler after reconciliation.
4. If the pointer or snapshot is lost, damaged or inconsistent, recover the trusted matching operator files and receipt reservations before retrying. An old backup may omit newer receipts or deliveries. Keep billing paused until those records agree. Do not start a replacement plan or manually edit the pointer to select an earlier revision.

## Local checks

With Node.js 22+ and OpenSSL, run from the checkout after `npm ci`.

```sh
npm run build
npm run trial:billing
```

The trial uses temporary operator state, synthetic receipts, a loopback HTTPS relay and an in-memory PGlite venue. It catches up two missed months, drops the first acknowledgement, checks three unique notices across four requests, rejects a short payment and receipt reuse, matches two receipts, voids one invoice and cancels renewal. It removes the company account file and local snapshot during gate entry, restores from a separate temporary backup directory and verifies that a replay cannot admit the ticket twice. Both directories are on one machine. Success reports `local-https` and counts. It contacts no outside inbox, installs no timer and collects no money.

`npm test` covers failed deliveries, concurrent settlement, cancellation, receipt isolation and damaged backups. `npm run test:company` and `npm run test:setup` exercise disposable Docker stacks, including loss and restore through the shared website. `npm run test:e2e` checks the organizer interface with simulated hosting data.

### Billing timer rehearsal

Run `npm run trial:billing-timer` after building. The rehearsal reads the shipped service and timer, prepares an isolated home, writes a temporary mode-0600 operator file and runs the service command against the local billing fixture. It never enables a timer, contacts an outside inbox or uses the host's operator configuration.

- On Linux, install [`systemd-analyze`](https://man7.org/linux/man-pages/man1/systemd-analyze.1.html) with user-unit verification and calendar support. The check uses `verify` and evaluates the 00:10 UTC schedule across leap day and the following month boundary. A system manager need not be running. The result reports `systemd-analyze`.
- Other platforms report `portable`. They check the shipped directives, including the calendar, catch-up setting and private paths, and exercise the same billing command. The result reports `adjusted` if the temporary service uses the current Node executable in place of `/usr/bin/node`.
- A network-isolated Linux run with systemd 252 used the packaged Node path. Six starts covered a lost reply, an overlapping run refused by the billing lock, a successful retry, unavailable storage, restoration and delivery opt-out. Four HTTPS requests produced three unique notices. No repeat invoice, notice or admission was observed.

The rehearsal directly invokes the service command. Before enabling a real company, verify that the operator's user manager fires the installed [timer](https://man7.org/linux/man-pages/man5/systemd.timer.5.html) while signed out. In an isolated staging account, compare the scheduled time, service exit status, ledger entries and relay deduplication records with the approved test inbox. Rehearse a missed run and an independent protected backup restore. Keep the schedule paused if any record differs.
