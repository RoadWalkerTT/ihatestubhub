# Verify a fresh self-hosted installation

Use the local trial to check a committed build before handing the [installation guide](SELF_HOSTING.md) to a new operator. The separate host trial checks the parts that depend on a real network, inbox and operator.

All versions before v1.0.0 are **Beta**. For Beta and v1.0.0, run the fresh installation trial without `--from`. [Release upgrade testing](#release-upgrades-after-v100) starts with the next release after v1.0.0.

## Run locally

Use a trusted Git checkout on Linux or macOS with Node.js 22 or newer, npm, Git, tar, OpenSSL with `-addext`, and a local Docker Unix socket with Engine 28 or newer, Compose and Buildx. Allow network access for package and image downloads. Run from the repository root. No prior build, `npm ci`, domain or mail account is needed.

```sh
npm run trial:install
```

The trial exports Git `HEAD`. Commit changes you want to test first. The archive test restricts the source package manifests and readiness script to the checkout owner. This checks that the non-root API image can read its required files after a private extraction. Each run gets a temporary home, an empty npm cache, generated credentials, a new Compose project and new storage. It shares host tools, the Docker engine and any cached image layers. It leaves the system trust store and DNS alone.

1. Install locked dependencies, run the guided setup and check that only the website has a loopback port.
2. Connect a loopback HTTPS proxy using a temporary certificate for a reserved test hostname. Reject a mismatched certificate name and check that an unrelated HTTP Host gets a 421 response.
3. Sign in using a private test relay on the Docker network. Publish a free event and confirm it remains visible after a restart without the first-run settings.
4. Check the HTTPS pages and API. Verify that an earlier login cannot satisfy the check, then sign in with a new code. No email leaves the trial.
5. Back up the database, restore an inactive copy and check the same event ID in both databases. Remove the temporary project, volumes, trial images and working files.

Success ends with `Clean local installation passed` and the elapsed time. If the trial fails, use the reported stage to check the tools, network access, revision history or available Docker storage. Retry from the checkout. If interrupted during cleanup, identify the disposable project before removing anything. Avoid global Docker cleanup on a shared machine.

## Local results

On 2026-12-21, both scripted runs passed on the same Mac with Docker Desktop (Engine 29.10.2), Compose 5.8.1, Node.js 26.3 and npm 11.17. Times include dependency installation and cleanup.

| Application snapshot | Checks | Elapsed |
| --- | --- | --- |
| `fb48854` | Fresh install, HTTPS, sign-in, publication, restart and restore | 60 s |
| `cb67ace` to `fb48854` | Same checks plus upgrade and rollback | 105 s |

On 2026-12-22 UTC, revision `49c65e3` passed in 56 s with owner-only permissions on source manifests and the readiness script. The runtime image reads the required files as its unprivileged user. This reproduced and fixed an installation failure after private checkout extraction. The follow-up run on `de3ac97` also passed, including publication, restart, backup, an inactive restore and cleanup. Its 113 s elapsed time included concurrent browser and database tests.

These timings measure automation on an existing Docker host. They exclude public DNS, public certificate trust, real inbox delivery and first-time operator effort. Earlier cross-commit runs are historical results.

## Hong Kong VM results

On 2026-12-21 a new Google Compute Engine `e2-standard-2` VM in `asia-east2-a` ran Ubuntu 24.04 LTS on x86-64 with 2 vCPUs, 8 GB memory and a 30 GB standard persistent boot disk. The startup script installed Docker Engine 29.10.2, Compose 5.8.1, Node.js 22.24.0 and npm 10.9.9. It checked out the public commit as a dedicated Unix user. Preparing the tools and checkout took 53 seconds from script start, excluding VM provisioning and boot.

The first run started with zero Docker images, containers or volumes. Commit `6e55f8d` passed the fresh installation in 313 seconds, including HTTPS routing, a new organizer code sign-in, free event publication, restart, backup, restore and cleanup. No trial containers, volumes or custom Docker networks remained.

The initial upgrade command omitted npm's `--` separator and stopped before installation. After correcting the startup command and restarting the same VM, the upgrade trial from `cb67ace` to `6e55f8d` passed in 455 seconds. Each revision used a fresh dependency cache. Docker could reuse layers from the first run. The event survived upgrade, restore and rollback. The original images and database accepted a new sign-in after rollback. These timings exclude the command correction and VM restart.

The VM had no inbound firewall rules. HTTPS used a temporary certificate and the test relay stayed inside the private Docker network. An operator still needs to check public DNS, public certificate trust and inbox delivery from a second network.

The trial used one VM with a two-hour deletion deadline. About 18 minutes 34 seconds elapsed from the creation request to confirmed deletion, including provisioning, a stop and restart, and cleanup. The project had no remaining instances, disks, snapshots or reserved addresses. The trial subnet and network were removed, billing was unlinked and Google Cloud confirmed the temporary project was pending deletion.

## Public HTTPS and email rehearsal

On 2026-12-21, an assisted installation of `43b0cf4` ran on a separate 8 GB Ubuntu 24.04 VM in Hong Kong. Host prerequisites and checkout took 55 seconds from startup script execution. The installer took another 164 seconds after `npm ci`. These timings exclude provisioning, DNS, certificate issuance and operator time.

- One temporary Vercel A record pointed to the VM. Caddy obtained a public Let's Encrypt certificate after retrying a certificate download. The server and an external Mac both resolved the hostname, validated TLS and reached the organizer page and the ready API. Chromium displayed the sign-in form in English and Traditional Chinese at a 390-pixel viewport.
- Only HTTP and HTTPS were public. Management used Google IAP. The API, PostgreSQL and Redis had no public ports. The application sent an authenticated HTTPS request through a private tunnel to a relay restricted to one synthetic organizer. An unauthorized recipient was refused and rapid repeats were rate-limited.
- The relay submitted a real email over SMTP to an isolated Postfix mailbox on the trial VM. The test matched the recipient, subject and message ID of exactly one delivered message. The public API response contained no code. The mailbox accepted only local delivery. No existing MX record, personal email account or external mail provider was used.
- The ten-minute interactive check ended without operator confirmation. No active session or consumed challenge was present. A separate automated run requested a fresh message for the synthetic account. Delivery took about one second. The code opened a secure organizer session, the account published one free event and logout revoked the session.
- The external Mac saw the same event before and after restart. Restart, backup and restoration took 122 seconds. The inactive copy contained the same event ID and no sessions. The original database stayed selected.

The temporary DNS record was removed and the original records were checked for changes. Public and local DNS stopped returning the VM address before it was released. The VM and temporary mailbox were deleted within 28 minutes of creation. No instances, disks, snapshots or reserved addresses remained. The test network and temporary local files were removed, billing was unlinked and the project entered Google's deletion period. The temporary sign-in links are no longer usable.

This run cannot establish delivery through an independent mailbox provider or the time a new operator needs to install the site. Use a dedicated external inbox for the operator trial below. The browser also reported a missing default `/favicon.ico` on the unbranded sign-in page. The form and language selector were usable.

## Assisted mobile sign-in

On 2026-12-21, a participant signed in to a fresh installation of `43b0cf4` on an 8 GB Hong Kong VM using mobile data and a real inbox. The [public operator check](SELF_HOSTING.md#public-operator-check) passed.

| Who | Steps and evidence |
| --- | --- |
| Assistant | Provisioned the VM, set up temporary DNS and public HTTPS, installed the software and configured mail. Prerequisites and checkout took 59 seconds from startup script execution. Dependencies were ready at 77 seconds. The installer then ran for 164 seconds. |
| Assistant | Started `npm run setup -- verify-public` and supplied a QR code, a temporary organizer alias and sign-in instructions. An authenticated relay forwarded requests over a private tunnel to Apple Mail on a Mac. Only the Mac held the mapping to the approved inbox. |
| Participant | Confirmed using mobile data, receiving the new email and signing in to the studio. The participant entered the code on the website and kept the session open for verification. |
| Server | Verified public DNS, certificate trust, the organizer page and API readiness. After the participant confirmed, the command matched a newly consumed code and an active session for the original administrator. |

The participant ended the exercise after sign-in. The assistant closed the mail tunnel and restarted the installation with saved settings in 18 seconds. The Mac then verified public DNS, TLS, the organizer page and API readiness again. Publication and restore were covered separately in the [automated rehearsal](#public-https-and-email-rehearsal). This trial covered one approved recipient. First-time installation and hands-on time remain unmeasured.

The assistant removed the temporary DNS record and verified the original records were unchanged. Local and public DNS stopped returning the trial address before VM deletion. Creation through deletion took 13 minutes 47 seconds. No instances, disks, snapshots or reserved addresses remained. The trial network, relay and temporary local files were removed. Billing was unlinked and the temporary project entered pending deletion.

## Try a separate host

Use a disposable server with no previous installation, a test subdomain you control, a dedicated inbox and an [authenticated HTTPS mail relay](ORGANIZER.md#configure-a-real-deployment). A regular mailbox can receive the code. The API also needs a service that accepts its authenticated JSON request and sends that email. Use synthetic event data and keep paid checkout disabled.

1. Have a new operator follow the [server prerequisites and installer](SELF_HOSTING.md#1-prepare-the-server) from a fresh checkout. Record the revision, start time and any help required. Track infrastructure setup and DNS waiting time separately.
2. Connect the [HTTPS reverse proxy](SELF_HOSTING.md#3-connect-the-https-hostname). From another network, check public DNS and open the organizer page without a certificate warning. Confirm that `/api-proxy/ready` returns `{"status":"ready"}`.
3. On the server, run `npm run setup -- status` and then [`npm run setup -- verify-public`](SELF_HOSTING.md#public-operator-check). When prompted, use a private browser window on the second network, for example a phone on mobile data with Wi-Fi off. Request a fresh code, read it in the dedicated inbox and enter it only on the site. Confirm in the terminal after the studio opens. An old session, passkey or test relay does not count.
4. Publish a free test event and check its public page. With no other traffic, run `npm run setup -- stop` and then `npm run setup`. Recheck the event from the second network.
5. [Restore a backup alongside the original](SELF_HOSTING.md#back-up-and-rehearse-a-restore). Verify the reported counts and that the original database remains selected.
6. Record only the revision, elapsed and hands-on times, assistance, outcome of each check and any failure category. Omit hostnames, inboxes, credentials, codes, logs and personal details. Close test traffic and remove the test DNS record before releasing the address.

### Record the operator result

Start the timer when the new operator opens the guide. Stop after the original database is confirmed selected. Record any intervention by a developer or assistant. If someone else completed part of the installation, identify the assisted step. Keep incomplete checks open. The sign-in command cannot establish first-time status, event persistence or backup recovery by itself.

| Record | What to enter |
| --- | --- |
| Revision and operator | Short commit ID, first installation yes or no |
| Time | Total minutes, hands-on minutes, infrastructure and DNS wait |
| Server checks | Public addresses, certificate trust, API readiness, new administrator code session |
| Operator observations | Second network, real inbox receipt, studio access, free event visible after restart |
| Recovery | Backup restored alongside the original, counts verified, original still selected |
| Assistance or blockers | None, or step and category without identifying details |
| Teardown | Test DNS removed, temporary infrastructure removed, temporary mail access revoked |

### Short Google Cloud trial

One Linux Compute Engine VM can run the proxy and all four Compose services. The [tested configuration](#hong-kong-vm-results) used one ephemeral external IPv4 address. Smaller machines and sustained ticket sales need separate measurements. Use the same host for the proxy and keep PostgreSQL, Redis and the API private. No managed database or load balancer is required for this trial.

Check [VM rates](https://cloud.google.com/compute/vm-instance-pricing), [disk charges](https://cloud.google.com/compute/disks-image-pricing) and [IPv4 and traffic charges](https://cloud.google.com/vpc/network-pricing) for the selected region. Use a dedicated test project. Set a [runtime limit](https://docs.cloud.google.com/compute/docs/instances/limit-vm-runtime) at creation. For a two-hour trial with a disposable boot disk, the relevant Compute Engine CLI flags are `--max-run-duration=2h --instance-termination-action=DELETE --boot-disk-auto-delete`.

- For **automated installation**, use an isolated network with outbound internet access and no inbound rules. A startup script can install the prerequisites and run `npm run trial:install` under a dedicated Unix account with local Docker access. Pin the checkout to the reviewed commit. The instance needs no cloud service account, SSH keys, real mail credentials or public website. Only report test stages, durations and outcomes.
- For **operator verification**, prepare DNS and the real mail relay before starting the clock. Follow the separate host checklist above. Keep credentials out of instance metadata and startup scripts.

Delete the trial VM as soon as the checks finish. Confirm the boot disk is gone and check for retained disks, snapshots and reserved addresses. Stopping a VM alone can leave billable resources. For a project created solely for this trial, [unlink billing](https://docs.cloud.google.com/billing/docs/how-to/modify-project) and [shut down the project](https://docs.cloud.google.com/resource-manager/docs/delete-restore-projects) after cleanup.

## Release upgrades after v1.0.0

For the first release after v1.0.0, check out the target revision and use the v1.0.0 tag as the starting point. For later releases, substitute the previous stable tag. Both revisions must be trusted because the trial runs their code with Docker access.

```sh
baseline=$(git rev-parse --verify 'refs/tags/v1.0.0^{commit}') &&
  npm run trial:install -- --from "$baseline"
```

Keep the first `--` so npm passes `--from` to the trial. The starting commit must be an ancestor of `HEAD` in the local history. The trial installs the previous version, publishes a free event, upgrades a copy and checks the event. After restoring a backup it switches back to the original database and images and signs in again. Check themes and embedded widgets separately.
