# Host multiple ticket companies

The v0.8 preview runs one Next.js web service in front of **one private API and database per company**. Each company manages its own site, events, staff, wallet balances, gate records and payments. Platform operators configure the mapping. Customers and staff sign in at the company's hostname.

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
  W -->|"harbor"| A["Harbor API"]
  W -->|"orchard"| B["Orchard API"]
  W -->|"Unknown host"| X["HTTP 421"]
  A --> P[("Harbor database")]
  B --> Q[("Orchard database")]
  A --> R["Harbor provider settings"]
  B --> S["Orchard provider settings"]
  A -->|"harbor keys"| C[("Redis")]
  B -->|"orchard keys"| C
```

Storefronts, metadata, organizer pages, staff scanners, API requests, images and event widgets all use the same hostname lookup. The web proxy chooses the API address from server configuration. It ignores client-supplied company selectors and forwarded host hints. Unknown hosts receive HTTP 421. Invalid route configuration returns HTTP 503. An unavailable company API never falls back to a different company's settings.

Each API accepts business routes under `/companies/<id>`. A mismatched company prefix returns 404. The gateway adds this prefix internally. Existing browser paths such as `/api-proxy/api/events` stay unchanged. The API keeps `/health` and `/ready` available for internal checks. A company ID is a routing label. User authentication, gate permissions and provider signature checks still apply.

## Configure a shared web service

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

The web service is trusted to reach all configured APIs. Operators control DNS, certificates, API deployment, secrets and backups. The current cloud templates provision a standalone stack. Automatic company provisioning, domain ownership verification, cross-company administration and live cloud checks remain on the [roadmap](../ROADMAP.md).

## Existing installations and migration

Leaving both company settings empty preserves standalone routing, session cookies and public configuration. The first start records the database's scope in the single row of `installation_scope`. The empty string identifies a standalone installation. A different or missing company ID on a bound database stops startup and rolls back the schema transaction. The API also refuses to claim an existing populated, unmarked ticket database as a new company.

To move an existing standalone company, first run the upgraded API in standalone mode on a verified backup copy. Confirm the original site and records, sync outstanding queues and schedule downtime. Stop every API and worker writing to the database. Back up the database and verify the target before changing the binding. The following example applies only to the standalone database intended for `harbor`.

```sql
UPDATE installation_scope
SET company_id = 'harbor'
WHERE id = 1 AND company_id = ''
RETURNING company_id;
```

Require exactly one returned row. Start only the matching company service, configure the web route and verify the site before reopening. Users must sign in again because the cookie name changes. Keep the old domain available until its offline queues are clear. Browser storage belongs to the original site and profile. For rollback, stop writes and restore the verified backup and original settings, accounting for any new transactions first.

## Regression checks

- `npm test` covers mapping validation, storage binding and cross-company API access.
- `npm run test:e2e -- e2e/companies.spec.ts e2e/roles.spec.ts` exercises the workspaces and both sites through a single web server after building and installing Chromium.
- `npm run test:containers` checks database binding and simultaneous role changes with PostgreSQL and separate Redis locks and rate limits on disposable local containers.
