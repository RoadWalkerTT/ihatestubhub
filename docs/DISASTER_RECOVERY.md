# P5.3 · Recover a managed operator host

Use this procedure when the registry, operator files and database volumes are lost together. It covers managed companies provisioned by the [company CLI](COMPANY_OPERATIONS.md) on a single operator host. Use [database restore and switch](COMPANY_OPERATIONS.md#switch-over-or-roll-back) if the original storage is available. The [guided installer](SELF_HOSTING.md) has its own recovery procedure.

## Run the local rehearsal

Use Node.js 22 or later and a local Docker engine with Compose v2. Run from the repository root.

```sh
npm ci
npm run build
npm run trial:disaster
npm run trial:disaster -- --gap
```

Each command provisions two disposable companies on loopback, sells free tickets and records signed admissions. It encrypts a small copy of the registry, private settings, PostgreSQL archives and billing records. The test retains the key, last acknowledged writes and simulated scanner queues separately in memory. It removes its source containers, volumes and operator directory, rebuilds on fresh storage and starts a new registry reader and web process. It uses synthetic identities and simulated DNS, certificate and inbox checks. Keep the terminal open until the final JSON reports `cleaned: true`.

- The first run must reopen only the formerly active company. It checks the other company and an unknown host still receive HTTP 421. It also checks that the recovered administrator, buyer and gate worker need fresh sessions, and that an unused login code no longer works.
- The second run saves one extra draft after backup. It must recover exactly the earlier inventory, identify revision 1 instead of the acknowledged revision 2 and leave both routes closed. It stops before API startup. Success here means the test detected the known loss.
- A nonzero exit means a failed check or cleanup. Share only aggregate results. A complete backup set includes event signing material, customer data, private settings and payment records. Never attach backups or logs containing credentials to an issue.

## Local results

Both scenarios passed locally with the code in `879fba6`, Node.js 26.3.0, Docker Desktop with Engine 29.10.2, PostgreSQL 17, Redis 7 and a production web build. The rehearsal removed its disposable projects, volumes and private files after each run.

| Scenario | Both databases ready | Both private APIs ready | End of measurement | Known missing writes |
| --- | ---: | ---: | --- | ---: |
| Current checkpoint | 9.494 s | 23.289 s | Site reopened at 24.316 s | 0 |
| One newer organizer draft | 10.884 s | Kept stopped | Loss detected at 11.326 s, both sites closed | 1 |

The current checkpoint preserved two orders, four tickets, one paid invoice and one open invoice. The other company could not reuse the paid invoice's receipt. Two admissions survived the restore. Replaying both offline scans twice produced exactly two additional admissions. All four signatures verified and both scanner queues reached zero. The suspended company stayed closed.

The clock starts just after the last successful request and includes source teardown. The recovery run ends on the first successful request for the correct company through the replacement website. The stale run ends on detection and confirmation of closed routes. Earlier checkpoint creation, host procurement, operating system installation, public DNS propagation and operator response time are outside these intervals. Both runs reuse one Docker engine and its build cache. These measurements apply only to the local fixture.

A follow-up run on 2026-12-22 UTC reopened the active site in 23.958 s with no observed lost writes. Each company retained two tickets and one signed admission. Each restored queue then added one admission and drained to zero. A separate stale checkpoint run detected one missing draft revision in 9.414 s and kept both sites closed. A repeat using `de3ac97` after the routing and gate changes reopened in 23.629 s. It recovered the same ticket and admission counts and again reported zero missing writes. The missing-draft scenario took 9.330 s to detect and refused to reopen either company. Both runs confirmed cleanup. The [operator runbook](OPERATIONS.md#managed-host-recovery) covers the decision to reopen.

## Prepare protected checkpoints

1. Record the application revision, PostgreSQL version, company IDs, intended route states, latest acknowledged writes and independent payment and gate records outside the operator host. Include any suspension, access revocation or cancellation made after the last backup. Arrange a maintenance window. This checkpoint procedure interrupts service and reads every covered table. Set a backup frequency and retention policy appropriate to the loss the team can tolerate.
2. Finish any migration first. Stop provisioning, billing timers, callbacks and other writers. Pause sales and admissions. Sync every reachable scanner. Keep an independent list of devices, pending counts and unsent scans. Never clear scanner storage to resolve a mismatch. Save the private registry, including intended suspensions, before closing active routes.
3. For each managed company with hosting support, refresh the [billing snapshot](SUBSCRIPTIONS.md#storage-and-recovery), then stop the stack and take a checkpoint. Substitute the company's ID for `harbor`. The example assumes an active route. Skip `suspend` for a pending or already suspended registration.

```sh
npm run company -- billing-backup harbor
npm run company -- suspend harbor
npm run company -- stop harbor
npm run company -- checkpoint harbor
```

The checkpoint prints a backup ID. It starts only PostgreSQL, compares the inventory before and after the dump, verifies the operator files and stops PostgreSQL. Ordinary `backup` files alone lack the private checkpoint record. Keep this complete set together while writers are stopped.

| Location | What to protect |
| --- | --- |
| Separate private registry backup | The original registry and independent record of which routes may reopen |
| State root | All `receipt-*.private.json` reservations, including claims interrupted before the ledger commit |
| Each company directory | `instance.private.json`, configured `settings.private.json`, `site.local.json`, `relay-ca.pem` and `billing-delivery.private.json` where present |
| Each company's billing files | `hosting/account.json`, `billing-head.private.json` and the selected `billing-<revision>.private.json` |
| Each company's checkpoint | The matching `<id>.dump`, `<id>.dump.json` and `<id>.checkpoint.private.json` |
| Separate operational records | Host provisioning, ingress and TLS configuration, relay deduplication, provider records, secret recovery procedures and the version of the code |

Use authenticated, encrypted storage on an independent system. Keep the decryption key separately accessible to authorized operators and test retrieval. The CLI produces **unencrypted local files**. Local digests detect inconsistencies but cannot establish who supplied a backup. Restore only trusted material. Preserve an immutable copy for retries. Once the protected copy is verified, restart the source with `start` and follow normal DNS and TLS verification for previously active routes if service is continuing.

## Recover on a clean machine

1. Start the outage clock, fence the old host and prevent simultaneous writers. Keep ingress, callbacks, timers and provisioning disabled. Use the same trusted application revision, PostgreSQL 17, a local Docker engine and the same unused loopback ports. Build the checkout. Prepare [separate registry and state directories](COMPANY_OPERATIONS.md#provision-a-persistent-company) with mode `0700`. Set `COMPANY_ROUTES_FILE` to a **new file path**. Skip `init`, `provision` and `apply`.
2. Restore the state root and each company directory from the matching set. Keep private directories at `0700` and private files at `0600`. Within the private company directory, the API needs read access to `hosting/` at `0755` and its `account.json` at `0644`. Keep the saved registry in a separate private location outside the web mount. Use canonical absolute paths. Never restore stale locks, pending receipt inputs or migration markers as a shortcut around an interrupted operation.
3. Recover the registry once. Replace the path and backup ID in the example. Run the last two commands for every provisioned company.

```sh
npm run company -- recover-registry /private/backup/registry.private.json
npm run company -- recover-host harbor BACKUP_ID
npm run company -- databases harbor
```

The new registry keeps pending sites pending, suspends all other sites, discards previous verification times and generates fresh challenges. Use new [registry reader credentials](REPLICAS.md) on all replicas. Verify each public route is still closed.

`recover-host` checks the company, project, settings, ledger, receipt reservations, checkpoint and dump. It refuses existing containers or a matching data volume. It builds the API image and restores the selected database into new storage. It compares row counts and aggregate fingerprints across 22 tables, clears sign-in state including passkeys and compares again excluding only the reset passkey fields. Only the recovered database is selectable. Older database selections, Redis state, pending sign-ins and browser queues are outside this restore.

**Keep the API stopped until the data agrees.** Compare the selected database with independent order, ticket, gate, access and payment records. Check the billing revision, scheduled changes, invoice balances and delivery acknowledgements. Reconcile provider-side payments, refunds, disputes and callbacks before restarting workers. An internally consistent snapshot can still be stale. If records are missing, keep routes closed, preserve the evidence and recover a newer copy or resolve each discrepancy using independent records. The rehearsal has an independent record of every synthetic write. A live operator needs equivalent external evidence to claim zero loss.

If recovery fails, leave the original backup intact. Inspect settings, disk space, Docker and the matching snapshot. A failed restore can leave partial private storage. Preserve it for diagnosis and retry with a clean target and fresh copies of the original files. The command never removes existing volumes.

## Reopen one company at a time

1. After data reconciliation, run `npm run company -- start harbor`. This starts Redis and the API, including background maintenance. Keep the public route closed. Verify the private API, site identity, organizer roles and order ownership. Require fresh sign-in and passkey registration.
2. Use controlled private access for [scanner reconciliation](VENUE_SCANNING.md#rehearse-recovery-before-opening). Match signed admissions, sync outstanding scans and check duplicate retries, conflicts and pending counts against each device. Stop if a missing scan could permit a second admission.
3. For a company approved to reopen, run `npm run company -- challenge harbor`, publish the new TXT record and confirm HTTPS. Run `npm run company -- resume harbor` and verify the correct public site. Keep previously suspended, pending and unknown hosts closed. Re-enable authorized callbacks and timers only after reconciling queued work. Confirm that retries create no duplicate payments or admissions.
4. Record the last good response, recovery point, first verified response, known missing writes and any unknown interval. For the independent-host trial, repeat with separate hardware, off-host backup retrieval, public DNS and TLS, real test inboxes and physical scanners. Report recovery time and loss separately for each company.
