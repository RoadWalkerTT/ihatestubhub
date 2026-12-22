# Production runbook for self-hosted and managed sites

All releases before v1.0 are **Beta**. Use this runbook to decide whether to open a sale or a gate and how to recover an installation. Keep unverified features disabled and record outstanding [launch checks](../ROADMAP.md#v100--production-readiness-for-self-hosting-and-optional-hosting) per deployment.

## Select the installation

Run commands from the trusted release checkout as the original operator. Replace `harbor` with the registered company ID and uppercase placeholders with values from that installation. Confirm the hostname, company, selected database and backup location before making changes. Keep private files outside the checkout and web root.

| Installation | Before opening | Close and restart |
| --- | --- | --- |
| [Guided free site](SELF_HOSTING.md#operate-the-installation) | Use the same `SELF_HOST_DIR` throughout. Run `npm run setup -- status` and `npm run setup -- verify-public` for a fresh organizer login over trusted HTTPS with a second network. | Close the proxy. Run `npm run setup -- stop`, then `npm run setup` to restart the saved selection. |
| [Guided paid pilot](PAID_SELF_HOSTING.md#connect-https-and-verify-a-fresh-sign-in) | Separate hostname, `PILOT_DIR`, port and services. Run `npm run setup -- pilot status` and `npm run setup -- pilot verify-public`. Stripe test mode only. No database switch, migration or conversion to live payments. | Close only the pilot proxy. Run `npm run setup -- pilot stop` and later `npm run setup -- pilot start`. Confirm the free site still works. |
| [Managed company](MANAGED_HOSTING.md#manage-organizations) | Select the correct `COMPANY_ROUTES_FILE` and `COMPANY_STATE_DIR`. Run `npm run company -- list` and `npm run company -- status harbor`. Check the company's own API, database and Redis. Test each public origin separately. Schedule [certificate checks](COMPANY_OPERATIONS.md#issue-and-renew-certificates) daily. | Run `npm run company -- suspend harbor` for an active site. This blocks callbacks and scanner sync. Workers continue until `npm run company -- stop harbor`. Use `npm run company -- start harbor` after reconciliation. Keep the route closed until verified. |

## Before a sale or gate shift

1. Identify who can pause sales, stop entry, reconcile payments and reopen each site. Agree on maximum outage and acceptable data loss. Rehearse a fresh install, restart, backup and restore. [Release-to-release upgrades](FRESH_INSTALL.md#release-upgrades-after-v100) start with the first release after v1.0.
2. Verify public DNS, certificate trust, exact Host forwarding for the website and `/api-proxy`, and private access to backend services. Test real inbox delivery, sign-in, permitted actions and logout separately as organizer, customer and assigned staff. Check that unknown hosts and another company's sessions cannot access the site. Stop on any mismatch.
3. **For paid sales**, rehearse [direct and lottery purchases](DEPLOYMENT.md#purchase-through-admission) with synthetic events and a dedicated sandbox on the intended deployment path. Test cancellations, expiry, a missed callback, signed redelivery, refunds and disputes. For a successful single-seat purchase require one matching charge, order, ticket and signed admission after retries. Use a separate sales deployment, disable pilot and demo modes, run `npm run check:readiness` privately and complete the [launch checklist](DEPLOYMENT.md#production-go-live-checklist). Keep live sales closed pending provider and security review.
4. Test the [actual readers](VENUE_SCANNING.md#check-the-scanner-before-a-shift) over HTTPS at the venue. Verify gate assignment, clock, fresh pass, wrong gate, duplicate rejection and the offline drill. Confirm attendance and every queue. Pause entry if a pass may be accepted twice.

## When a check fails

For planned downtime, stop new sales and entry first. Sync scanners while reachable. In an incident, isolate affected traffic immediately and preserve unsent queues. Record the last successful response, affected companies and latest acknowledged writes independently of the host. Keep credentials, payment references, pass data and personal details out of reports.

| Symptom | Action and evidence required to resume |
| --- | --- |
| Wrong company, HTTP 421 or 503 | Keep incorrect routes closed. For 421 check hostname, activation, suspension and TLS expiry. For 503 check the [registry reader](REPLICAS.md#check-operation-and-recovery), private connectivity and each replica's current credentials. Restore authoritative routing. Verify both replicas serve only the intended company and suspended sites remain blocked. |
| Payment missing or uncertain | Preserve the hold and check the provider account, amount, currency and order ownership. Retry a lost direct response with the same request ID and selection. Use **Tickets → Check payment** or resume the lottery claim. Repair the callback route and redeliver the original signed event. Reconcile **Finance**, provider and wallet before another sale. [Checkout recovery](DEPLOYMENT.md#recover-an-interrupted-checkout) |
| Late charge, refund or dispute | For a direct payment first confirmed after expiry, expect a refund obligation and no ticket. Check the original charge and refund status before manual action. An exchange dispute freezes the unreleased seller settlement. Ticketing processes dispute opening only. Keep the hold under manual review. [Recovery tests](DEPLOYMENT.md#payment-recovery-tests) |
| Scanner disconnected | Pause admission unless the venue accepts provisional entry through a single prepared offline lane. Keep the tab and local storage intact. Stop if a scan cannot be saved. On reconnect, sync each event and reconcile retained duplicates, rejections and attendance with the supervisor. [Gate recovery](VENUE_SCANNING.md#during-a-network-outage) |
| Hosting invoice mismatch | Pause the billing scheduler. Compare `npm run company -- account harbor` with independent receipts and delivery acknowledgements. [Recover a missing ledger](SUBSCRIPTIONS.md#recover-a-lost-account-file) only from the matching revision. Ticket restores leave billing separate. [Automatic collection](HOSTING_COLLECTION.md#recover-a-payment) is limited to synthetic pending sandbox companies. Run `npm run company -- collection-sync harbor` only in that pilot. |

## Restore without losing newer writes

**Keep the original volumes and protected backups.** Encrypt archives off-host. Local dumps contain sensitive records and signing material. Preserve the matching manifest, private settings, assets and release. Redis and unsent browser queues fall outside database backups.

| Failure | Procedure |
| --- | --- |
| Guided database, original host | [Rehearse alongside the current database](SELF_HOSTING.md#back-up-and-rehearse-a-restore) with `npm run setup -- backup`, `npm run setup -- restore BACKUP_ID` and `npm run setup -- databases`. Compare counts and intervening writes. For a switch, close the proxy, stop, take a final backup and run `npm run setup -- switch DATABASE`. |
| Managed database, original host | [Restore alongside the original](COMPANY_OPERATIONS.md#back-up-and-restore-a-company) with `npm run company -- restore harbor BACKUP_ID` and inspect `npm run company -- databases harbor`. Suspend an active route, take a final `npm run company -- backup harbor` and reconcile changes before `npm run company -- switch harbor DATABASE`. The switch starts workers. |
| Managed operator host lost | Use the [clean-host procedure](DISASTER_RECOVERY.md#recover-on-a-clean-machine) below. Ordinary database dumps alone lack the required checkpoint. |

### Managed host recovery

1. **Prepare before host loss.** Pause all writers, timers and callbacks, reconcile devices and save the registry with original route states. For billing-enabled companies run `npm run company -- billing-backup harbor`. Suspend active routes, stop each company, then run `npm run company -- checkpoint harbor`. Save the [complete matching set](DISASTER_RECOVERY.md#prepare-protected-checkpoints) off-host, including receipt reservations and billing revisions.
2. **Recover privately.** Fence the old host. Restore matching state to clean storage with the same revision and PostgreSQL 17. Use a new registry path and fresh reader credentials. Skip initialization and provisioning. Run `npm run company -- recover-registry /private/backup/registry.private.json` once with the protected copy's path, then `npm run company -- recover-host harbor BACKUP_ID` per company. Check the selected database and closed routes.
3. **Reject stale copies.** Compare restored records with independent evidence of orders, ticket ownership, access revocations, provider activity, signed admissions and billing changes. Keep workers stopped on any gap. Recover a newer copy or explicitly reconcile each discrepancy. Switching back cannot merge changes.
4. **Reopen one company at a time.** Start the reconciled API privately. After any database switch or host recovery, require fresh sign-in and passkey registration. Check staff assignments and scanner queues. For a previously active managed site run `npm run company -- challenge harbor`, publish the fresh TXT proof, validate TLS and run `npm run company -- resume harbor`. Preserve prior suspensions and pending routes. Recheck public access and replay queued work without duplicates before resuming sales, entry and timers. Record the first verified response, missing writes and unknown intervals.

## Move between servers

[Separate-server migration](MIGRATION.md) supports mail-enabled free sites only, with a compressed dump up to 128 MiB. Keep the hostname and release consistent. Reconcile and retire every scanner. Close traffic and stop both sites. Verify the copy privately before committing. [Paid migration](PAID_MIGRATION.md) remains a simulation.

Before commit, stop the activated destination and [roll back](MIGRATION.md#roll-back-before-committing) there with `npm run company -- move-rollback harbor ID` or `npm run setup -- move-rollback ID`. Privately return the matching release to the packed source and run `npm run setup -- move-reopen ID` or `npm run company -- move-reopen harbor ID` there. Verify original tickets and admissions and invite staff again. If records changed, keep both sites closed. After commit, keep the old source stopped and plan a fresh migration for any return.

## What has been measured

| Exercise | Observed result | Remaining deployment check |
| --- | --- | --- |
| [P1.4 fresh host](FRESH_INSTALL.md#hong-kong-vm-results) | Hong Kong VM, 2 vCPUs and 8 GB. Cold free install through restart, backup, restore and cleanup took 313 s excluding provisioning and tools. | Repeat with an unaided operator, final DNS and real mail. |
| [P0.4 paid pilot](PAID_SELF_HOSTING.md#cloud-purchase-results) | One assisted USD 1 sandbox purchase over public HTTPS with PostgreSQL and Redis. One ticket survived restart and signed replay. A [separate PGlite trial](PAID_SELF_HOSTING.md#public-trial-results) verified a missed callback and a dispute hold. | Verify the final domain, relay, recovery and disputes there. Complete P0.5 physical entry for both sales paths. |
| [P3.5 free migration](FIELD_REHEARSAL.md#local-reference-run) | Two synthetic tickets on one Docker host. Private verification at 22.245 s. Verified rollback took another 17.764 s, for 40.009 s total. | Measure transfer, routing and rollback between independent servers with physical devices. |
| [P5.2 local bursts](LOAD_TESTING.md#local-measurements) | Six runs on one 32 GiB M5. Across two companies and two web replicas, waves reached 1,000 visitors, 500 lottery entries, 100 buyers and 50 simulated scanners. Registration p95 was 257–294 ms, direct callbacks 221–294 ms and mixed admission 270–319 ms. Highest API p95 was 370 ms. | Repeat sustained traffic on representative infrastructure with a separate generator. Require p95 below 500 ms per successful API operation, zero unexpected errors and full reconciliation. Measure provider and venue delays separately. |
| [P5.2 sustained traffic](LOAD_TESTING.md#sustained-measurements) | A full minute with 650 workers per wave on one host. Two optimized runs reached 82–85 waves with reservation p95 of 475–492 ms and gate p95 of 451–470 ms. Earlier attempts included a dropped connection and latency misses. | Watch tail latency and connection errors together. Stop growth if either target fails and reconcile all attempts before retrying. |
| [P5.3 host recovery](DISASTER_RECOVERY.md#local-results) | Two companies on replacement volumes on one cached Docker engine. Correct site reopened in 23.629 s with zero observed missing writes. One stale draft detected in 9.330 s kept both sites closed. | Time operator response, independent host provisioning, off-host retrieval, DNS, TLS and device recovery. Set outage and loss budgets per company. |
| [P5.4 provisioning](CLOUD_PROVISIONING.md#local-results) | Mock Terraform plans for Google Cloud Run, AWS Fargate and Azure Container Apps. Three local stacks retained their data on repeat deployment. | Obtain approval for each cloud. Verify private connectivity, repeat deployment, DNS, certificates, recovery and cleanup on the actual services. |

Reproduce local checks on disposable infrastructure using the [load commands](LOAD_TESTING.md#run-the-rehearsal), `npm run trial:disaster`, `npm run trial:disaster -- --gap` and [cloud rehearsal](CLOUD_PROVISIONING.md#rehearse-locally). Use fresh measurements to set site capacity and downtime commitments.
