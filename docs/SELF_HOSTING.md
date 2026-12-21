# Host a free ticketing site for one team

Use this guide for a private installation on one server. You can sign in as the organizer, customize the website, issue free tickets and invite gate staff. No managed hosting or payment account is required.

For an evaluation without a domain or email relay, use the [local demo](../README.md#quickstart-zero-docker-local-development). For multiple teams on a shared web service, use [company operations](COMPANY_OPERATIONS.md).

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
```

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

1. Open the `/organizer` link printed by setup. Request a code for the organizer inbox you supplied.
2. Enter the six-digit code from that inbox. The code expires after ten minutes. Confirm the organizer studio opens.
3. While signed in, run `npm run setup -- status`. Look for **An organizer session is active.** This is a local check for an unexpired administrator session. Confirm the site and inbox yourself before inviting staff.
4. [Customize and publish](ORGANIZER.md#customize-and-publish) your site. [Create a test event](ORGANIZER.md#set-up-a-gate) with a zero-price tier. Choose email-only access if appropriate for the event. Rehearse [venue scanning](VENUE_SCANNING.md) with a separate staff account.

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
| `npm run setup -- stop` | Stops the containers and retains their data. Schedule this outside sales and gate operations. |
| `npm run setup` | Resumes the installation with saved settings and existing images. Retry an interrupted first build with this command. |

For unattended first setup, supply `SELF_HOST_ORIGIN`, optional `SELF_HOST_PORT`, `ORGANIZER_EMAIL`, `OTP_DELIVERY_URL` and `OTP_DELIVERY_TOKEN` through a private process environment. Keep credentials out of arguments and the checkout. To use another directory, set `SELF_HOST_DIR` to an absolute path outside the checkout on **every** invocation. Start with a fresh directory. The installer ignores subsequent environment changes to the site, port and mail settings.

If the relay uses an internal certificate authority, you may place its public certificate in `relay-ca.pem` in the private directory before setup. Make the public certificate readable by the container user while keeping the parent directory private. The API loads it as an additional trust anchor for outgoing TLS connections. Keep the signing key separate.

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

After `npm ci` and `npm run build`, run `npm run test:setup` with Docker and OpenSSL. It uses a disposable project and a local HTTPS mail receiver. It checks for outdated settings, stops Redis, verifies that status leaves it stopped and recovers with setup. It also checks the organizer page, sign-in, secure cookies, publication of a free event, restart and logout through the web proxy. It does not test public DNS, a public TLS certificate or actual inbox delivery.
