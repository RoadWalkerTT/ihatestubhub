# Optional managed hosting

A small team can keep [running its own site](SELF_HOSTING.md) or ask an operator to manage it. Both choices use the same organizer studio and ticketing code. This preview gives an operator on one Docker host a shared website, a private route registry and an isolated API, PostgreSQL database and Redis instance for each organization. The organizer uses a browser. No subscription or hosted account is needed for self-hosting.

The guided path starts with free events and email sign-in. It uses operator commands for onboarding and site management. Operators can optionally [issue monthly hosting invoices](SUBSCRIPTIONS.md), set event allowances and record receipts through the private CLI. There is no public provisioning API or automatic cloud allocation.

Before turning on [scheduled invoice delivery](SUBSCRIPTIONS.md#configure-invoice-delivery), verify the recipient, the relay's duplicate handling and your protected backups. Use `npm run trial:billing` to practice missing two renewals, reconciling receipts and restoring billing during gate entry. The trial runs locally with synthetic records. Use [the collection rehearsal](HOSTING_COLLECTION.md) to test automatic subscription payments on a separate sandbox company. Live hosting payments remain manual.

## Rehearse locally

Use Node.js 22+, npm, OpenSSL and a local Docker Unix socket with Compose. Follow the [server prerequisites](SELF_HOSTING.md#1-prepare-the-server). From the project root, build with `NEXT_PUBLIC_API_BASE_URL` unset.

```sh
npm ci
npm run build
npm run test:company
npm run test:setup
```

The first test provisions two isolated organizations and checks backup, recovery and rollback. The second exercises the guided installer, shared web service, organizer sign-in and a move in each direction. Both tests use disposable local projects. The rehearsal simulates public DNS and certificate verification and uses a temporary mail receiver.

## Bring a team online

1. Prepare the installation once. Keep the registry and company state in separate private directories outside the checkout. The web process needs only read access to the registry. Keep the state directory, Docker socket, operator shell and private settings away from the web service.

   ```sh
   umask 077
   base="$HOME/.local/share/fairfirst"
   mkdir -p "$base/routes" "$base/state"
   export COMPANY_ROUTES_FILE="$base/routes/companies.local.json"
   export COMPANY_STATE_DIR="$base/state"
   unset COMPANY_ROUTES_JSON NEXT_PUBLIC_API_BASE_URL
   npm run company -- init
   ```

2. Start the shared web service on the same host from a separate terminal or process supervisor. Give it the same absolute `COMPANY_ROUTES_FILE`. Set `MANAGED_WEB_PORT` to change the default loopback port 3000. Pick a different port from any guided site on this host. Forward HTTPS traffic to this port and preserve the original Host header. Keep API ports private. Use a clean build and runtime directory without private application environment files.

   ```sh
   export COMPANY_ROUTES_FILE="$HOME/.local/share/fairfirst/routes/companies.local.json"
   export MANAGED_WEB_PORT=3050
   npm run managed:web
   ```

3. In the operator terminal, assign a stable company ID, an exact hostname you control and a unique unused loopback API port. Replace the fictional values below. Prepare a dedicated organizer inbox and [HTTPS mail relay](ORGANIZER.md#configure-a-real-deployment).

   ```sh
   npm run company -- onboard harbor harbor.example.invalid 4510
   npm run company -- status harbor
   ```

   The prompts hide the organizer address, relay URL and token. For unattended installation, supply `ORGANIZER_EMAIL`, `OTP_DELIVERY_URL` and `OTP_DELIVERY_TOKEN` privately to the command. Settings stay in the company's `settings.private.json` at mode `0600`. An optional `site.local.json` supplies [public defaults](CUSTOMIZATION.md). Use `relay-ca.pem` only for a trusted public CA certificate. Preserve `instance.private.json` and the corresponding storage together. No secrets belong in command arguments or the web registry.

   If the initial build fails, correct the problem and retry with exactly the same ID, host and port. Saved mail settings take precedence on retry. For a registered site, use `start harbor` to reuse its stack. Run `list` first if registration may have succeeded.

4. A pending site cannot serve public requests. Publish the DNS TXT record printed by onboarding. Point the hostname at the shared HTTPS front end and install its certificate. Verify domain ownership, TLS and the company-specific API. For an existing site that is moving, [stage the move](#move-a-free-event-site) before activation.

   ```sh
   npm run company -- challenge harbor
   npm run company -- verify harbor
   npm run company -- status harbor
   ```

5. Share the organizer URL privately. Verify delivery to the intended inbox. The organizer can [publish a site, create a free event and invite staff](ORGANIZER.md#publish-your-first-free-event), then [delegate company roles](ORGANIZER.md#delegate-company-access). The operator retains control of routing, storage, backups and certificates.

For several companies, use [batch provisioning and web replicas](REPLICAS.md). An operator can review a private plan, apply missing stacks and share routing decisions without mounting the entire registry on each web process.

## Manage organizations

| Operator command after `npm run company --` | Use |
| --- | --- |
| `list` | List registered organizations, routing status and certificate expiry. |
| `status harbor` | Check the private stack, database binding, saved and running settings, organizer access, publication, event and gate counts. Follow the next step for the route. Verify public HTTPS and actual inbox delivery separately. |
| `start harbor` | Start the original services or reapply reviewed private changes. |
| `usage harbor` | Sample CPU, memory and PostgreSQL storage for this organization. |
| `usage harbor --sample sale` | Export one timestamped JSON sample for [monthly comparison](#compare-measured-and-actual-costs). Choose `idle`, `sale` or `entry`. |
| `backup harbor` | Create a [private snapshot](COMPANY_OPERATIONS.md#back-up-and-restore-a-company). Protect the archive and manifest as sensitive data. |
| `renew` | Run the [certificate checks](COMPANY_OPERATIONS.md#issue-and-renew-certificates) for all due active organizations. |
| `suspend harbor` and `resume harbor` | Block new web requests for planned maintenance or an emergency. Resume requires a fresh TXT proof, valid TLS and a ready API. |

Suspension blocks callbacks and scanner synchronization. It leaves the private API and background workers running. Coordinate downtime and [synchronize gates](VENUE_SCANNING.md) first. Use `stop harbor` only on a pending or suspended organization. Keep financial account setup and provider pilots in the [separate operator workflow](COMPANY_OPERATIONS.md#configure-the-website-and-sign-in).

## Estimate isolated hosting costs

`npm run company -- usage harbor` samples one running Docker project. CPU is reported in cores and memory in GiB. PostgreSQL size includes retained recovery databases. To model a monthly estimate, supply `HOSTING_RATES_JSON` in the operator environment. These numbers illustrate the input format only.

```sh
HOSTING_RATES_JSON='{"currency":"USD","core":10,"ramGiB":5,"diskGiB":2,"shared":3}' npm run company -- usage harbor
```

Multiply sampled cores by `core`, RAM GiB by `ramGiB` and PostgreSQL GiB by `diskGiB`. Add `shared` once for the organization's monthly share of other costs. All rates use the same currency. This assumes the sample holds for the whole month. Measure during idle periods, sales and scanning. Compare with actual host, disk, backup, network, email and support costs before changing isolation or setting a price.

## Compare measured and actual costs

Use [the synthetic two-company example](../examples/hosting-costs.json) to check the calculation after `npm ci` and `npm run build`. The comparison reads JSON from standard input and writes JSON to standard output. It works offline without a Docker socket, operator registry or billing account.

```sh
npm run --silent hosting:compare < examples/hosting-costs.json
```

The example models USD 26.30 across both companies. The invented hosting expenses total USD 27.50 and support adds USD 5.50. These numbers exercise the calculation only. Keep `source` set to `synthetic` for simulations.

### Collect the inputs

1. Keep a private copy of the input file outside the checkout. Use a separate report for each UTC calendar month and currency. Set `source` to `operator` for your own figures. Supply the same five monthly rate fields as `HOSTING_RATES_JSON`. Include each company's shared infrastructure allocation once in the model's `shared` rate. Track support separately.
2. On the operator host, run the appropriate command **during** each workload. Use the private registry setup above. Collect at a consistent interval within each window, including quiet periods. Repeat for every company. Add the resulting JSON objects to the corresponding company's `samples` array, leaving IDs and UTC timestamps unchanged.

   ```sh
   npm run --silent company -- usage harbor --sample idle
   npm run --silent company -- usage harbor --sample sale
   npm run --silent company -- usage harbor --sample entry
   ```

3. For each company, enter the number of `minutes` spent in each workload over the whole month. Count each minute once. If sales and entry overlap, choose one consistent classification and sample the combined load under that label. The [P5.2 load trial](LOAD_TESTING.md) identifies workloads to exercise. Its latency numbers alone cannot supply these resource measurements.
4. Enter each company's actual monthly spending in major currency units. Use allocated amounts for shared expenses. Include `host`, `disk`, `backup`, `network`, `email` and `support`. Reconcile those amounts with invoices and staff records. Use zero only for a confirmed zero expense, such as storage already included in the host cost. Leave unknown expenses null. Never place invoice contents, contact details or credentials in this file.

### Interpret the report

Each window reports sample count, mean and highest observed CPU cores, RAM GiB and PostgreSQL GiB. The monthly model weights each mean by that window's share of the month's minutes, applies the supplied rates and adds `shared` once per company. A positive `hostingMinusModel` means observed hosting expenses exceeded the model. `actualTotal` includes support. Values are estimates rounded to six decimal places for comparison. The report cannot change invoices or provision resources.

- Exit **0** means every company has all three measured windows, full time coverage and complete expenses. Confirm the input source and sample quality before using results.
- Exit **2** gives a partial report. Read each company's `missing` list. Unmeasured windows, zero or missing durations, uncovered time and unknown expenses leave affected results and combined totals null. Retain isolated stacks while the evidence is incomplete.
- Exit **1** means invalid input. Check the schema, calendar month, duplicate timestamps, company assignments, currencies, durations and nonnegative numbers. Supply at most 16 MiB. Correct the inputs and rerun.

## Move a free-event site

For different servers use the [protected transfer and rollback guide](MIGRATION.md). The local rehearsal above exercises both workflows using separate Docker projects on one machine.

This is an offline copy between two trusted installations controlled by the same operator on one Docker host. Use the same release, hostname, public defaults and single organizer inbox. Both sides must have already been initialized. For a new destination, run the appropriate installer privately and leave public routing closed. Set `SELF_HOST_DIR` explicitly to the guided installation and retain the two company environment variables above.

Use only the guided mail settings for this operation. Sites with paid tiers, charges, hosted payments, pending settlements, provider identity checks or external issuers need a separate migration plan. Never load an archive supplied by an untrusted party. The commands take their own fresh snapshot. They do not merge records.

1. [Retire all scanners](VENUE_SCANNING.md#retire-scanners-before-moving-servers) while connected, then pause public traffic. Keep protected backups of both installations and the original routing settings. Suspend the managed route if active. Skip suspension if already pending or suspended.

   ```sh
   npm run company -- suspend harbor
   npm run company -- stop harbor
   npm run setup -- stop
   ```

2. Choose **one** direction. The operator command locks both installations, starts their existing PostgreSQL containers and validates the source and destination. It restores a fresh snapshot into a separate database, compares data, clears sign-in state and passkeys, and changes the binding on that copy only.

   | Direction | Stage an inactive copy | Select it after review |
   | --- | --- | --- |
   | Guided self-hosting to managed | `npm run company -- stage-managed harbor` | `npm run company -- switch harbor DATABASE` |
   | Managed to guided self-hosting | `npm run company -- stage-self-host harbor` | `npm run setup -- switch DATABASE` |

   Record the source backup ID, prior destination database and new `recovery_…` name. Use that new name for `DATABASE`. Staging leaves both applications stopped and both original databases selected. Check available space and review the copy before switching. The identity secret for existing records follows the copy in the private instance file. Mail credentials, application passwords and provider settings stay with their respective installations.

3. Select the copy using the command above. Keep the source stopped. Confirm site settings, administrator and team access, tickets and admission history. Point the HTTPS proxy to the selected web service. For managed hosting, use `verify` for a pending route or `resume` for a suspended route after refreshing its TXT record. For self-hosting, keep the managed route unavailable and run `npm run setup -- status`. Sign in again, re-register passkeys and invite the gate team again before reopening.

4. If validation fails, leave traffic paused. Check `npm run company -- databases harbor` or `npm run setup -- databases`. Stop the destination before switching back to its previous selection. Reconcile any writes before restarting the source and restoring its original route. Keep both databases and private files until the team confirms recovery. Never run both copies against live traffic.
