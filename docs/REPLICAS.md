# Batch provisioning and web replicas

An operator can create several independent company stacks on one Docker host and run multiple web processes against the same routing decisions. Each company still owns its API, PostgreSQL database and Redis instance. The [guided self-hosted installation](SELF_HOSTING.md) needs none of these services.

```mermaid
flowchart LR
  operator["Operator CLI"] -->|plan and apply| stacks["Isolated Docker stacks"]
  operator -->|verify or suspend| registry[("Private registry")]
  registry -->|read only| resolver["Private route lookup"]
  edge["HTTPS front end"] --> webA["Web replica A"]
  edge --> webB["Web replica B"]
  webA -->|exact hostname| resolver
  webB -->|exact hostname| resolver
  webA -->|scoped API request| stacks
  webB -->|scoped API request| stacks
```

For APIs on separate hosts, [prepare a private cloud batch](CLOUD_PROVISIONING.md#prepare-an-operator-batch). The following `plan` and `apply` commands are for local Docker stacks.

## Prepare a batch

Follow [company provisioning](COMPANY_OPERATIONS.md#provision-a-persistent-company) through `init`. Use the same registry and private state directory for every operator command. Existing installations can use their current registry. Keep real manifests, registry files, tokens and company settings outside the checkout.

In `$COMPANY_STATE_DIR/provision.private.json` create a file with mode `0600`. Each ID, hostname and port must be unique. Use available ports distinct from the web and registry services. Replace the example hosts with domains you control when preparing a real deployment.

```json
{
  "version": 1,
  "companies": [
    { "id": "north", "host": "north.example.invalid", "port": 4511 },
    { "id": "south", "host": "south.example.invalid", "port": 4512 }
  ]
}
```

Prepare [sign-in and site settings](COMPANY_OPERATIONS.md#configure-the-website-and-sign-in) separately in each company's private directory. The plan accepts only the three routing fields. It never prompts for private values. An empty company directory can be provisioned for staging. Set up sign-in and verify the intended administrator before inviting a team.

```sh
npm run company -- plan
npm run company -- apply
npm run company -- list
```

- `plan` validates the full manifest against the registry and existing stack identities without starting Docker. `create` means a new stack, `retry` means private state already exists for an unfinished registration, and `keep` means an existing matching registration. Check actual port availability and Docker capacity separately.
- `apply` validates again, creates missing stacks one at a time and records each ready company as pending. Readiness includes a company-scoped API check and the database binding. Repeating the command preserves existing registrations, data, settings and suspensions. Omitting a company leaves it untouched. Use `start` for a stopped stack.
- A failed stack returns a nonzero exit after the remaining entries have been tried. Fix the reported companies and repeat the two commands with the original directories. A registry publication failure stops the batch. Retain the stack state and retry once the writer is available. Never delete a volume to force a retry.
- The sibling `.provision.lock` prevents simultaneous additions. The ordinary registry lock protects each publication. Other companies can still be suspended during a build. After an interruption verify that the writer has exited before clearing a stale lock.
- Use `npm run company -- challenge north` to obtain the DNS record. Complete [domain verification](COMPANIES.md#register-and-activate) and repeat for each company. A successful build grants no public access. Batch mode leaves DNS, certificate issuance and cloud resources unchanged.

## Start a private registry reader

For an existing single web process, `COMPANY_ROUTES_FILE` still works. To run several replicas without mounting the registry in each one, start the reader on the operator host. Give it a read-only directory mount for the registry, including atomic file replacements. It needs no company state directory, mail settings, payment keys or Docker socket.

In a private directory create a reader credential **once**. Store its 64 lowercase hexadecimal characters in a regular owner-only file. Keep the value out of terminal output, shell arguments, logs, shared folders and the repository. This example uses a new private directory and refuses to overwrite an existing one.

```sh
umask 077
mkdir "$HOME/.fairfirst-reader" &&
  openssl rand -hex -out "$HOME/.fairfirst-reader/web.registry-token" 32
```

In the reader process environment set `COMPANY_ROUTES_FILE` to the authoritative absolute path. Use the private file created above.

```sh
unset COMPANY_ROUTES_JSON COMPANY_REGISTRY_URL
export COMPANY_REGISTRY_TOKEN_FILE="$HOME/.fairfirst-reader/web.registry-token"
export COMPANY_REGISTRY_PORT=4530
npm run managed:registry
```

The service listens on `127.0.0.1`. It accepts authenticated `GET /v1/route` requests and returns only the selected company's ID, hostname, API origin and certificate expiry. It exposes no list, DNS challenges or administrative writes. Never forward a public path to it. Keep authorization headers out of logs and disable caching at any private proxy.

## Start web replicas

Build the workspaces with `npm run build`. Use a clean environment and an owner-only copy of the reader credential on each web host. For the local rehearsal run the following command in two separate terminals, changing the second port to `3002`.

```sh
unset COMPANY_ROUTES_FILE COMPANY_ROUTES_JSON NEXT_PUBLIC_API_BASE_URL
export COMPANY_REGISTRY_URL=http://127.0.0.1:4530
export COMPANY_REGISTRY_TOKEN_FILE="$HOME/.fairfirst-reader/web.registry-token"
export MANAGED_WEB_PORT=3001
npm run managed:web
```

Place the replica ports behind your HTTPS front end. Preserve the exact browser Host header. The website sends a separate server-side lookup with its own credential and a unique request ID. Neither browser cookies nor browser authorization headers enter the registry request. The selected API sees the company-scoped request without the reader credential. The web application does not cache a successful lookup across requests.

**Reader transport.** Replicas use a dedicated Node HTTP request for each loopback lookup. A response must arrive within the lookup deadline, echo the request's unique reference and fit in a small JSON response. A redirect, an oversized or mismatched response, or an unavailable reader blocks the request. Remote readers still require HTTPS. Route decisions and failed writes are never replayed by this client.

**Host boundaries.** Batch-created APIs bind to the local loopback interface. These replicas must share that host's network namespace. For a separate web host, expose the reader through a trusted private HTTPS proxy, set `COMPANY_REGISTRY_URL` to its HTTPS origin and [register reachable private HTTPS APIs](COMPANIES.md#register-and-activate). A remote reader URL rejects plaintext or loopback API routes. Keep registry traffic and internal API traffic off the public ingress. The [cloud rehearsal](CLOUD_PROVISIONING.md#local-results) exercises private HTTPS, certificate rotation and registry outages with three API stacks on one computer. Physical inter-host transport and live cloud infrastructure still need deployment-specific checks.

## Check operation and recovery

| Observation | Action |
| --- | --- |
| HTTP 421 | Check the exact hostname, activation, suspension and certificate expiry. A new registration must pass verification. |
| HTTP 503 for all companies | Verify the reader process, three-second lookup deadline, registry format and matching token files. Restore the current registry or reader. Web processes retry on the next request. |
| One replica returns 503 | Check its token permissions and configured origin. Check the private network path and confirm that the web and API ports differ. |
| Rotate credentials | Replace the reader file and each replica's copy using private atomic writes. A replica with the previous value will return 503 until it receives the new value. Drain traffic or schedule a maintenance window. |

The reader is a shared dependency. Losing it stops new routed requests, including ticket callbacks and online scanning. A stale route cannot safely override a suspension. Keep a protected backup and monitor the reader. For rollback, remove remote lookup settings, point each web process at the current authoritative read-only registry and restart it only where the configured APIs are reachable.

## Run local checks

```sh
npm run test:company
npm run trial:replicas
```

The first command uses Docker to create two independent companies from one plan, repeat the apply, verify isolation and rehearse database recovery. The second launches two Next.js processes, a private reader and two synthetic APIs. It checks activation, cross-company isolation, immediate suspension, verified resumption, expiry, malformed data, token rotation and service restart. Both use disposable files. No external accounts, real inboxes or cloud credentials are needed.

For concurrent traffic, [run the P5.2 load rehearsal](LOAD_TESTING.md). It sends sales and scanner requests through both replicas with separate PostgreSQL databases and verifies that suspension survives a registry outage.
