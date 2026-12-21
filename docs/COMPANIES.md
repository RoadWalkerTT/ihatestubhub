# Host multiple ticket companies

The v0.8 preview runs one or more Next.js web processes in front of **one private API and database per company**. Each company manages its own site, events, staff, wallet balances, gate records and payments. Platform operators configure the mapping. Customers and staff sign in at the company's hostname.

For persistent free-event sites, follow [optional managed hosting](MANAGED_HOSTING.md). It covers the shared web service, private onboarding, resource estimates and moving a guided installation in either direction.

## Try two companies locally

After installing dependencies, run the following commands from the project root.

```sh
npm run build
npm run demo:companies
```

Open [Harbor Hall](http://127.0.0.1:3450/organizer) and [Orchard Theatre](http://localhost:3450/organizer) in two tabs of the same browser. Keep the hostnames as shown. Sign in with **Use demo organizer** and the on-screen test code on each site.

1. Change the site name in Harbor Hall, save the draft and publish it. Compare both homepages and `/embed` pages. Only Harbor should change.
2. Open **Gate team** and choose **Create an event**. Harbor starts in USD and Orchard in GBP. Each company can reuse the same event slug. The two catalogs initially contain identical sample shows with independent records.
3. Open [Team access](ORGANIZER.md#delegate-company-access) on each site. Assign the same fictional address to **Website designer** at Harbor and **Finance** at Orchard. In a separate browser profile, sign in at each `/organizer` with that address. Verify the different tools and remove access at Harbor. Refresh Orchard to confirm that its session still works.
4. Invite a fictional gate employee to one company. Check the assignments on the other. Sign out in one tab and refresh the other.
5. Stop the demo with Ctrl+C. The APIs use mock payments and disposable in-memory databases. Restarting discards both companies’ data. Keep the demo on loopback.

## How requests are routed

```mermaid
flowchart TB
  H["harbor.example.invalid"] --> W
  O["orchard.example.invalid"] --> W
  W["Shared web service<br/>Exact Host lookup"]
  P1["Platform operator"] -->|"register, verify, suspend"| M[("Managed registry")]
  M -->|"read-only file"| W
  M --> SVC["Private route lookup"]
  SVC -->|"one active route per request"| W
  J["Static mapping (alternative)"] --> W
  W -->|"harbor"| A["Harbor API"]
  W -->|"orchard"| B["Orchard API"]
  W -->|"Unknown or inactive host"| X["HTTP 421"]
  A --> P[("Harbor database")]
  B --> Q[("Orchard database")]
  A --> R["Harbor provider settings"]
  B --> S["Orchard provider settings"]
  A -->|"harbor keys"| C[("Redis")]
  B -->|"orchard keys"| C
```

Storefronts, metadata, organizer pages, staff scanners, API requests, images and event widgets all use the same hostname lookup. The web proxy chooses the API address from server configuration. It ignores client-supplied company selectors and forwarded host hints. Unknown hosts receive HTTP 421. Invalid route configuration returns HTTP 503. An unavailable company API never falls back to a different company's settings.

Each API accepts business routes under `/companies/<id>`. A mismatched company prefix returns 404. The gateway adds this prefix internally. Existing browser paths such as `/api-proxy/api/events` stay unchanged. The API keeps `/health` and `/ready` available for internal checks. A company ID is a routing label. User authentication, gate permissions and provider signature checks still apply.

## Manage company domains

Use the `npm run company` command on a trusted operator machine with the built project. It manages routing for companies with their own private APIs. A company administrator cannot add or suspend other companies through the website. The operator can [provision an isolated Docker stack and configure certificate automation](COMPANY_OPERATIONS.md) or register an existing API. DNS changes remain with the domain owner.

### Register and activate

1. Run `npm run build`. Choose a private directory outside the repository and web root. Only the platform operator should have write access. Give the web service read-only access to the directory and registry file. The command creates files with mode `0600`. Use a matching service user with a read-only directory mount or an equivalent access policy. Mounting only the file can hide replacements.
2. Set `COMPANY_ROUTES_FILE` to an absolute path in that directory for the operator and web service. Leave `COMPANY_ROUTES_JSON` and `NEXT_PUBLIC_API_BASE_URL` empty. For an existing installation, prepare and verify the new registry separately before switching web replicas to it. Keep prior settings available for rollback.
3. [Prepare the private API](#configure-each-private-api) with a matching company ID. Run the following commands, substituting the actual directory, company ID, exact hostname and private API origin. Run `init` only once. It refuses to overwrite an existing registry.

```sh
export COMPANY_ROUTES_FILE=/srv/ticketing/companies.local.json
npm run company -- init
npm run company -- register harbor harbor.example.invalid http://harbor-api:4000
npm run company -- list
```

4. Publish the TXT value printed by `register` under `_fairfirst.<hostname>`. Use `npm run company -- challenge harbor` to display it again. Point the hostname at the intended front end and configure its HTTPS certificate. The example domain is fictional. No command writes to a DNS provider.
5. Run `npm run company -- verify harbor`. The operator checks the exact DNS TXT value, connects to the hostname on port 443 with certificate and hostname validation, and requires a ready response from `/companies/harbor/ready` on the selected API without following redirects. Only after all checks succeed does the web service start routing new requests for that company.
6. Use `npm run company -- list` to check status and certificate expiry in UTC. Keep the TXT record in place. Schedule [renewal checks](COMPANY_OPERATIONS.md#issue-and-renew-certificates) or repeat `verify` after installing a replacement certificate and before the recorded expiry. A failed verification leaves the previous registry unchanged. Expired entries stop routing even when the front end already has a replacement certificate.

### Suspend and restore

Run `npm run company -- suspend harbor` to block new requests at the shared web service. Suspension rotates the DNS challenge. To restore access, display the new record with `challenge harbor`, publish it, then run `npm run company -- resume harbor`. A routine `verify` cannot undo a suspension.

- Pending, suspended, unknown and expired sites return HTTP 421. A missing or corrupt file or conflicting configuration returns HTTP 503. New requests read the registry without a web restart. Each web replica needs the current file or the [private lookup service](REPLICAS.md#start-a-private-registry-reader).
- Suspension also blocks payment callbacks and scanner synchronization through this hostname. It leaves existing API sessions, private jobs, stored records and offline queues intact. Restrict direct API access, stop on-site entry, coordinate payment retries and reconcile devices before reopening. Revoke affected user access separately when required.
- The CLI reserves IDs, hostnames and API origins even while suspended. It serializes changes with a sibling `.lock` file and replaces the registry atomically. If interrupted, confirm that no operator process is writing before clearing a stale lock. Keep a private backup. File write access controls routing.
- To rehearse without public DNS, run `npm test`, `npm run test:signin` and `npm run test:e2e -- e2e/platform.spec.ts` after building. They use simulated TXT records, temporary local certificates and disposable APIs.

## Configure a shared web service

For a manually managed deployment, leave `COMPANY_ROUTES_FILE` empty. Static mappings take effect on restart and rely on the operator for domain verification, certificate checks and suspension.

Use this example as the value of **`COMPANY_ROUTES_JSON`** on the web service only. Use deployment configuration to supply the real mapping. Keep provider credentials, personal information and database URLs out of it.

```json
[
  {"id":"harbor","host":"harbor.example.invalid","api":"http://harbor-api:4000"},
  {"id":"orchard","host":"orchard.example.invalid","api":"http://orchard-api:4000"}
]
```

- Each ID, host and API origin must be unique. IDs use 1–48 lowercase letters, digits and hyphens with a letter first. Choose a stable ID. Each company has one exact lowercase hostname. Ports cannot distinguish companies.
- Use an HTTP or HTTPS origin for the API without a trailing slash, path, credentials, query or fragment. The example assumes a private service network. Keep the API private. Use HTTPS for the public website and preserve the validated public `Host` header through the load balancer. Include the hostname in any shared cache key. Keep authenticated responses out of shared caches.
- Leave `NEXT_PUBLIC_API_BASE_URL` unset at build time and runtime. The shared web service uses the same-origin proxy. It ignores the single-company `API_INTERNAL_URL` and `SITE_CONFIG_JSON` defaults in this mode. Restart the web service after updating the mapping.
- Files built into the web service's `public/` directory are shared public assets. Use the organizer uploader or a company-specific public asset origin for distinct branding. The organizer stores private drafts and uploads in the company's database.

## Configure each private API

1. Set `COMPANY_ID` to the matching ID and `SITE_CONFIG_JSON` to that company's [public defaults](CUSTOMIZATION.md). Run a separate service for each ID. All replicas of the same service use the same ID and database.
2. Give each service its own PostgreSQL database and restricted database user. A PostgreSQL server can host multiple databases. Redis locks and rate limits include the company ID. If sharing Redis, keep IDs unique throughout that Redis namespace.
3. Supply independent runtime credentials for identity, payments, webhook verification and [organizer sign-in](ORGANIZER.md#configure-a-real-deployment). Follow the [deployment guide](DEPLOYMENT.md). Disable demo seeding and sandbox mode. For Stripe, the public callback path is `/api-proxy/webhooks/stripe` on that company's hostname.
4. Verify the intended domain, site title, currency, payment account and email relay for each company. Rehearse sign-in, publishing, webhook handling and [gate recovery](VENUE_SCANNING.md) on both sites. Use test data before accepting orders.

The web service is trusted to reach all configured APIs. The [single-host operations guide](COMPANY_OPERATIONS.md) covers local provisioning, certificate hooks and database recovery. The cloud templates provision a standalone stack. Cloud automation for multiple companies and live checks remain on the [roadmap](../ROADMAP.md).

## Existing installations and migration

For a site installed with `npm run setup`, use [the guided move](MANAGED_HOSTING.md#move-a-free-event-site). Its database is already bound. The standalone instructions below apply to installations without a company ID.

Leaving all company settings empty preserves standalone routing, session cookies and public configuration. The first start records the database's scope in the single row of `installation_scope`. The empty string identifies a standalone installation. A different or missing company ID on a bound database stops startup and rolls back the schema transaction. The API also refuses to claim an existing populated, unmarked ticket database as a new company.

To move an existing standalone company, first run the upgraded API in standalone mode on a verified backup copy. Confirm the original site and records, sync outstanding queues and schedule downtime. Stop every API and worker writing to the database. Back up the database and verify the target before changing the binding. The following example applies only to the standalone database intended for `harbor`.

```sql
UPDATE installation_scope
SET company_id = 'harbor'
WHERE id = 1 AND company_id = ''
RETURNING company_id;
```

Require exactly one returned row. Start only the matching company service, configure the web route and verify the site before reopening. Users must sign in again because the cookie name changes. Keep the old domain available until its offline queues are clear. Browser storage belongs to the original site and profile. For rollback, stop writes and restore the verified backup and original settings, accounting for any new transactions first.

## Regression checks

- `npm run test:company` provisions two private stacks and exercises per-company recovery and rollback.
- `npm run trial:replicas` exercises [two local web processes](REPLICAS.md#run-local-checks) with simulated APIs. Check routing, suspension, expiry, key rotation and recovery from a registry outage.
- `npm test` covers mapping validation, storage binding, API access by role and private gate access after retirement. The narrower `npm run test:payments` includes two simulated Stripe accounts and separate local mail relays. It checks cross-company code rejection, signed callback routing, replay, ticket reissue and seller refunds.
- After building and installing Chromium, run `npm run test:e2e -- e2e/companies.spec.ts e2e/roles.spec.ts e2e/platform.spec.ts` for the workspaces, domain suspension and hostname routing.
- Run `npm run test:e2e -- e2e/company-exports.spec.mts e2e/company-scanners.spec.ts` for [studio downloads](ORGANIZER.md#export-company-data) and offline scanners in both directions. The download tests use two private APIs and separate hosting ledgers. The scanner tests use two demo companies with matching event slugs and gate labels. See the [Beta plan](plans/BETA.md#company-isolation) for the remaining external checks.
- `npm run test:containers` checks database binding and simultaneous role changes with PostgreSQL and separate Redis locks and rate limits on disposable local containers.
