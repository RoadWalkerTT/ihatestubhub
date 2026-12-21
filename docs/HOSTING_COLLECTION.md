# Automatic hosting collection in a sandbox

**Test payments only.** Manual billing remains the default. This pilot works only with a synthetic managed company on a pending route ending in `.sandbox.invalid`. It has no live mode, organizer card form or route to ticket proceeds. Self-hosted sites need no configuration.

The [hosting ledger](SUBSCRIPTIONS.md) still sets the price, allowance and UTC billing month. The operator's `billing-run` can collect the current invoice through Stripe Billing. There is no second renewal schedule at Stripe.

## Run locally

From the checkout with Node.js 22 or newer, run `npm ci` and `npm run build` once. Then run the rehearsal.

```sh
npm run trial:collection
```

The trial uses temporary operator files, the Stripe SDK with a simulated transport and a signed webhook on a random loopback port. It ignores provider credentials. It checks a tampered callback, a premature paid event, duplicate success, delayed failure, a declined renewal, explicit retry and cancellation. No account, card, inbox, Docker stack or outside connection is needed. `npm test` also covers lost requests and replies, backup recovery, changed terms, manual payment conflicts and mismatched payment evidence.

## Verify a separate Stripe sandbox

This optional check writes test records to an external [Stripe sandbox](https://docs.stripe.com/sandboxes). Use a dedicated hosting sandbox and a Stripe CLI session authenticated to that sandbox. Confirm its account ID independently. Keep it separate from every organizer account and the ticket checkout pilot. The command can detect mismatched credentials and exact key reuse in its own environment. It cannot discover other accounts or keys held elsewhere.

A [temporary claimable sandbox](https://stripe.dev/blog/claimable-sandboxes-frictionless-stripe-accounts-for-agents) also works. Use a fresh private CLI profile outside the repository. Review `stripe sandbox create --help` first. Use only an approved email for creation and avoid importing personal Git settings. Protect the profile and the claim link like credentials. Use the same profile when forwarding events. The hosting preflight checks the account ID and [retrieves the Stripe test payment method](https://docs.stripe.com/api/payment_methods/retrieve) to verify test mode without reading the balance.

1. In a private terminal, start [webhook forwarding](https://docs.stripe.com/webhooks) for the hosting sandbox. Keep the terminal open. Never forward these events to the ticket API.

   ```sh
   stripe listen --events-from @self --events invoice.paid,invoice.payment_failed,invoice.payment_action_required,invoice.voided --forward-to http://127.0.0.1:4525/webhooks/hosting-stripe
   ```

2. In a second private terminal, inject these variables through your secret manager. Keep the values out of command arguments, company settings, logs, chat and source control.

   | Operator variable | Source |
   | --- | --- |
   | `HOSTING_STRIPE_ACCOUNT_ID` | Expected account ID of the separate sandbox |
   | `HOSTING_STRIPE_TEST_KEY` | Dedicated sandbox secret (`sk_test_`) or temporary claimable sandbox key (`rkcs_test_`) |
   | `HOSTING_STRIPE_WEBHOOK_SECRET` | Signing secret printed by this forwarding session |

3. Leave loopback port 4525 free for the trial's own receiver. Run the check once.

   ```sh
   npm run trial:collection -- --stripe-sandbox
   ```

4. Look for `Hosting Stripe sandbox passed`. Verify one USD 19 test payment in the intended sandbox. The trial requires the corresponding signed `invoice.paid` within 60 seconds, runs billing again, then cancels and checks the next month locally. It attempts to delete its synthetic customer on exit. Payment history can remain in the sandbox. Stop forwarding and clear the private environment.

A failure is inconclusive. Inspect sandbox activity for the test customer, invoice and callback before starting a new trial. A new run creates a new temporary project. A connection loss can leave test objects behind. Keep only the date, revision, result and redacted error category as evidence. The local fault simulations remain separate from this external success check.

### External verification result

**Passed on 2026-12-21 UTC** with revision `a6d1f0a`, Stripe CLI 1.57.0 and Stripe SDK 23.4.0. The dedicated temporary sandbox started with no invoices. The first checks exposed a balance permission error and an unsupported SetupIntent parameter. Neither produced a payment. After fixing both issues, the external command passed.

| Check | Result |
| --- | --- |
| Provider records | One paid USD 19 invoice, one matching invoice payment and one successful payment intent. All were in test mode. |
| Signed delivery | The loopback receiver verified `invoice.paid` and returned HTTP 204. |
| Duplicate prevention | Running billing again left one invoice and one payment. |
| Cancellation | The local subscription stopped renewal. Advancing the local clock to the next UTC month produced no new invoice in either ledger. |
| Cleanup | A separate Stripe read confirmed customer deletion and zero remaining customers. The listener stopped and the temporary CLI profile was removed. The unclaimed sandbox retained test history. |

The decline, retry, lost response and out-of-order callback cases ran locally. The external trial covered successful collection on a synthetic hosting account. Organizer ticket payments and live hosting collection were outside this check.

## Practice the operator commands

Use a **separate disposable registry and state root**. `billing-run` visits every configured company in the registry. Follow the [provisioning instructions](COMPANY_OPERATIONS.md#provision-a-persistent-company) through `init`. Choose a free loopback port and keep this test route pending. Use synthetic data only. Keep ticket credentials and mail delivery unset. These commands use Docker and the dedicated sandbox described above.

```sh
npm run company -- provision venue venue.sandbox.invalid 4510
npm run company -- subscribe venue community USD 1900 4 7
npm run company -- account venue
npm run company -- collection-on venue
```

Review the terms before `collection-on`. It verifies the account and test mode, creates a private test customer and uses a [SetupIntent](https://docs.stripe.com/api/setup_intents/create) to save a Stripe test method for off-session use. It accepts no card details. A scheduled cancellation or different renewal terms block enrollment. Re-enroll after a change takes effect.

For callbacks, run `npm run company -- collection-listen venue` in its own terminal with the same private environment and forwarding session. This listener serves one company on loopback. Stop it before using the disposable trial. Run the scheduler manually from another terminal.

```sh
npm run company -- billing-run
npm run company -- account venue
npm run company -- collection-sync venue
npm run company -- collection-off venue
```

- `billing-run` issues missed invoices but only attempts the current UTC month on the approved plan. Collection starts on the first eligible run, even before the payment deadline. Earlier months and invoices already accepted by the mail relay stay manual. `bill`, `bill-all` and `deliver` never submit payments.
- `account` shows `sandboxCollection` and each invoice's `collection` state. An operator run can complete while a payment remains pending or declined. Check the invoice before concluding it was paid.
- `collection-off` stops new submissions without canceling the subscription. `cancel-plan` stops new submissions immediately and ends renewal next month. Neither reverses an in-flight payment. Scheduled runs can still check outstanding attempts. Resubscription and changed terms require fresh approval. Without delivery or collection enabled, use manual billing.

## Recover a payment

Start with `npm run company -- collection-sync venue` and `account venue`. Sync only reads provider state. Use the local invoice UUID in the commands below. Pause the scheduler while investigating uncertain results.

| Collection state | Action |
| --- | --- |
| `manual` | Follow [manual reconciliation](SUBSCRIPTIONS.md#reconcile-a-payment). |
| `draft` | Check the sandbox, then repeat `billing-run` for the same approved month or release it. A lost creation response can leave an empty draft with automatic advancement disabled. |
| `submitted` | Wait for processing or authentication to finish and sync again. If Stripe reports no attempt, `collection-retry venue INVOICE_UUID` reuses the submission key. |
| `failed` | Investigate the decline. With approval for the same current month, `collection-retry venue INVOICE_UUID` checks the decline again before a new attempt on the same invoice. Scheduled runs never retry a declined payment. |
| `paid` | Compare the resolved amount with the sandbox. No further submission is needed. |
| `released` | Verify the invoice still has an open balance before manual handling. Collection will skip this invoice permanently. |

To return an unpaid invoice to manual handling, run `npm run company -- collection-release venue INVOICE_UUID`. It voids a collectible provider invoice and checks the result. An empty non-advancing draft needs no void. Processing or uncertain payments must be reconciled first. Check for `paid` or `released` before taking further action. Manual reminders, receipt matching, settlement and local voids are blocked while the provider controls an invoice.

The private [billing snapshot](SUBSCRIPTIONS.md#back-up-the-operator-records) records the account, customer, method, approved plan, provider invoice and attempt number. Only the hosting ledger reaches the managed API. After a restore, compare the current snapshot with the sandbox and run sync before resuming. Never select an older revision to bypass a failed payment.

## Verification boundaries

The collector [finalizes](https://docs.stripe.com/api/invoices/finalize) one invoice with automatic advancement disabled and [requests payment](https://docs.stripe.com/api/invoices/pay) using a persisted attempt number and [idempotency key](https://docs.stripe.com/api/idempotent_requests). It excludes unrelated pending items and verifies the exact amount and currency. Hosting stores whole TWD, so the adapter converts TWD to hundredths for [Stripe charges](https://docs.stripe.com/currencies). JPY remains in whole units.

Signed events prompt a fresh read. The collector verifies the invoice binding, a single full [invoice payment](https://docs.stripe.com/api/invoice-payment/object) and a successful payment on the saved method. An event or a paid flag alone cannot settle the local balance. Live enrollment, customer authorization, interactive authentication recovery, refunds and disputes for hosting are outside this sandbox.
