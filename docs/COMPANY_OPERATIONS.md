# Single-host company operations

For one team on a dedicated server, use [guided self-hosting](SELF_HOSTING.md). The commands below manage a shared web installation. Keep each installation’s private directory separate.

A platform operator can run a dedicated API, PostgreSQL database and Redis instance for each company on one Docker host. The shared web process runs on the same host and reaches each API through its own loopback port. The [routing guide](COMPANIES.md) explains hostname matching, private API origins and the managed registry.

This workflow uses production-mode authentication and persistent data. It defaults to free tickets with simulated charges disabled. It disables demo seeding, preview codes and sandbox resets. It does not create cloud infrastructure, change public DNS or send invitation emails.

For guided free-event onboarding, start with the [managed hosting guide](MANAGED_HOSTING.md). Use `onboard` for a new team with a mail relay, `status` for setup progress and `usage` to [estimate hosting costs](MANAGED_HOSTING.md#estimate-isolated-hosting-costs). The lower-level `provision` workflow below also supports custom provider settings.

Use `npm run company -- accounts` for an overview of [optional subscriptions](SUBSCRIPTIONS.md) and per-currency balances. The command runs on the operator host. Each managed API can read its own hosting directory. Keep the [private billing snapshots and receipt bindings](SUBSCRIPTIONS.md#back-up-the-operator-records) with the instance backups. The database backups below cover ticketing data separately. Use `billing-restore ID` to recover a missing hosting account file without switching databases or closing the site.

## Rehearse locally

Install Node.js 22, Docker with Compose v2 and OpenSSL. Use a local Docker Unix socket. Run the following from the repository root.

```sh
npm ci
npm run build
npm run test:company
npm run test:signin
npm run trial:disaster
npm run trial:disaster -- --gap
```

The first drill creates two disposable stacks. It issues a ticket, records admission, restores the first company's database, switches back and confirms the other company remains available. It also rejects damaged and mixed-company backups. The second uses a local HTTPS server, temporary certificates and simulated DNS and email. The [host loss drills](DISASTER_RECOVERY.md) replace both companies and check recovery with a current backup and one missing draft. All four checks run without live provider credentials. The test stacks and temporary data are removed on completion.

After initializing the registry, use [batch provisioning](REPLICAS.md#prepare-a-batch) for a local Docker host or [private company deployments](CLOUD_PROVISIONING.md) for separate Terraform targets. The stack, billing and database commands below operate on local Docker installations.

## Provision a persistent company

Use a dedicated operator account. Export variables in its environment. The CLI does not load a project `.env` file. Keep the registry and the private state in separate directories outside the checkout. Only the registry directory belongs on the web service's read-only mount.

```sh
umask 077
base="$HOME/.local/share/fairfirst"
mkdir -p "$base/routes" "$base/state"
export COMPANY_ROUTES_FILE="$base/routes/companies.local.json"
export COMPANY_STATE_DIR="$base/state"
unset COMPANY_ROUTES_JSON
npm run company -- init
npm run company -- provision harbor harbor.example.invalid 4510
npm run company -- list
```

Run `init` once per installation. Substitute a unique company ID, hostname and unused loopback port from 1024 to 65535. The fictional hostname in the example cannot be activated with public DNS. Each company gets its own Docker network, storage volume and generated credentials. PostgreSQL and Redis have no host ports. Only the API listens on the selected loopback port.

The CLI creates a pending route after the API passes a company-specific readiness check. If provisioning fails before registration, correct the cause and retry the same command with the same arguments. Keep the generated state directory. For a registered company, `start` uses the existing image and retained storage. It refuses to silently replace a missing initialized database.

### Configure the website and sign-in

Each company has a directory such as `$COMPANY_STATE_DIR/harbor`. Keep the state directory and company directories at mode `0700`. The following files may be prepared before provisioning or updated before `npm run company -- start harbor`.

| File | Contents |
| --- | --- |
| `site.local.json` | Optional [public site defaults](CUSTOMIZATION.md) in the format of `site.example.json`. Published settings take precedence. |
| `settings.private.json` | Optional private JSON object at mode `0600`. Use the keys `ORGANIZER_EMAIL`, `OTP_DELIVERY_URL` and `OTP_DELIVERY_TOKEN` from the [sign-in guide](ORGANIZER.md#configure-a-real-deployment). Supply both relay values together. Real sign-in requires a working relay. |
| `instance.private.json` | Generated secrets, project identity and database selection. Protect this file and retain a separate secure backup. Do not edit it or distribute it to the web process. |

For [hosted identity verification](IDENTITY.md), add `IDENTITY_SMS_URL` and `IDENTITY_SMS_TOKEN` or `IDENTITY_KYC_URL` and `IDENTITY_KYC_TOKEN` to that company’s `settings.private.json`. Each method is optional. Configure its relay to return results to `/api-proxy/webhooks/identity` on the company’s HTTPS site.

For the [provider rehearsal](DEPLOYMENT.md#provider-sandbox-checks), provision a separate test company. In its `settings.private.json` set `PROVIDER_PILOT` to the string `"true"`. Configure a mail relay, Stripe test credentials or both. The setting defaults to `"false"`. Leave it disabled for each live company.

Automatic hosting payments have a [separate sandbox rehearsal](HOSTING_COLLECTION.md). Hosting test credentials belong only in the private billing process. Keep them out of company settings, ticket webhooks and container environments.

For a [primary checkout pilot](DEPLOYMENT.md#customer-sign-in-and-primary-checkout), add `PAYMENT_PROVIDER` set to `stripe`, `STRIPE_SECRET_KEY` and the endpoint's `STRIPE_WEBHOOK_SECRET` together in that company's `settings.private.json`. The CLI derives `WEB_ORIGIN` from the registered HTTPS hostname. Each company should use its own account and webhook endpoint. Apply private changes with `npm run company -- start harbor`, replacing `harbor` with the company ID. Reconcile outstanding attempts before changing accounts or switching databases.

Use the same `COMPANY_ROUTES_FILE` for the web service and leave `NEXT_PUBLIC_API_BASE_URL` empty. A web process in a separate network namespace cannot use these loopback addresses. For an independently hosted API, use [manual registration](COMPANIES.md#register-and-activate). The stack and database commands apply only to companies created with `provision`.

## Issue and renew certificates

Publish the TXT record shown by `provision` or `npm run company -- challenge harbor`. Keep the record in place. Point the hostname at the intended HTTPS front end.

- If a provider already serves a valid certificate, use `npm run company -- verify harbor`.
- To request a certificate through your own provider integration, set `COMPANY_CERTIFICATE_HOOK` to the absolute path of a trusted executable and run `npm run company -- issue harbor`. Initial issuance is limited to pending sites.
- Schedule `npm run company -- renew` daily using the operator's scheduler. Run from the project root with the same registry and hook settings. Monitor its exit code.

For example, this cron entry runs the check at 03:15 on a host with Node on the scheduler's `PATH`. Adjust the checkout directory and executable paths. Omit `COMPANY_CERTIFICATE_HOOK` for provider-managed rotation. No scheduler is installed by the CLI.

```cron
COMPANY_ROUTES_FILE=/srv/ticketing/routes/companies.local.json
COMPANY_CERTIFICATE_HOOK=/srv/ticketing/bin/issue-certificate
15 3 * * * cd /srv/ticketing/app && /usr/bin/node scripts/company-admin.mjs renew
```

The hook receives one argument, the validated hostname. It inherits only `PATH` and `HOME`. It must obtain and install the certificate, reload the HTTPS front end and exit successfully within 120 seconds. Use a private provider configuration accessible to that executable. No provider credentials belong in the registry or command arguments.

The renewal command checks active registrations with 30 days or less remaining, including those past their recorded expiry. It skips pending and suspended sites. If the edge already serves a newer certificate, it checks the new one directly. Otherwise it calls the configured hook after checking DNS and API readiness. The registry accepts only a later expiry after validating the TXT record, actual TLS hostname and chain, and the scoped API again. A failure leaves that entry unchanged, reports the affected company ID and returns a failing exit code. Successful updates for other companies are preserved.

## Back up and restore a company

```sh
npm run company -- backup harbor
npm run company -- restore harbor BACKUP_ID
npm run company -- databases harbor
```

Replace `BACKUP_ID` with the ID printed by `backup`. `backup` prints an ID and creates `<backup-id>.dump` and `<backup-id>.dump.json` in the company's private directory. This is a PostgreSQL snapshot of the selected company database. Sessions and pending authentication challenges are excluded. Redis, operator files, browser queues and changes after the snapshot are outside the archive.

**Treat backups as sensitive.** They contain customer data, event signing material and financial records. Store the archive and its manifest together in protected, encrypted backup storage. The checksum detects corruption. Restore only archives from a trusted source. The local copies are unencrypted. Manage retention and disk space independently.

`restore` checks the archive's company ID and checksum, loads a **new** database and validates its installation scope and empty sign-in tables. It prints a database name beginning with `recovery_`. The selected database continues serving traffic. Verify the restored records against the snapshot time before switching.

### Switch over or roll back

1. Stop sales and new admissions. Synchronize each scanner and reconcile outstanding payments, refunds, transfers and gate entries against the snapshot. Restoring an earlier snapshot can make a previously scanned ticket appear unused.
2. Run `npm run company -- suspend harbor`. This blocks public requests including callbacks. Take a final backup and record the selected database name from `databases harbor`.
3. Run `npm run company -- switch harbor <recovery-database>`. The CLI requires a suspended or pending site and a different database listed for that company. It stops the API, clears sessions, outstanding codes and registered passkeys in the destination, then checks the restarted service. Users must sign in again and re-register passkeys.
4. Review the restored roles, gate assignments and transaction history before reopening. Reconcile anything that occurred after the snapshot. Database changes can restore old access grants. The API runs background maintenance even while routing is suspended.
5. To roll back, use `switch` with the previous database name while the site remains closed. A failed switch leaves the registration closed. Check `databases` and use `start` for the last confirmed selection. Keep both databases until reconciliation is complete.
6. Publish the new TXT record from `challenge harbor` and run `npm run company -- resume harbor`. Confirm the site, staff access and [gate recovery](VENUE_SCANNING.md) before admitting guests.

`npm run company -- stop harbor` stops a suspended or pending stack and retains its volume. `npm run company -- start harbor` brings it back. Neither automatically reopens the public site. This procedure covers individual company recovery on an available host. For loss of the operator host, prepare [protected checkpoints](DISASTER_RECOVERY.md#prepare-protected-checkpoints) in advance. A full [independent-host rehearsal](DISASTER_RECOVERY.md#recover-on-a-clean-machine) and distributed cloud failover remain open.
