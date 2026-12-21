# Automatic hosting collection in a sandbox

**Test payments only.** Manual billing remains the default. This pilot works only with a synthetic managed company on a pending route ending in `.sandbox.invalid`. Organizers can try card setup on Stripe through a private loopback studio. The operator keeps hosting payments separate from ticket proceeds. Live collection is disabled. Self-hosted sites need no configuration.

The [hosting ledger](SUBSCRIPTIONS.md) still sets the price, allowance and UTC billing month. The operator's `billing-run` can collect the current invoice through Stripe Billing. There is no second renewal schedule at Stripe.

## Run locally

From the checkout with Node.js 22 or newer, run `npm ci` and `npm run build` once. Then run the rehearsal.

```sh
npm run trial:collection
```

The trial uses temporary operator files, the Stripe SDK with a simulated transport and a signed webhook on a random loopback port. It ignores provider credentials. It checks a tampered callback, a premature paid event, duplicate success, delayed failure, a declined renewal, explicit retry and cancellation. No account, card, inbox, Docker stack or outside connection is needed. `npm test` also covers lost requests and replies, backup recovery, changed terms, manual payment conflicts and mismatched payment evidence.

### Rehearse organizer consent locally

Install Chromium once with `npx playwright install chromium`. Keep loopback port 4526 free.

```sh
npm run trial:consent
```

The rehearsal starts a temporary company, a PGlite API and the built Organizer Studio. Chromium uses a seeded administrator session. The Stripe SDK transport and hosted pages are simulated. The test checks an unchecked approval, a decline, replacement on the same invoice, authentication, a dispute, a refund request and withdrawal. It also checks that a finance session cannot write and that requests from another origin are rejected. Add `-- --screenshots` to keep synthetic desktop and mobile captures in a temporary directory. No external account or email is needed.

## Verify a separate Stripe sandbox

This optional check writes test records to an external [Stripe sandbox](https://docs.stripe.com/sandboxes). Use a dedicated hosting sandbox and a Stripe CLI session authenticated to that sandbox. Confirm its account ID independently. Keep it separate from every organizer account and the ticket checkout pilot. The command can detect mismatched credentials and exact key reuse in its own environment. It cannot discover other accounts or keys held elsewhere.

A [temporary claimable sandbox](https://stripe.dev/blog/claimable-sandboxes-frictionless-stripe-accounts-for-agents) also works. Use a fresh private CLI profile outside the repository. Review `stripe sandbox create --help` first. Use only an approved email for creation and avoid importing personal Git settings. Protect the profile and the claim link like credentials. Use the same profile when forwarding events. The hosting preflight checks the account ID and [retrieves the Stripe test payment method](https://docs.stripe.com/api/payment_methods/retrieve) to verify test mode without reading the balance.

1. In a private terminal, start [webhook forwarding](https://docs.stripe.com/webhooks) for the hosting sandbox. Keep the terminal open. Never forward these events to the ticket API.

   ```sh
   stripe listen --events-from @self --events invoice.paid,invoice.payment_failed,invoice.payment_action_required,invoice.voided,refund.created,refund.updated,refund.failed,charge.refunded,charge.dispute.created,charge.dispute.updated,charge.dispute.closed,charge.dispute.funds_withdrawn,charge.dispute.funds_reinstated --forward-to http://127.0.0.1:4525/webhooks/hosting-stripe
   ```

2. In a second private terminal, inject these variables through your secret manager. Keep the values out of command arguments, company settings, logs, chat and source control.

   | Operator variable | Source |
   | --- | --- |
   | `HOSTING_STRIPE_ACCOUNT_ID` | Expected account ID of the separate sandbox |
   | `HOSTING_STRIPE_TEST_KEY` | Dedicated sandbox key (`sk_test_` or `rk_test_`) or temporary claimable sandbox key (`rkcs_test_`) |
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

## Connect for dispute closure

Use this interactive check to test only the outstanding dispute scenario on macOS or Linux. Select **Sandboxes** in the [Stripe Dashboard](https://dashboard.stripe.com/) account picker and open a dedicated [general sandbox](https://docs.stripe.com/sandboxes). Confirm the sandbox account ID in its settings. From that sandbox's [API keys](https://docs.stripe.com/keys) page, choose a test key scoped to the trial. Keep all ticket accounts and live credentials separate.

Allow account and payment method lookup, customer creation and deletion, setup and attachment of test methods, invoice creation and payment, invoice payment and PaymentIntent lookup, refund reads, **Disputes write** and [CLI event forwarding](https://docs.stripe.com/cli/listen). The previous temporary key lacked dispute access.

After the usual install and build, use an installed Stripe CLI or install it privately under the ignored dependencies directory. Repeat this optional install after `npm ci` if needed.

```sh
npm install --prefix ./node_modules/.stripe-cli --no-save --package-lock=false --ignore-scripts --no-audit --no-fund @stripe/cli@1.57.0
```

Run this in a private terminal at the repository root.

```sh
npm run trial:dispute
```

1. Enter the sandbox account ID and test key at the hidden prompts. Keep credentials out of command lines, files and chat. The script checks the account, test mode and dispute reads before offering a payment. Press Enter at the confirmation to stop after these reads.
2. Type `TEST` to allow one USD 19 **test** payment and submission of [winning test evidence](https://docs.stripe.com/testing#disputes) for the resulting dispute. The script supplies the same test key to a temporary CLI listener and captures its signing secret privately. No separate login, public endpoint or second terminal is needed.
3. Look for `Stripe sandbox passed signed dispute closure`. This requires signed payment, opening and closing events, a matching provider decision of `won`, no refund, no automatic renewal in the next simulated month and successful customer cleanup. The trial stops its listener on exit. Stripe can retain test history.

A read check alone cannot confirm permission to submit evidence. If a payment was attempted, inspect the sandbox before retrying. Each run uses a new customer and never acts on a previous dispute. Expire a single-use key after the trial. Share only the redacted success or failure line.

## Verify recovery callbacks

`npm run trial:recovery` runs four disposable scenarios against the simulated SDK transport. It ignores provider credentials. To run the same checks against Stripe, use the [dedicated test profile and forwarding session](#verify-a-separate-stripe-sandbox) with the full event list above. Stop any other loopback receiver on port 4525 first.

```sh
npm run trial:recovery -- --stripe-sandbox
```

This opt-in command creates test records and can submit test evidence. For a complete run, use a dedicated sandbox that permits both reading disputes and submitting evidence. A temporary key can still verify the other scenarios. The command runs authentication before the dispute so that restricted access leaves only dispute resolution incomplete. It uses separate temporary companies and [Stripe test methods](https://docs.stripe.com/testing). It never reads a deployed registry. Expect the following outcomes before recording a pass.

| Scenario | Required evidence |
| --- | --- |
| Checkout | Create an open setup session, reject incomplete approval, expire the session, withdraw and verify zero invoices. |
| Replacement and refund | Observe a signed decline, substitute the operator fixture’s saved test method, retry on the same invoice and verify a signed payment. Request a refund, confirm operator approval is required and verify one USD 19 refund after repeating the command. Require `refund.created`. |
| Dispute | Verify a signed opening, collection pause and blocked refund. Submit Stripe’s test evidence, verify signed closure and check that a win leaves collection disabled through the next simulated renewal. |
| Authentication | Verify the signed challenge and hosted invoice link, turn off collection, reject further authentication and leave the invoice unpaid. |

The trial allows 60 seconds for each required event. It attempts to expire pending sessions, void open test invoices and delete only its own verified customers. If a check fails, inspect the provider and forwarding log privately before rerunning. Store only a redacted result. Test payment and dispute history can remain at Stripe.

This check uses the operator’s synthetic authorization and a test method substitution. Follow the [organizer walkthrough](#rehearse-with-an-organizer) separately to verify card entry, consent, replacement and completion of a bank challenge on hosted pages. Stripe describes the limitations of [browser automation](https://docs.stripe.com/automated-testing).

### P4.6 external verification result

**Dispute closure passed, reported by the operator on 2026-12-21 UTC.** The operator ran [`npm run trial:dispute`](#connect-for-dispute-closure) from revision `8a0c2d5` and shared the success message. The check created a new USD 19 test payment, verified signed `invoice.paid` and `charge.dispute.created` events and blocked a conflicting refund. After submitting test evidence, the receiver verified `charge.dispute.closed`. A fresh Stripe read and the hosting ledger both showed `won` for the disputed payment.

The next simulated billing month left collection disabled, with only the original paid invoice and no refunds. The trial confirmed deletion of its test customer. This result covers the new test dispute only. The earlier sandbox disputes were left untouched.

**Earlier recovery trial on 2026-12-21 UTC.** The temporary Stripe sandbox used CLI 1.57.0 and SDK 23.4.0 with the collector and callback fixes in `c60fe75`. The command stopped at dispute resolution when Stripe denied dispute reads with HTTP 403. That run submitted no evidence.

| Check | Evidence from the temporary sandbox |
| --- | --- |
| Incomplete setup | Stripe created a hosted setup session. The studio refused approval. Expiration and withdrawal left zero invoices for that customer. |
| Replacement and refund | The receiver verified `invoice.payment_failed` and `invoice.paid`. The operator fixture switched test methods and retried on the same invoice. Repeating the approved refund left one successful USD 19 refund. The receiver verified `refund.created`. |
| Bank authentication | Stripe required action and sent `invoice.payment_action_required`. The verified hosted invoice link became unavailable through the app after collection was disabled. The unpaid invoice was voided during cleanup. |
| Dispute opening | The receiver verified `charge.dispute.created`. Stripe marked the charge disputed. The app stopped collection, refused a refund and showed that the outcome needed verification. |

Two issues surfaced during the earlier attempts. Stripe delivered a dispute before the original payment response. The receiver now looks up the [invoice payment](https://docs.stripe.com/api/invoice-payment/list) by payment intent and verifies it against the company ledger. When Stripe denies dispute details, the collector checks the [charge](https://docs.stripe.com/api/charges/object) linked to the verified payment. An unknown outcome stays `unverified` and blocks refunds and new collection. A permission error by itself never authorizes a refund.

A separate Stripe read covered all diagnostic attempts and reruns in the temporary sandbox. Each of six paid test invoices belonged to a different temporary project and had one paid invoice payment. Two other invoices were void. Two refunds succeeded on different invoices, three charges were marked disputed and three setup sessions expired. No customers or open invoices remained. The callback listener stopped and the temporary profile was removed. Stripe retains the test history. No live payments or organizer ticket accounts were used.

The [interactive trial](#hosted-organizer-result) separately covered hosted card entry and a test bank challenge.

## Rehearse with an organizer

### Guided check on one computer

Use a private terminal and a private Chromium window on the same computer. The check creates an in-memory company API, a disposable hosting ledger and a temporary organizer account. It uses the built Organizer Studio, the real consent service and a private Stripe CLI listener. It never reads an existing company registry or sends sign-in email. Ticket payments use a mock adapter. The local sign-in code is only valid for this trial.

Run `npm ci` and `npm run build` on a fresh checkout. Keep loopback port 4526 free. The optional simulation exercises the same local API, sign-in, approvals, billing and signed callbacks with a simulated Stripe transport. It ignores provider credentials and is the only variant run in CI.

```sh
npm run trial:hosted -- --simulate
```

For the external check, use the [dedicated sandbox and CLI installation](#connect-for-dispute-closure). The sandbox key must also allow Checkout Session creation, retrieval and expiration, SetupIntent and charge reads, and the billing operations above. Keep the key, sign-in code and hosted URLs private. Use synthetic details throughout. Start this command once and keep the terminal open.

```sh
npm run trial:hosted
```

1. Enter the expected sandbox account ID and its test key at the hidden prompts. The script verifies the account and test mode. Press Enter at confirmation to stop, or type `TEST` to permit a single USD 19 test payment after both approvals.
2. Wait for the sign-in instructions. Open [Organizer Studio](http://127.0.0.1:4526/organizer), enter the synthetic administrator address printed by the trial and choose **Request code**. Use the code displayed in the private terminal. Open **Hosting** and choose **Set up with Stripe**.
3. On Stripe Checkout use the [standard Visa test card](https://docs.stripe.com/testing#cards) ending in **4242**. Use a future expiry and a test security code. On return, review the monthly amount, period and card suffix. Tick the consent checkbox and choose **Approve monthly payments**. This trial waits for replacement before collecting.
4. Choose **Update card** and use the [Always authenticate test card](https://docs.stripe.com/testing#regulatory-cards) ending in **3184**. Complete any setup challenge. Approve the new card in Hosting. The script checks that the same administrator approved a different payment method under the same terms. It runs billing once and waits for the signed `invoice.payment_action_required` event.
5. When prompted, choose **Refresh** and **Authenticate with Stripe**. Complete the payment challenge on the [hosted invoice](https://docs.stripe.com/invoicing/hosted-invoice-page) using the saved replacement card. Keep the original payment method selected. The trial requires signed `invoice.paid`, a matching paid invoice and an [authenticated 3D Secure challenge](https://docs.stripe.com/payments/3d-secure/authentication-flow) on the linked charge. A setup challenge alone is insufficient.
6. Wait for the withdrawal prompt. Return to Organizer Studio in the same browser session and choose **Hosting**, **Check payment status** and **Turn off automatic payments**. The trial advances only its local billing clock to the next UTC month. It checks for a single unchanged paid invoice, no second collection attempt, disabled authorization and deletion of the temporary Stripe customer.

Record a pass only when the terminal prints `Stripe hosted organizer passed`. Keep only the date, revision and redacted result. Each organizer step allows up to 15 minutes. On timeout or interruption, inspect the dedicated sandbox before retrying. The trial attempts to expire pending Checkout, void open invoices and remove its own verified customer. Paid test records can remain. A rerun creates a fresh project.

If sign-in fails, use a new private Chromium window, the printed loopback address and the latest code from this trial. If the challenge is missing, check the card selection, CLI forwarding and charge read permissions. Leave live collection disabled.

The final status line names the step that stopped the check. Keep raw logs, identifiers and screenshots private.

| Stopped at | What to check |
| --- | --- |
| Waiting for approval | Return to Hosting in the same browser session. Confirm the checkbox and approve the displayed card and terms before the trial times out. |
| Replacement test card selection or method change | Check the suffix beside the consent checkbox. The currently active card remains visible until approval. Choose the new test card in Checkout. |
| Sandbox customer match or invoice lookup | Check that the sandbox is dedicated to hosting and the key can read invoices. The trial stops before billing if it finds an existing invoice for the new customer. |
| Authentication request or payment callback | Check the invoice status and event delivery in the sandbox before starting another run. A completed setup alone cannot settle the invoice. |
| 3D Secure challenge flow or result | Inspect the payment's authentication details. A frictionless result does not demonstrate that an organizer completed a challenge. |
| Test customer cleanup | Check only this trial's customer, open invoices and unfinished Checkout sessions in the sandbox. |

### Hosted organizer result

**Passed on 2026-12-21 UTC, reported by the operator.** The operator completed `npm run trial:hosted` with the checks in `9de4379` and shared the final success line. A person used Stripe's hosted pages in a sandbox. The organizer account, sign-in delivery and company ledger were local and disposable.

| Check | Evidence required for the reported pass |
| --- | --- |
| Consent and replacement | The same administrator approved two distinct methods for the same plan and UTC period. The trial found no prior invoice for the new test customer. |
| Authentication | Billing used the replacement method. The receiver verified `invoice.payment_action_required`. The organizer opened the hosted invoice from Hosting and completed a 3D Secure challenge. The linked test charge showed an authenticated challenge. |
| Payment | The receiver verified `invoice.paid`. The paid invoice and captured USD 19 payment matched the approved method and customer. |
| Withdrawal and cleanup | The same administrator withdrew approval. Advancing the local clock to the next UTC month left the original payment unchanged, collection disabled and no second attempt or invoice. Stripe confirmed deletion of the temporary customer. |

The first run with `a4efa87` stopped during the replacement checks before billing. Its combined error message did not establish the cause. The successful rerun used separate checks for consent, customer binding and invoice lookup. No live collection, real bank transaction or external email delivery was tested.

### Manual check with a provisioned company

Use an isolated test registry, state directory and Stripe profile. Follow [company provisioning](COMPANY_OPERATIONS.md#provision-a-persistent-company) through `init`. Configure [private sign-in](COMPANY_OPERATIONS.md#configure-the-website-and-sign-in) for `venue` with a test administrator and an approved code relay. Leave invoice delivery and ticket payment credentials unset. Keep the route pending. Use the three private hosting variables and the forwarding session described above.

```sh
npm run company -- provision venue venue.sandbox.invalid 4510
npm run company -- subscribe venue community USD 1900 4 7
npm run company -- collection-studio venue
```

The first studio launch verifies the sandbox and binds this company to it. It disables any operator test-card approval and permanently blocks `collection-on` for that company. Use a fresh company for the separate operator drill below. Leave the studio running. In another private terminal using the same registry and sandbox, run `npm run company -- collection-listen venue`.

1. Open [Organizer Studio](http://127.0.0.1:4526/organizer) on the operator machine in a separate browser profile. Never expose this port or the callback listener through a public proxy. Sign in and choose **Hosting**. Finance stays read-only.
2. Choose **Set up with Stripe**. Use only a [Stripe test card](https://docs.stripe.com/testing) in [hosted Checkout](https://docs.stripe.com/payments/checkout/save-and-reuse). Returning alone grants no permission. The same administrator must review the plan, card suffix, monthly total, currency and starting UTC month, tick the box and choose **Approve monthly payments**. The server verifies the completed setup and card ownership. If you canceled Checkout, choose **Cancel** in Hosting. Discard expired setups and start again.
3. Run `npm run company -- billing-run`, then **Check payment status**. Confirm one invoice and one successful payment in the sandbox. For a decline, choose **Update card**, complete a new setup and approval, then choose **Retry payment**. The original approval remains in force until replacement or withdrawal. Finish outstanding bank authentication before changing cards.
4. For an authentication challenge, choose **Authenticate with Stripe**. Complete the challenge on the [hosted invoice page](https://docs.stripe.com/invoicing/hosted-invoice-page) using the original test method, return to Hosting and check status again. No redirect settles an invoice. If the method or amount differs, stop and reconcile with the operator.
5. Try **Turn off automatic payments**. This also invalidates any pending approval. Check that the next billing run makes no new debit. A plan change or cancellation also turns off future submissions. A payment already submitted can still complete.
6. Use separate test payments for [refunds and disputes](#refunds-and-disputes). Record only the revision, date, outcome and any redacted failure category. Stop the studio, callback listener and CLI forwarding with Ctrl+C. Clear the private environment and retire the disposable test data.

Keep the operator snapshot protected. It includes a project-specific digest of the approving administrator, terms, revision, timestamps, masked card suffix, setup reference while pending and payment references. The tenant ledger and JSON export omit these fields. Card entry stays on Stripe. The shared website never starts the private studio.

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
| `submitted` | Wait for processing or authentication to finish and sync again. If Stripe reports no attempt and the approved method is unchanged, `collection-retry venue INVOICE_UUID` reuses the submission key. |
| `action_required` | Complete authentication from Hosting on the original method. If consent was withdrawn or the card changed, reconcile the provider state before proceeding. Never issue a second payment. |
| `failed` | Investigate the decline. With approval for the same current month, `collection-retry venue INVOICE_UUID` checks the decline again before a new attempt on the same invoice. Scheduled runs never retry a declined payment. |
| `paid` | Compare the resolved amount with the sandbox. No further submission is needed. |
| `released` | Verify the invoice still has an open balance before manual handling. Collection will skip this invoice permanently. |

To return an unpaid invoice to manual handling, run `npm run company -- collection-release venue INVOICE_UUID`. It voids a collectible provider invoice and checks the result. An empty non-advancing draft needs no void. Processing or uncertain payments must be reconciled first. Check for `paid` or `released` before taking further action. Manual reminders, receipt matching, settlement and local voids are blocked while the provider controls an invoice.

The private [billing snapshot](SUBSCRIPTIONS.md#back-up-the-operator-records) records the account, customer, method, approved plan, provider invoice and attempt number. Only the hosting ledger reaches the managed API. After a restore, compare the current snapshot with the sandbox and run sync before resuming. Never select an older revision to bypass a failed payment.

## Refunds and disputes

In the private studio an administrator can choose **Request refund** and **Send full refund request** for an eligible paid invoice. This records a request only. Check `npm run company -- account venue` for `refund: requested` and review the reason privately. An operator who approves the full test refund runs the following commands with the local invoice UUID.

```sh
npm run company -- collection-refund venue INVOICE_UUID
npm run company -- collection-sync venue
npm run company -- account venue
```

The operator command can also initiate a full test refund directly. It verifies the paid invoice and original payment, checks existing [refunds](https://docs.stripe.com/api/refunds/list) and [disputes](https://docs.stripe.com/api/disputes/list), then uses a stable key to [submit the refund](https://docs.stripe.com/api/refunds/create). After a lost reply, sync first. Only repeat the same command if Stripe has no refund and the state remains `submitting`. The scheduler checks pending outcomes without submitting another refund. If Stripe [later reports a failed refund](https://docs.stripe.com/testing#refunds), sync the invoice and review the corrected amount before contacting the organizer. Review partial or failed refunds with the operator. The command does not top up partial refunds.

A signed callback or explicit sync can discover a dispute. Review the evidence deadline and respond in the Stripe sandbox. The app shows the decision and blocks conflicting refunds. An open or lost dispute stops automatic collection. A win or closure never resumes it. Review the result and obtain fresh approval before resuming. Use `collection-sync` after any gap in callback delivery to check historical paid invoices. A refund or dispute leaves the paid invoice closed and creates no new balance. Ticket access and ticket revenue are unchanged.

## Verification boundaries

The collector [finalizes](https://docs.stripe.com/api/invoices/finalize) one invoice with automatic advancement disabled and [requests payment](https://docs.stripe.com/api/invoices/pay) using a persisted attempt number and [idempotency key](https://docs.stripe.com/api/idempotent_requests). It excludes unrelated pending items and verifies the exact amount and currency. Hosting stores whole TWD, so the adapter converts TWD to hundredths for [Stripe charges](https://docs.stripe.com/currencies). JPY remains in whole units.

Signed events prompt a fresh read. The collector verifies the invoice binding, a single full [invoice payment](https://docs.stripe.com/api/invoice-payment/object) and a successful payment on the saved method. An event or a paid flag alone cannot settle the local balance. The P4.5 external result covers the original payment and callback. The P4.6 Chromium rehearsal uses simulated Stripe pages. The [external recovery result](#p46-external-verification-result) covers the provider API and signed events, including dispute closure. The [interactive organizer result](#hosted-organizer-result) covers hosted consent, authentication and withdrawal in a sandbox. Live collection remains disabled.
