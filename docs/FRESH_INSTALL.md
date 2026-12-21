# Verify a fresh self-hosted installation

Use the local trial to check a committed build before handing the [installation guide](SELF_HOSTING.md) to a new operator. The separate host trial checks the parts that depend on a real network, inbox and operator.

## Run locally

Use a trusted Git checkout on Linux or macOS with Node.js 22 or newer, npm, Git, tar, OpenSSL with `-addext`, and a local Docker Unix socket with Engine 28 or newer, Compose and Buildx. Allow network access for package and image downloads. Run from the repository root. No prior build, `npm ci`, domain or mail account is needed.

```sh
npm run trial:install
```

The trial exports Git `HEAD`. Commit changes you want to test first. Each run gets a temporary home, an empty npm cache, generated credentials, a new Compose project and new storage. It shares host tools, the Docker engine and any cached image layers. It leaves the system trust store and DNS alone.

1. Install locked dependencies, run the guided setup and check that only the website has a loopback port.
2. Connect a loopback HTTPS proxy using a temporary certificate for a reserved test hostname. Reject a mismatched certificate name and check that an unrelated HTTP Host gets a 421 response.
3. Sign in using a private test relay on the Docker network. Publish a free event and confirm it remains visible after a restart without the first-run settings.
4. Check the HTTPS pages and API. Verify that an earlier login cannot satisfy the check, then sign in with a new code. No email leaves the trial.
5. Back up the database, restore an inactive copy and check the same event ID in both databases. Remove the temporary project, volumes, trial images and working files.

To include an upgrade and rollback, supply a trusted earlier commit that contains the guided installer. For example, to start with the P1.3 installer, run

```sh
npm run trial:install -- --from cb67ace
```

The argument must be an unambiguous ancestor of `HEAD` in the local history, using 7 to 40 lowercase hexadecimal characters. Both revisions run code with access to Docker. The trial installs the old version, installs dependencies for the target from another empty cache, upgrades a copy and checks the event. After the restore test it switches back to the original database and images and signs in again.

Success ends with `Clean local installation passed` and the elapsed time. If the trial fails, use the reported stage to check the tools, network access, revision history or available Docker storage. Retry from the checkout. If interrupted during cleanup, identify the disposable project before removing anything. Avoid global Docker cleanup on a shared machine.

## Local results

On 2026-12-21, both scripted runs passed on the same Mac with Docker Desktop (Engine 29.10.2), Compose 5.8.1, Node.js 26.3 and npm 11.17. Times include dependency installation and cleanup.

| Application snapshot | Checks | Elapsed |
| --- | --- | --- |
| `fb48854` | Fresh install, HTTPS, sign-in, publication, restart and restore | 60 s |
| `cb67ace` to `fb48854` | Same checks plus upgrade and rollback | 105 s |

These timings measure automation on an existing Docker host. Public DNS, public certificate trust, real inbox delivery and first-time operator effort remain unverified. Repeat the upgrade between two tagged releases once both include compatible guided installers.

## Try a separate host

Use a disposable server with no previous installation, a test subdomain, a dedicated inbox and an authenticated HTTPS mail relay. Use synthetic event data and keep paid checkout disabled.

1. Have a new operator follow the [server prerequisites and installer](SELF_HOSTING.md#1-prepare-the-server) from a fresh checkout. Record the revision, start time and any help required. Track infrastructure setup and DNS waiting time separately.
2. Connect the [HTTPS reverse proxy](SELF_HOSTING.md#3-connect-the-https-hostname). From another network, check public DNS and open the organizer page without a certificate warning. Confirm that `/api-proxy/ready` returns `{"status":"ready"}`.
3. On the server, run `npm run setup -- status` and then [`npm run setup -- verify`](SELF_HOSTING.md#4-sign-in-as-the-organizer). When prompted, request a fresh code in a private browser window on the second network. Confirm receipt in the dedicated inbox, sign in and confirm the result in the terminal.
4. Publish a free test event and check its public page. With no other traffic, run `npm run setup -- stop` and then `npm run setup`. Recheck the event from the second network.
5. [Restore a backup alongside the original](SELF_HOSTING.md#back-up-and-rehearse-a-restore). Verify the reported counts and that the original database remains selected.
6. Record only the revision, elapsed and hands-on times, assistance, outcome of each check and any failure category. Omit hostnames, inboxes, credentials, codes, logs and personal details. Close test traffic and remove the test DNS record before releasing the address.

### Short Google Cloud trial

One Linux Compute Engine VM can run the proxy and all four Compose services. A starting configuration for an on-host build is `e2-standard-2` (2 vCPUs, 8 GB memory), 30 GB of standard persistent disk and one ephemeral external IPv4 address. This size allows build headroom. It has yet to be measured on a fresh VM. Use the same host for the proxy and keep PostgreSQL, Redis and the API private. No managed database or load balancer is required for this trial.

Prepare DNS access and the mail relay first. Check [VM rates](https://cloud.google.com/compute/vm-instance-pricing), [disk charges](https://cloud.google.com/compute/disks-image-pricing) and [IPv4 and traffic charges](https://cloud.google.com/vpc/network-pricing) for the selected region. Set a [runtime limit](https://docs.cloud.google.com/compute/docs/instances/limit-vm-runtime) on the disposable VM. After recording the results, delete only the trial VM and its disposable disk and check for retained disks, snapshots or reserved addresses. Stopping a VM alone can leave billable resources.
