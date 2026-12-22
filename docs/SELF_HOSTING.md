# Host a free ticketing site for one team

Use this guide for a private installation on one server. You can sign in as the organizer, customize the website, issue free tickets and invite gate staff. No managed hosting or payment account is required.

To rehearse paid sales, [prepare a separate ticket pilot](PAID_SELF_HOSTING.md). Use `npm run trial:paid` for a disposable local rehearsal after building, or `npm run setup -- pilot plan` to check a dedicated test configuration offline. Both workflows leave the free installation independent of managed hosting.

For an evaluation without a domain or email relay, use the [local demo](../README.md#quickstart-zero-docker-local-development). For multiple teams on a shared web service, see [optional managed hosting](MANAGED_HOSTING.md). You can [stage a copy in either direction](MANAGED_HOSTING.md#move-a-free-event-site) on the same host or [move between separate servers with verified rollback](MIGRATION.md).

## 1. Prepare the server

- Use a dedicated account with Node.js 22 or newer, npm and a local Docker Unix socket. Use a current Docker Engine and Compose with `--wait` and [`!reset` support](https://docs.docker.com/reference/compose-file/merge/). Docker documents a [localhost port exposure issue on engines older than 28](https://docs.docker.com/engine/network/port-publishing/).
- Choose a hostname you control. Arrange DNS and an HTTPS reverse proxy on the same machine. Leave the site private until you finish the checks below.
- Prepare a dedicated organizer inbox and an [HTTPS code delivery relay](ORGANIZER.md#configure-a-real-deployment) reachable from the API container. The relay must accept an authenticated JSON POST containing `email`, `code` and `expiresAt`, deliver the code and return a successful response within eight seconds. An SMTP address alone will not work.
- Choose a free web port on loopback. The default is `3000`. Allow disk space for Docker images and the PostgreSQL volume.

Check the tools from the account that will run the site.

```sh
node --version
npm --version
docker info --format '{{.ServerVersion}}'
docker compose version
docker buildx version
```

Install the [Buildx plugin](https://docs.docker.com/engine/install/ubuntu/) alongside Compose. On a fresh Ubuntu host the legacy builder omitted nested TypeScript sources even though they were present on disk. If a container build reports missing local modules, check Buildx and rebuild with BuildKit before changing imports or broadening the Docker build context.

## 2. Run the installer

From the repository root, run these commands in a private terminal.

```sh
npm ci
npm run setup
```

The first run asks for five values. The last three are hidden while you type.

| Prompt | What to enter |
| --- | --- |
| Public HTTPS origin | The exact origin, such as `https://tickets.example.invalid`. Replace the example with your own hostname. Omit the port, path and trailing slash. |
| Loopback web port | Press Enter for `3000` or select an unused port from 1024 to 65535. |
| Organizer inbox | A dedicated address your team controls. Keep it separate from customer and gate staff accounts. |
| HTTPS mail relay endpoint | The relay's HTTPS endpoint without credentials or query parameters. |
| Relay bearer token | The credential issued for this service. Omit the `Bearer ` prefix. |

The installer creates a private Docker project with a web service, API, PostgreSQL and Redis. It checks that only the web service publishes a loopback port. PostgreSQL uses a persistent Docker volume and a separate application role. The API disables demo access, sample data, provider rehearsal and simulated paid purchases. It provisions the organizer account without sending a code.

**Protect both the private directory and the database volume.** The default directory is `$HOME/.local/share/fairfirst/self-host`. `instance.private.json` contains the generated credentials, project identity, organizer address and mail settings. Keep the directory at mode `0700` and the file at `0600`. Never commit them, paste them into support requests or share rendered Compose configuration. Back up the state and database securely before upgrades. A copy of the instance file alone cannot restore tickets.

## 3. Connect the HTTPS hostname

Forward your hostname to the loopback address printed by setup. Preserve the original Host header for both website and `/api-proxy` requests. Requests for an unrelated host are rejected. Do not expose the API, database or Redis directly.

For example, if Caddy runs on the host, adapt this [reverse proxy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy) block to your hostname and selected port. Check [Caddy's certificate and DNS prerequisites](https://caddyserver.com/docs/automatic-https) for your network.

```caddyfile
tickets.example.invalid {
    reverse_proxy 127.0.0.1:3000
}
```

The installer leaves your DNS, reverse proxy and certificate management unchanged. Verify that `https://tickets.example.invalid/api-proxy/ready` on your own hostname returns `{"status":"ready"}` over a trusted HTTPS connection.

## 4. Sign in as the organizer

After connecting the HTTPS hostname, start the optional interactive check from the server.

```sh
npm run setup -- verify
```

1. The command checks local services and the configured HTTPS pages for the studio, API health and readiness. It uses the server's resolver and certificate trust settings. Redirects and invalid certificates fail verification.
2. When prompted, open the printed `/organizer` link in a new private browser window. Request a fresh code for the original organizer inbox. Enter the code **only in the browser**. The installer never asks for the code.
3. Keep the studio open and type `yes` in the terminal within ten minutes. The check looks for a newly consumed code and a new active session for that administrator in the installation database. Existing sessions and passkey-only sign-ins do not qualify. Press Enter to cancel. Run the command again for a new attempt.
4. Select **Get started** to [choose a template, publish a free event and invite gate staff](ORGANIZER.md#publish-your-first-free-event). Choose email-only access if appropriate for the event. Rehearse [venue scanning](VENUE_SCANNING.md) with a separate staff account.

### Public operator check

For a [first installation with public HTTPS and real email](FRESH_INSTALL.md#try-a-separate-host), use this command in place of `verify` on the server.

```sh
npm run setup -- verify-public
```

It checks the hostname's A and AAAA records through the server's DNS resolver, skips the hosts file and requires public addresses. It connects to those addresses using the configured hostname and Node's bundled certificate authorities. A local test certificate, private address or redirect fails this check. For a site that intentionally uses private DNS or a private certificate authority, keep using `verify`.

Open the printed link on a **second network** such as a phone on mobile data with Wi-Fi off. Stop on any browser certificate warning. Request a new code, check your real inbox, enter the code only on the website and keep the studio open. Type `yes` in the terminal only if all these steps succeeded. The server verifies a fresh code login in its own database. Inbox delivery and use of a second network are confirmed by the operator. Share only the outcome, never the terminal transcript.

If DNS fails, check both record types, remove stale records for the test host and allow the DNS change to propagate. If TLS fails, check the certificate name and full chain on the proxy. If the message is missing, check the inbox spam folder and [relay configuration](ORGANIZER.md#configure-a-real-deployment). Fix the issue and restart `npm run setup -- verify-public` with a fresh private window.

## Read the readiness report

Run `npm run setup -- status` from the checkout as the account that installed the site. Use the same `SELF_HOST_DIR` if you changed it. This checks the saved configuration and running services without starting containers, changing saved settings, sending a code or contacting a provider.

| Result | What to do |
| --- | --- |
| `[PASS]` | The named local check succeeded. A passing mail configuration check only validates the settings. |
| `[FIX]` | Follow the advice on that line. Check storage and the private file first if either is flagged. |
| `[SKIP]` | Resolve the prerequisite shown on the line and run status again. |
| `[OPTIONAL]` | Paid checkout, SMS and government ID can stay disabled for free events using email alone. |
| `[NEXT]` | Check public HTTPS and try organizer sign-in. A missing active session is expected before sign-in and after logout. |

The command exits with code `1` for a blocking failure and `0` when local checks pass. It can report several issues in one run. For example, a stopped Redis service can also cause the API dependency check to fail. If the original storage and private file are intact, run `npm run setup` to resume the services. Then run `npm run setup -- status` again.

**If the database binding fails, stop here.** Recover the original volume and matching private file before restarting. Never discard the volume or regenerate credentials to make a check pass.

## Operate the installation

Run these commands as the same user with the same data directory.

| Command | Effect |
| --- | --- |
| `npm run setup -- status` | Checks the local web proxy, API dependencies, launch settings and organizer session. Sends no email. |
| `npm run setup -- verify` | Checks HTTPS and asks you to sign in with a new code from your inbox. The browser requests the code. |
| `npm run setup -- verify-public` | Checks public DNS addresses and certificate trust, then verifies a fresh login with operator confirmation of email receipt on a second network. |
| `npm run setup -- stop` | Stops the containers and retains their data. Schedule this outside sales and gate operations. |
| `npm run setup` | Resumes the installation with saved settings and existing images. Retry an interrupted first build with this command. |
| `npm run setup -- backup` | Takes a private snapshot and prints its backup ID. |
| `npm run setup -- restore BACKUP_ID` | Loads a new database beside the selected one. The selection stays unchanged. |
| `npm run setup -- databases` | Lists databases and marks the selected one. |
| `npm run setup -- upgrade` | After a stop, takes a fresh backup, builds this checkout and upgrades a copy. |
| `npm run setup -- switch DATABASE` | After a stop, starts a restored or previous database using its local images. Clears old sign-in credentials on the destination. |

For unattended first setup, supply `SELF_HOST_ORIGIN`, optional `SELF_HOST_PORT`, `ORGANIZER_EMAIL`, `OTP_DELIVERY_URL` and `OTP_DELIVERY_TOKEN` through a private process environment. Keep credentials out of arguments and the checkout. To use another directory, set `SELF_HOST_DIR` to an absolute path outside the checkout on **every** invocation. Start with a fresh directory. The installer ignores subsequent environment changes to the site, port and mail settings.

If the relay uses an internal certificate authority, you may place its public certificate in `relay-ca.pem` in the private directory before setup. Make the public certificate readable by the container user while keeping the parent directory private. The API loads it as an additional trust anchor for outgoing TLS connections. Keep the signing key separate.

## Back up and rehearse a restore

Use these commands for a guided installation on its original Docker host. For a first rehearsal without customer data, [run the disposable test](#test-the-installer-locally). For a shared installation, follow [company recovery](COMPANY_OPERATIONS.md#back-up-and-restore-a-company).

1. Run `npm run setup -- databases` and record the selected database. Run `npm run setup -- backup`. The backup ID is the 24-character identifier after `[PASS] Backup`.
2. Protect `<id>.dump` and `<id>.dump.json` in the private directory. Keep a separate encrypted copy off the server along with `instance.private.json`, any `site.local.json` and `relay-ca.pem`, and the corresponding release. Update the saved instance file after changing selections.
3. Replace `BACKUP_ID` in `npm run setup -- restore BACKUP_ID` with the printed ID. The installer checks file permissions, project, checksum and database scope. It checks for empty session and login challenge tables and reports the published settings, ticket and admission counts.
4. Run `npm run setup -- databases` again. The new `recovery_…` database should appear alongside the original selection. Check the counts against the snapshot time. The rehearsal ends here. No switch is necessary.

Backup and restore can run while the site is online. They start the existing PostgreSQL container if needed. **Local archives are unencrypted** and contain customer records, event signing material and account data. Use only trusted archives. The checksum detects accidental damage. Redis, unsent scanner queues, host configuration and later writes are outside the snapshot. Each restore consumes additional storage. Reserve space for the dump, a full copy of the database and new images. Plan retention separately.

## Upgrade the application

Schedule downtime outside sales and gate operations. Keep the previous checkout and Docker images until rollback is no longer needed. This procedure upgrades the API and website using the existing PostgreSQL and Redis services. Database engine upgrades and replacement hosts require separate procedures.

1. Check `npm run setup -- status` and rehearse a backup. Record the current database, public site title, issued ticket totals and admissions.
2. Prepare the trusted target release in a separate checkout. Run `npm ci` there. Use the original installation account and the same `SELF_HOST_DIR`.
3. Sync every scanner, resolve outstanding submissions and stop new scans. Pause traffic at the external reverse proxy. **Keep traffic paused throughout verification.** Startup makes the loopback website reachable before the final checks finish.
4. Run these commands from the target checkout.

```sh
npm run setup -- stop
npm run setup -- upgrade
npm run setup -- databases
npm run setup -- status
```

The upgrade takes another backup while writes are stopped, restores a copy and builds separately tagged local API and web images. Startup applies schema changes to the copy. The installer compares counts and summaries of published settings, ticket records and gate receipts before and after migration. It saves the new selection only after those comparisons and local readiness checks pass. Keep the original database and images available.

Sign in again through restricted HTTPS access. Check the published site, ticket ownership and status, staff access and recorded admissions. Reconcile changes before reopening the proxy or resuming scans. The local checks cannot verify your public HTTPS setup or inbox.

## Switch or roll back

1. Keep the proxy closed and scanners synced. Run `npm run setup -- databases`. Choose the exact database name from the earlier rehearsal or the previous selection. Check the snapshot time. **Switching does not merge newer orders, transfers, staff changes or admissions.**
2. Stop the site with `npm run setup -- stop`. Take a final `npm run setup -- backup` of the current database. Replace `DATABASE` in `npm run setup -- switch DATABASE` with the destination name.
3. The switch clears sessions, sign-in challenges and registered passkeys in the destination. Sign in again, re-register passkeys and review restored staff roles and gate assignments. Run `npm run setup -- status` and repeat the post-upgrade checks before reopening.
4. If activation fails, keep traffic paused. Confirm the API and website have stopped, then check `npm run setup -- databases`. Correct the reported issue and retry, or run `npm run setup` to start the last confirmed selection. A failed attempt can leave an unused database or images. Keep the backups and original volume until recovery is verified.

## Troubleshooting

| Symptom | Action |
| --- | --- |
| Setup cannot reach Docker | Check the active Docker context and local Unix socket permissions. Remote Docker hosts are unsupported. |
| Port unavailable | Choose another loopback port during first setup. For a saved installation, free the configured port before restarting. |
| Private directory rejected | Use an absolute directory outside the checkout, owned by your account. Use mode `0700` for the directory and `0600` for `instance.private.json`. Use the original path without symlinks. |
| Setup is locked | Check for a running installer first. If it was interrupted, remove only the stale `setup.lock` from the private directory. |
| API settings differ or cannot be confirmed | Verify the saved mail settings and Docker access. After any intended edits, run `npm run setup` to apply them, then `npm run setup -- status`. Changing shell variables after installation has no effect. |
| PostgreSQL or Redis fails | Check disk space, memory and whether the original Docker volume is available. Fix the affected service before chasing a second API error. |
| Organizer account fails | Confirm the original administrator still has access. Ask an existing administrator to review the account. Changing the bootstrap address does not restore access. |
| Website unavailable or HTTP 421 | Check `npm run setup -- status` and the proxy's destination and Host header. Use the configured HTTPS hostname for sign-in. |
| No code arrives | Check that the API can reach the relay and verify its certificate, and that the relay accepts the configured credential. To correct the relay, privately edit only `selfHost.mail.OTP_DELIVERY_URL` and `selfHost.mail.OTP_DELIVERY_TOKEN` in the instance file, retain its permissions and rerun setup. |
| Storage binding fails | Stop and recover the original volume and matching private file. Do not initialize a new site over existing data. |

## Test the installer locally

Use [`npm run trial:install`](FRESH_INSTALL.md) to start from a clean source archive without relying on the existing workspace build or npm cache. Run it without `--from` during Beta and for v1.0.0. [Cross-release upgrade tests](FRESH_INSTALL.md#release-upgrades-after-v100) start with the first release after v1.0.0.

After `npm ci` and `npm run build`, run `npm run test:setup` with Docker and OpenSSL. It uses disposable projects and a local HTTPS mail receiver. It checks for outdated settings, stops Redis, verifies that status leaves it stopped and recovers with setup. It also checks the organizer page, sign-in, secure cookies, publication of a free event, restart and logout through the web proxy. The same run publishes a website, issues two tickets and records one signed admission. It rejects damaged and wrong-project backups, simulates an older schema with a missing index, checks the upgrade, exercises failed activation and rolls back. It also tests moving to managed hosting and back, including a gate invitation on the managed site. Separate command processes exchange an encrypted package and exercise rollback after a simulated data change. It uses the current checkout and disposable services. Verify public DNS, certificate trust and real inbox delivery in the [operator trial](FRESH_INSTALL.md#try-a-separate-host).
