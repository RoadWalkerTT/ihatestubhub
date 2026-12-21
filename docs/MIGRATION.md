# Move a free-event site between servers

Use this runbook for one [guided installation](SELF_HOSTING.md) and one [managed organization](MANAGED_HOSTING.md), in either direction. Each server uses its own local Docker socket, private state and operator lock. Only the files named below cross servers. For two installations on one machine there is also a [same-host copy](MANAGED_HOSTING.md#move-a-free-event-site).

**Plan a maintenance window.** Keep public traffic, background writers and gate entry paused until one site is confirmed. Agree which operator controls routing. Keep both original databases and independent protected backups. The commands neither merge later writes nor change public DNS.

## Prepare both installations

1. Use the same checkout and PostgreSQL major version on both servers. Run `npm ci` and `npm run build`. Initialize the destination privately, run the appropriate status command and test the mail relay. Use the same HTTPS hostname, original organizer inbox, public defaults and static assets. Use separate projects and local credentials. Each site must have exactly one active organizer administrator. Use a fresh destination for a new move.
2. Use only trusted installations under operator control. The transfer includes customer records, event signing material and the identity secret. Only mail-enabled free-event installations are supported. Paid tiers, charges, payment or verification records and external issuers block migration. Check available disk for backups, a temporary restore and a full database copy. The in-memory transfer supports a compressed dump up to 128 MiB. Allow several times the dump size in free memory.
3. Stop new admissions. While the original site is available, [reconcile and retire each scanner](VENUE_SCANNING.md#retire-scanners-before-moving-servers). Check every device in person. Both installations reject open accepted assignments, unretired reports, outstanding counts and conflicts. Check that unused invitations should follow the copy.
4. Save backups and the previous routing configuration. Pause traffic at the external proxy. Suspend any active managed route with `npm run company -- suspend harbor`. Keep pending or suspended routes closed. Run `npm run company -- stop harbor` on the managed server and `npm run setup -- stop` on the guided server. Leave both stopped through staging. Do not use raw Compose commands to start either side.

## Transfer and verify

Replace `harbor` with the registered company ID. Use `SELF_HOST_DIR` on the guided server and `COMPANY_ROUTES_FILE` and `COMPANY_STATE_DIR` on the managed server. File locations are the guided private directory and the company's own subdirectory under `COMPANY_STATE_DIR`. Keep them outside the checkout and web mount at mode `0700`. Keep files owned by the local operator at `0600`. The shared web service needs no access to transfer files.

Run **one command per row** on the specified server. Choose the column for that server. Substitute the 24-character transfer ID from the first command for `ID`. It is safe to record the ID. Keep all file contents private.

| Step | Guided server | Managed server |
| --- | --- | --- |
| 1. Destination prepares | `npm run setup -- move-prepare` | `npm run company -- move-prepare harbor` |
| 2. Source packs | `npm run setup -- move-pack ID` | `npm run company -- move-pack harbor ID` |
| 3. Destination stages | `npm run setup -- move-stage ID` | `npm run company -- move-stage harbor ID` |
| 4. Destination activates privately | `npm run setup -- move-activate ID` | `npm run company -- move-activate harbor ID` |
| 5. Destination checks | `npm run setup -- status` | `npm run company -- status harbor` |
| 6. Destination commits after approval | `npm run setup -- move-finish ID` | `npm run company -- move-finish harbor ID` |

**Between steps 1 and 2**, send only `ID.request.private.json` from destination to source through an authenticated confidential channel. This file contains a fresh encryption key. Verify both endpoint identities independently and deliver it directly to the operator. Keep it separate from the encrypted package. The request expires after 24 hours. Never paste file contents into messages, command arguments or logs.

**Between steps 2 and 3**, send only `ID.move` back to the destination. Use a trusted transport and confirm the exact path and filename. For example, with a verified SSH alias and preconfigured key authentication, run the following on the source, replacing the alias and private path with operator-controlled values.

```sh
scp -p -o StrictHostKeyChecking=yes ID.move destination:/absolute/private/directory/ID.move
```

Step 2 makes a local backup and blocks ordinary restarts on the source before writing the encrypted file. Keep the unencrypted backup and manifest private on that server. The request file is removed locally after packing and at the destination after successful staging. The destination checks the request binding and [authenticates the complete AES-256-GCM package](https://nodejs.org/api/crypto.html#decipherfinaloutputencoding) before using the dump. Restore uses a new database and a [single transaction](https://www.postgresql.org/docs/17/app-pgrestore.html). Only restore data from a trusted source. Authentication cannot establish the safety of database contents supplied by a compromised operator.

The destination compares row counts and summaries, clears sessions, challenges and passkeys, and changes the company binding only on the copy. It keeps its own database and relay credentials. Its previous database stays selected until the new API and any guided web service pass readiness and a second comparison. The shared managed route stays blocked through private verification.

**Before step 6**, review the website, event and ticket counts, roles, retired gates, signed admissions and planned routing. Avoid new orders or other writes. For the current selection and migration phase use `npm run setup -- databases` or `npm run company -- databases harbor`. A stopped candidate can repeat step 4 after resolving a startup issue.

**Step 6 closes automatic rollback.** Run it only after deciding to keep the destination. Keep the original server stopped and its private state intact. For managed hosting, follow the [domain and certificate checks](MANAGED_HOSTING.md#bring-a-team-online) and use `verify` on a pending route or `resume` on a suspended route. For guided hosting, [point the HTTPS proxy to the guided website](SELF_HOSTING.md#3-connect-the-https-hostname). Check the public site, fresh organizer sign-in and mail. Register passkeys again and invite staff to the chosen site. Remove transfer files from both servers under the team's retention policy. Retain the protected private instance files and original backups separately.

## Roll back before committing

1. Close public access and stop the destination if it was activated. Keep the source offline. Inspect the migration ID and selected databases. Avoid `switch` during a separate-server move.
2. On the **destination** run `npm run company -- move-rollback harbor ID` or `npm run setup -- move-rollback ID`. This also cancels a prepared or staged move. It compares the previous selection and any candidate with their saved inventories, restores the prior selection, removes the abandoned database from normal switching and leaves the application stopped. The physical database remains available for operator-controlled retention. Repeat the command if the release file needs to be reissued before starting another move.
3. If the source packed the site, privately deliver only `ID.release.private.json` from destination to source. The release is unique to the request. On the **source** run `npm run setup -- move-reopen ID` or `npm run company -- move-reopen harbor ID`. The command checks the release, original records, database binding and local readiness. It clears old sign-in state. A source that never packed can instead follow its normal start procedure after cancellation.
4. Confirm the original site, tickets and signed admissions. Restore only the original route. Sign in again, re-enroll passkeys, invite gate staff again and verify scanner access before resuming admissions.

| If a check fails | Safe next step |
| --- | --- |
| Unreadable file or failed authentication | Check permissions, name and transfer ID. Recopy the original package over the trusted channel. Never extract or restore an unverified dump. |
| Expired request, interrupted export or missing key | Cancel on the destination. Use the release to reopen any packed source. Check clocks and start again with a fresh request. |
| Changed records, unknown device or missing original storage | Keep both sites closed. Preserve both databases, queues and audit records. Reconcile with the organizer before any new transfer. Never edit stored checks, release files or migration state to force a rollback. |
| Activation failure | Check Docker, disk space, relay settings and ports. Stop the destination, inspect the last confirmed selection and retry activation or roll back. |
| New writes after committing | Preserve the active installation and back it up. Plan a fresh migration to a separate destination. The previous source stays blocked against ordinary starts. |

## Verify on separate servers

Use the [field procedure and timer](FIELD_REHEARSAL.md) to record the full interruption and the rollback interval separately. Start with `npm run trial:migration -- local`. Run `npm run trial:migration -- field` only with a timekeeper observing the independent machines and physical devices.

`npm run test:setup` runs the same local rehearsal as `npm run trial:migration -- local` after a build, using two Docker projects, separate private directories and independent CLI processes. It exercises corrupted copies, replay, scanner checks, rollback refusals, signed admission preservation and a committed reverse move. `npm run test:e2e -- e2e/organizer.spec.ts -g retirement` exercises scanner retirement in two browser profiles.

Before moving a live team, repeat on two independent test machines with synthetic data. Verify the transfer channels, host keys, DNS, certificates and mailbox delivery. Time the pause through a verified rollback. Check that only one site receives traffic and that both the original ticket and signed admission survive. Repeat in the other direction, complete step 6 and check entry on physical scanners. Record durations, counts and pass or fail outcomes only. Keep identities, codes and ticket data out of the rehearsal report.
