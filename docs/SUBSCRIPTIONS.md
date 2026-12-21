# Managed hosting subscriptions

This preview lets an operator issue monthly hosting invoices and record payments received elsewhere. It never collects money, sends invoices, changes a ticket price or takes a share of ticket revenue. The [self-hosted edition](SELF_HOSTING.md) needs no subscription. Newly managed companies also start without a plan or event limit.

## Before the first invoice

Use the private operator account and the same `COMPANY_ROUTES_FILE` and `COMPANY_STATE_DIR` as [company operations](COMPANY_OPERATIONS.md). Run from the checkout after building the workspaces. Keep the state, command output and downloads outside the public website and repository. Only the operator CLI writes subscription records. Organizers and finance staff have [read-only access](ORGANIZER.md#review-hosting-invoices) to their own company.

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

## Run monthly billing

Schedule `npm run --silent company -- bill-all` daily under the operator account, with the same private environment and working directory. No scheduler is installed. To bill one company run `npm run company -- bill harbor`. Both commands issue each missing subscribed UTC month once through the current month. A late run starts each deadline at actual issuance. Check results and arrange delivery privately. A canceled plan can still have unbilled prior months.

The CLI serializes operations with the registry lock. A locked registry, failed update or unavailable account requires investigation and retry. Batch billing continues with healthy accounts and reports failed company IDs with a nonzero exit. Fix the affected storage or permissions, check `account` and rerun the batch. An existing invoice is never reissued, even when void. Review unmanaged or older entries separately.

## Reconcile a payment

Verify the company, invoice ID, currency, full amount and receipt independently. Copy the invoice UUID from `account`. Use **one** action per invoice.

| Action | Command | Effect |
| --- | --- | --- |
| Confirm receipt in full | `npm run company -- settle harbor INVOICE_UUID` | Record the payment time and mark paid |
| Withdraw an incorrect open invoice | `npm run company -- void-invoice harbor INVOICE_UUID` | Record the time and remove the unpaid balance |

Repeating the same action is safe. A conflicting action or an invoice belonging to another company is refused. Neither command moves money or processes refunds. Partial payments, credits, automatic collection and tax documents are outside this preview. Keep payment instructions, personal details and provider credentials out of plan codes, command arguments and the repository.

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

Include the account file and matching instance state in protected operator backups after changes. Ticket database backups, restores and transfers do not copy or reset the subscription. Coordinate cancellation and final billing separately when moving to self-hosting. For a lost file, stop billing writes and restore the last trusted matching account to the same project. Compare the history and invoice IDs against independent receipts before resuming. Recheck `account` and the organizer view. Never initialize a replacement plan to repair missing history.

## Local checks

After `npm run build`, `npm test` checks UTC boundaries, retries, isolated balances, role restrictions, quota races and ticket continuity. `npm run test:e2e` checks the organizer interface with simulated hosting data. The Docker checks `npm run test:company` and `npm run test:setup` exercise real local stacks, upgrades, simulated callbacks, invoice settlement, backups and migration. None requires a live billing account.
