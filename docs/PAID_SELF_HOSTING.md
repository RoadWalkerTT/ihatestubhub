# Pilot paid ticket sales on your own server

Use this Beta workflow to rehearse ticket sales without a managed hosting account. The guided pilot accepts **Stripe test credentials only**. It has a separate hostname, loopback port, Docker project, PostgreSQL volume and Redis service. Your [free-event site](SELF_HOSTING.md) can stay online.

## Try it locally without an account

Use a trusted checkout, Node.js 22 or newer, OpenSSL and a local Docker Engine with Compose. Run from the repository root.

```sh
npm ci
npm run build --workspace=@ihatestubhub/core
npm run build --workspace=@ihatestubhub/api
npm run trial:paid
```

The command accepts no arguments. It generates temporary inputs, runs two disposable installations and removes the test resources on completion. A cold build may need to download images and dependencies. It sends no mail outside the test network and makes no Stripe requests.

### Local results

- **Two Docker sites.** The free site remained in free mode and rejected the pilot hostname and session. The pilot accepted organizer and customer sign-in through a local HTTPS relay and rejected code reuse. The website forwarded a signed synthetic checkout expiry and its replay. The wrong signing secret was rejected. The free site stayed available through the pilot stop and restart. The pilot retained the customer session and a paid event with its original price after restarting. The free catalog stayed empty.
- **Simulated ticket purchase.** A separate in-memory API used a simulated Stripe adapter. One buyer resumed checkout for the last seat. A browser return and repeated signed callbacks produced one paid order and one wallet ticket. A late payment for an expired reservation resulted in one refund and no additional ticket. The assigned scanner rejected the wrong gate, verified one signed admission and rejected a duplicate.

The Docker rehearsal is offline. The following checks used external services separately.

## External provider results

**2026-12-22 UTC** · The ticketing API ran on a single machine. The email and Stripe checks used separate temporary stores. All payments were in a dedicated Stripe sandbox.

| Check | Observed result |
| --- | --- |
| Customer email | The first message arrived but the local inbox check timed out. A second, separately approved message synced to the inbox. The production-mode API accepted its code over loopback HTTPS and assigned the customer the FAN role and EMAIL_ONLY level. The request returned no code. Secure cookie checks, code replay rejection and logout passed. |
| Signed events | Stripe CLI forwarded `checkout.session.expired`, `refund.created` and `charge.dispute.created`. The API matched all three to the same synthetic run. The dispute referred to a separate test payment. |
| Direct reservations | Retrying each of two unpaid reservations reused its Checkout Session. One expiry reached the application immediately. For the other, the listener held the event while the application reopened its on-disk PGlite database. An organizer rechecked the pending sale against Stripe. Replaying the signed events left no held inventory, orders or tickets. |
| Paid Auto-Buy | A test seller payment and a buyer SetupIntent supplied the initial ticket and consent. The application lost the response after Stripe confirmed the buyer payment. After reopening the database an organizer recovered the payment. The buyer received one active replacement ticket and the seller's ticket was retired. The API rejected a second recheck. |
| Seller refund | The settlement job returned the original seller payment. The signed refund and its replay left one confirmed refund in the audit log. Running the job again released nothing. |
| Independent Stripe read | Three unpaid sessions expired. Four distinct USD 1.00 test payments reconciled to two full refunds, one disputed test payment and one paid buyer order. Zero customers remained. The temporary listener, data and CLI profile were removed. Stripe retains the test history. |

The local listener replayed original signed requests. The next trial used a registered public endpoint and fresh delivery from Stripe.

## Public HTTPS ticket trial

Use a **dedicated Stripe sandbox** with no active webhook endpoints. This optional trial creates a [Cloudflare Quick Tunnel](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) to a disposable local API. Cloudflare handles the HTTPS traffic. The public routes serve a reachability check, a one-use invitation to Stripe, a neutral return page and a signature-checked webhook. The general API, wallet and organizer studio stay private. Use synthetic customer details only.

1. After `npm ci` and the workspace builds above, install `cloudflared` and the [Stripe CLI](https://docs.stripe.com/stripe-cli) on your path. Install the browser with `npx playwright install chromium`. Use an interactive terminal on a machine with a display.
2. Set `TICKET_TRIAL_ACCOUNT_ID` and `TICKET_TRIAL_TEST_KEY` privately in the process environment. Check the account ID independently. Use a test key with account and test card reads, customer and payment management, refund reads, [webhook management](https://docs.stripe.com/api/webhook_endpoints/create) and [event resend](https://docs.stripe.com/webhooks#manual-retries). Keep these separate from deployed and subscription keys. Do not put credentials in commands, logs, files under source control or chat.
3. Run `npm run trial:ticket`. Confirm with `TEST` only after verifying the sandbox. A full run creates **three USD 1.00 test payments**. The exchange creates a seller payment and a disputed buyer payment. Direct sale creates one hosted Checkout. To exercise a single scenario, use `npm run trial:ticket -- --dispute` or `npm run trial:ticket -- --checkout`.
4. For Checkout, confirm the sandbox indicator and USD 1.00 total in the browser. Submit once with [Stripe test card details](https://docs.stripe.com/testing) and leave the window open. The terminal checks the recovered order, the redelivery and the browser return separately. The first paid callback deliberately receives HTTP 503. Do not submit another payment in response.
5. Look for a successful final status. On interruption, inspect the sandbox for active endpoints, incomplete sessions, test customers and charges before repeating any step. Each new run creates new records. Remove only resources you have matched to this trial. A failed endpoint removal needs immediate attention in Stripe. Unset the trial credentials when finished.

### Public trial results

**2026-12-22 UTC** · The public route used temporary hostnames and a separately connected Stripe sandbox. The operator supplied the test credentials privately. An automated Chromium browser completed hosted Checkout with test data. The ticketing API used synthetic fan and organizer sessions and disposable on-disk PGlite storage.

| Check | Evidence |
| --- | --- |
| Public routing | DNS publication sometimes lagged. The successful tunnel passed public DNS, certificate and challenge checks. The gateway rejected missing and incorrect signatures and returned 404 for the organizer route. |
| Registered webhook | Stripe returned an enabled test endpoint at the public URL. A separate read confirmed all eight [ticket subscriptions](DEPLOYMENT.md#prepare-an-isolated-pilot). The two events exercised here were `checkout.session.completed` and `charge.dispute.created`. |
| Direct sale | The reservation retry reused the same Checkout Session. Stripe collected one test payment. The API still had a pending reservation and no order or ticket after the first signed callback was withheld. The browser reached the HTTPS return page. |
| Recovery | The trial closed and reopened the database and rebuilt the app. A fan could not perform the organizer recheck. One organizer recheck verified the Stripe receipt and issued a ticket. The API rejected a duplicate recheck. Stripe redelivered the same event with a later signed timestamp. The same paid order and wallet ticket remained. |
| Dispute | A real sandbox dispute against the exchange buyer froze the corresponding seller settlement. Replaying that signed notification left one audit entry and one risk adjustment. Two release jobs paid nothing. Stripe showed no seller refund. This checks dispute opening and freezing only. |
| Cleanup | Earlier browser and URL compatibility attempts left four expired, unpaid sessions. The fifth session was paid. Independent reads found three distinct USD 1.00 charges across both scenarios, one dispute, zero refunds and no open sessions, trial customers or webhook endpoints. The temporary tunnel, local stores and credential session were closed. Stripe retains its sandbox history. |

The [deployment checks](#external-checks-still-required) still apply to the intended site's domain, mail service, full customer journey, PostgreSQL, Redis and proxy. This public trial did not use a live payment key or a physical scanner.

## Rehearse a complete fan purchase

Run `npm run trial:deployment` in a private interactive terminal on a disposable Docker host with a desktop browser. The command creates its own production web and API containers, PostgreSQL database, Redis service and test event. It opens a temporary Cloudflare Quick Tunnel and registers an endpoint on a dedicated Stripe sandbox. Cloudflare handles the HTTPS traffic. A private browser cookie restricts access to the fan site. The callback accepts signed test deliveries independently of the browser.

1. Complete the [local build](#try-it-locally-without-an-account) and check `docker buildx version`. Install Chromium with `npx playwright install chromium`. Have `cloudflared` and the Stripe CLI available as for the [public trial](#public-https-ticket-trial).
2. Supply `TICKET_TRIAL_ACCOUNT_ID` and `TICKET_TRIAL_TEST_KEY` for an isolated sandbox with no active endpoints. Supply one dedicated `PILOT_INBOX` and the HTTPS relay's `PILOT_OTP_DELIVERY_URL` and `PILOT_OTP_DELIVERY_TOKEN` through a private environment. The relay must deliver to this test inbox. Keep these values out of command arguments and source control.
3. Run `npm run trial:deployment` and confirm with `TEST`. Enter the new inbox code at the hidden terminal prompt. On the Stripe page verify test mode and the USD 1.00 total. Submit once with [test payment details](https://docs.stripe.com/testing). Leave Chromium open.
4. The verifier checks the secure session, reserved seat, payment receipt, signed callback, browser return, wallet ticket and visible QR. It restarts the API and website, requests redelivery of the same event, checks that PostgreSQL still has one order and one ticket, then verifies logout and loss of wallet access.
5. Wait for cleanup. The command removes its temporary stack and data, endpoint and tunnel. Stripe retains test history. If interrupted, check Docker and Stripe for remaining resources and payments before retrying. A new run requests another email and creates a new reservation.

The command uses a fresh deployment. Verify the permanent site's own domain, mail delivery and proxy separately before accepting sales.

### Cloud purchase results

**2026-12-22 UTC** · A temporary 8 GB Google Cloud VM in Hong Kong ran the production web and API images with PostgreSQL 17 and Redis 7. The public HTTPS gateway ran on the operator's computer and reached the VM's loopback website over an encrypted IAP connection. The operator connected a dedicated Stripe sandbox. This trial used a private relay to Apple Mail in place of a standing transactional email service.

| Check | Evidence |
| --- | --- |
| Customer | A fresh Chromium profile selected the only seat from the marketplace. One real email reached the test inbox. The operator entered the code privately. The browser verified a secure HttpOnly session, an empty wallet and a pending reservation before payment. |
| Purchase | Stripe hosted Checkout accepted one USD 1.00 test payment. The registered callback passed signature verification at the gateway and application. The browser returned over HTTPS and displayed the active ticket and QR. |
| Restart and replay | PostgreSQL matched the customer, payment, order, allocated seat and issuance record. After the API and website restarted, Stripe redelivered the same event with a later signed timestamp. The original session still showed the same ticket and order, with a visible QR. Logout revoked the session and the wallet returned HTTP 401. |
| Reconciliation | An independent Stripe read found one matching paid Checkout Session, one successful charge, one completion event, zero refunds, zero open sessions, no linked customer and no active endpoints. The endpoint, browser, private relay, tunnel and disposable stack were removed. Google Cloud reported zero VMs, disks and reserved addresses in the temporary project and accepted its deletion request. Stripe retains sandbox history. |

This assisted trial covered one direct purchase. The final site's own domain, proxy, transactional relay, recovery after missed delivery and dispute holds still need verification there. Physical admission and timed first-time user trials remain separate.

### Resend and Stripe staging rehearsal

**2026-12-22 UTC** · A separate Hong Kong deployment served HTTPS directly through Caddy. The production web and API containers used PostgreSQL 17 and Redis 7. The private [Resend relay](DEPLOYMENT.md#rehearse-resend-delivery-for-seven-roles) used a sending-only key restricted to a verified subdomain. One operator used seven plus aliases on one mailbox. Resend accepted nine messages, including two separately approved fan retries.

| Check | Observed result |
| --- | --- |
| Staff delivery | The administrator, site designer, event manager, gate supervisor, finance member and gate staff signed in with the assigned roles. Request through manual code entry took 11–93 seconds. These times include operator response time. |
| Failure and recovery | Before the administrator signed in, the staging relay simulated unavailability and a redirect. The API rejected both without exposing a code, provider details or a session. A fresh request succeeded after service resumed. |
| Staff sessions | Replaying each of the six codes failed. Gate staff accepted one invitation. PostgreSQL confirmed six consumed codes, six revoked sessions and one accepted assignment. |
| Fan sign-in | The first attempt stopped before redemption. The next attempt verified the fan, rejected code reuse and reached Checkout. The browser initially looked for inputs outside Stripe's embedded form. Stripe confirmed that this reservation expired unpaid with no PaymentIntent. All seven roles had then signed in and signed out on the same installation. |
| Final purchase | A clean database on the same VM and HTTPS origin avoided reusing the old reservation. A fresh login and Stripe's embedded test form completed one USD 1.00 sandbox purchase. Stripe confirmed one successful charge for this Checkout. The application recorded one paid order and one active ticket. |
| Recovery | After an API and web restart, Stripe redelivered the same event with a later signed timestamp. The browser retained the session, original order and ticket, and displayed the QR again. Logout revoked wallet access. |
| Exchange | Isolated PostgreSQL databases on the same VM exercised payment recovery after reopening storage, a signed seller refund, a disputed buyer payment and a frozen seller settlement. The exchange worker removed both sandbox customers and its temporary database container. |
| Cleanup | Stripe reported no active or matching trial endpoints. The operator removed both temporary Resend keys, the sending subdomain, all five trial DNS records and the Docker stacks. Google Cloud reported zero VMs, disks, snapshots and reserved addresses in the temporary project and accepted its deletion request. |

The staging trial used one inbox provider, an assisted operator and Stripe test mode. Check the permanent installation's domain and mail routing before enabling public sales. The subsequent trial below included physical admission. Independent usability trials remain open.

### Paid purchase and phone admission

**2026-12-22 UTC · Revision `822058c`.** A temporary 8 GB Google Cloud VM in Hong Kong ran the production web and API images, PostgreSQL 17, Redis 7 and a restricted gateway behind Caddy. Vercel DNS pointed a temporary hostname at that VM. Resend delivered one fan code and one gate staff code to two aliases of the same mailbox. The operator entered both privately. The phone paired once with the authenticated staff session for two preassigned gates.

An assisted browser bought one seat in each event through hosted Stripe Checkout. The pilot used a dedicated sandbox. An independent Stripe read matched both successful charges to the two database orders. There were no open sessions for this site, refunds or linked Stripe customers.

| Sale | Test charge | Paid orders | Tickets | Signed completion deliveries | Signed admissions | Repeat scans rejected |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Direct | USD 1.00 | 1 | 1 | 2 | 1 | 1 |
| Lottery winner | USD 1.00 | 1 | 1 | 2 | 1 | 1 |

- **Recovery before payment.** The browser helper paused while checking sign-in. The operator verified the existing secure fan session and empty wallet. Both initial Checkout handoffs also interrupted the browser helper. Before continuing, the verifier checked that each session was still unpaid and had issued no ticket. **Tickets → Check payment** reopened the original Direct reservation. Repeating **Claim and pay** reopened the same winning claim. The helper checked the Stripe session, test mode, amount and currency before each submission.
- **Restart and redelivery.** Each sale had one browser return and one signed completion event. A request returned HTTP 502 during the web and API restart. Once readiness recovered, Stripe redelivered each original event to the registered endpoint with a later signature timestamp. The signed-in wallet retained the same two tickets and the database retained one issuance per order.
- **Physical admission.** The operator scanned each wallet QR online with one phone, then presented the same image again. For each event, the original admission matched the ticket, gate, staff identity and signed receipt in the audit trail. Both repeat submissions were rejected. The wallet had zero remaining active tickets. Both tasks were retired with empty queues and no conflicts. Sign-out left zero active fan or staff sessions and the wallet rejected further access.
- **Cleanup.** The trial removed its webhook, sending domain, two temporary Resend keys, five DNS records, containers, volume and private local files. The original DNS records matched the baseline. The project had zero instances, disks, reserved addresses and snapshots 20 minutes 28 seconds after the VM request. Google Cloud accepted project deletion. Stripe retains sandbox history.

This result covers the temporary site and online admission. The [offline phone exercise](VENUE_SCANNING.md#rehearsal-record) used simulated payments. On the intended deployment, repeat the [full checklist](DEPLOYMENT.md#purchase-through-admission) with staff inboxes, Finance and attendance review, and a repeated browser return.

## Prepare a separate pilot

If you already run a free site, leave its directory, port, hostname and proxy unchanged. Keep `SELF_HOST_DIR` set to its original absolute path if you used a custom directory. The installer compares the pilot with that installation. It cannot discover every site on the host. Check other DNS and proxy mappings yourself.

**Start with fresh test data.** Create a test event in the pilot. Do not copy an instance file, database, customer account, ticket or scanner queue from the free site. The [free-site migration workflow](MIGRATION.md) does not transfer payment records. The pilot does not convert or replace an existing site.

1. Prepare the [server and mail relay](SELF_HOSTING.md#1-prepare-the-server). Reserve a second hostname and an unused loopback port. Use a test inbox for the organizer and a separate test address for the customer.
2. Configure a dedicated sandbox for ticket sales, separate from any hosting subscription. Register the pilot HTTPS origin followed by `/api-proxy/webhooks/stripe` and use the [ticket event subscriptions](DEPLOYMENT.md#prepare-an-isolated-pilot). Preserve the raw request body and signature header.
3. Run the following commands from a checkout with dependencies installed. Supply private values at the hidden prompts or through a private process environment. Keep them out of command arguments, shell history, Git and support reports.

```sh
npm run setup -- pilot plan
npm run setup -- pilot start
npm run setup -- pilot status
```

| Input | Purpose |
| --- | --- |
| `PILOT_DIR` | Optional absolute private directory outside the checkout and free installation. Defaults to `$HOME/.local/share/fairfirst/ticket-pilot`. |
| `PILOT_WEB_ORIGIN` | Exact HTTPS origin for the new website, with no path, explicit port or trailing slash. |
| `PILOT_PORT` | Unused loopback port. Defaults to `3100`. |
| `PILOT_ORGANIZER_EMAIL` | Bootstrap organizer inbox for this test site. |
| `PILOT_OTP_DELIVERY_URL` | HTTPS delivery relay endpoint. |
| `PILOT_OTP_DELIVERY_TOKEN` | Private relay bearer credential. |
| `PILOT_STRIPE_SECRET_KEY` | Ticketing API credential for the dedicated test account. |
| `PILOT_STRIPE_WEBHOOK_SECRET` | Signing secret for the pilot ticketing webhook endpoint. |

`plan` checks the inputs or saved settings offline. It creates no installation state, contacts no provider and does not reserve the port. Supply the values again on first start. The npm setup command also builds local workspace dependencies.

`start` creates the isolated stack and stores settings in `instance.private.json` in the pilot directory. Keep the directory at mode `0700` and the file at `0600`. Keep both the file and the corresponding volume private. Only the website port is published, on loopback. The API runs with demo access and seeding disabled. It receives the ticketing credentials directly. The web service receives the site defaults and company route.

`status` checks Compose settings, database binding, administrator access, running API settings, Redis, route health, pilot capabilities and the effective wallet setting. A pass cannot verify who owns a credential or whether Stripe can deliver events to the endpoint.

## Connect HTTPS and verify a fresh sign-in

Use the [reverse proxy instructions](SELF_HOSTING.md#3-connect-the-https-hostname) with the pilot hostname and port. Preserve the Host header and forward both the website and `/api-proxy`. Keep the API, PostgreSQL and Redis private.

```sh
npm run setup -- pilot verify
```

The verifier checks the HTTPS organizer page, API health, readiness, pilot origin, test payment mode, email capability and wallet. Sign in to the new organizer site in a private browser window. Enter the code only in the browser. Confirm in the terminal when prompted. The installer checks for a new organizer session in this pilot database. For the second-network public check, use `npm run setup -- pilot verify-public` instead.

## Resolve a failed check

| Symptom | Fix and retry |
| --- | --- |
| Wrong mode, duplicate route, port or project | Check both directory variables. Use a fresh pilot directory, a different hostname and an unused port. Run `npm run setup -- pilot plan`. Leave the free site untouched. |
| Missing or incorrect credentials | Confirm the dedicated test account and endpoint. A saved pilot reads the private file on restart. Changing environment variables cannot override saved values. Correct the affected fields privately, retain the generated installation credentials and retry `pilot plan` and `pilot start`. Avoid changing accounts with outstanding payments. |
| Runtime differs from saved settings | Reapply the reviewed configuration with `npm run setup -- pilot start`. Then repeat `npm run setup -- pilot status`. |
| Wallet unavailable | Check the public site route. Enable the wallet in the active website configuration and publish. Repeat `pilot status`. |
| Wrong site or no code | Check the proxy hostname, certificate, relay and original organizer inbox. Retry `npm run setup -- pilot verify` with a new private window. |

To pause the pilot, run `npm run setup -- pilot stop`. The data remains available for `pilot start`. Use the original free hostname and `npm run setup -- status` to confirm the free site is still available. The guided pilot does not support free-site migration, database switching or conversion to live payments.

## External checks still required

Only proceed when the isolated HTTPS pilot, test inbox and ticketing sandbox are approved for external tests. These steps send real test email or create sandbox records.

1. **P0.4 customer access.** Follow the [customer inbox check](DEPLOYMENT.md#test-inbox-and-customer-identity). Verify the fan role, secure session, code replay rejection and logout.
2. **P0.4 signed callbacks.** Follow the [Stripe test account check](DEPLOYMENT.md#stripe-test-account). Its private client uses `PILOT_STRIPE_TEST_KEY` separately from the API configuration. Match expiry, refund and dispute receipts. Check [order recovery](DEPLOYMENT.md#payment-recovery-tests) on actual sandbox orders.
3. **P0.5 admission.** [Rehearse purchase through admission](DEPLOYMENT.md#purchase-through-admission) for both direct and lottery sales. For a single-ticket purchase confirm one paid order, one ticket and one admission on a physical reader after retries.

Record only aggregate outcomes and issues. Prepare a separate sales deployment and complete the [launch checklist](DEPLOYMENT.md#production-go-live-checklist) before accepting live payments.
