# P5.4 · Private company deployments

Use this workflow to prepare multiple companies behind a shared website. Each company has its own Terraform directory, API service, database, Redis endpoint and secret references. Operators can use one provider for all companies or choose a target for each. A small team running one site can continue using the [guided installer](SELF_HOSTING.md) or the [standalone cloud templates](MULTICLOUD.md#deployment-architecture).

```mermaid
flowchart LR
    operator["Company CLI"] -->|prepare| plans["One Terraform root per company"]
    plans -->|reviewed deployment| services["Private API services"]
    operator -->|check scoped readiness| services
    operator -->|register as pending| registry[("Operator registry")]
    registry --> reader["Private reader"]
    web["Shared web replicas"] -->|HTTPS lookup by host| reader
    browser["Visitor"] -->|public HTTPS| web
    web -->|private HTTPS for selected company| services
    services --> data[("Separate PostgreSQL and Redis per company")]
```

## Rehearse locally

Use Node.js 22+, OpenSSL, Docker Compose v2 and Terraform 1.10 or later in the 1.x series. CI uses Terraform 1.12.2. From the repository root, run the following in order.

```sh
npm ci
npm run build
npm run test:cloud
npm run test:containers
npm run trial:cloud
```

The first run can download packages, providers and base images. No provider account or cloud credentials are needed. `test:cloud` installs the pinned providers for reuse by `trial:cloud`. The trial uses a temporary private operator directory, mock providers, local TLS listeners, Docker and two production web processes. Only its own child processes resolve the test names to loopback. The system trust store and DNS settings stay unchanged.

### Local results

Revision `3786c7a` passed with Terraform 1.12.2, Node.js 26.3.0 and Docker Desktop. Both standalone and company modes are covered.

| Exercise | Observed result |
| --- | --- |
| Template tests | 7 Google, 8 AWS and 7 Azure mock tests passed. AWS checks included an internet-facing load balancer and an incorrect health path. |
| Generated workspaces | One additional mock plan per cloud verified the company, API image, site title, readiness path and secret reference using the generated inputs. |
| Repeat deployment | Three local Compose projects retained all 9 containers, 3 networks, 3 data volumes and 3 private drafts. No container restarted. |
| Registration retry | Unavailable sites stayed out of the registry. When the third API became reachable, only that site was added. The first two DNS challenges remained unchanged. |
| Private routing | Both replicas served the expected company. An incorrect certificate blocked that API. Rotation restored access without restarting the web processes. |
| Outage | Registry loss returned HTTP 503. Recovery restored the active routes and kept the suspended site closed with HTTP 421. |

The final report must show `cleaned: true` and a successful exit. These results cover one machine. The local API images use the company and website settings from the generated inputs. Terraform used mocked plans. Actual provider identity, network reachability, repeated cloud applies, public DNS and managed certificate renewal still need separate verification.

## Prepare an operator batch

Use the [private operator directories](COMPANY_OPERATIONS.md#provision-a-persistent-company) and an initialized registry. Keep the same `COMPANY_ROUTES_FILE` and `COMPANY_STATE_DIR` for every writer. Create `$COMPANY_STATE_DIR/cloud.private.json` at mode `0600` outside the checkout. This fictional example is sufficient to try the local planning and preparation commands.

```json
{
  "version": 1,
  "companies": [
    {
      "id": "north",
      "host": "north.example.invalid",
      "api": "https://north.private.invalid",
      "target": "gcp",
      "name": "tickets-north",
      "release": "v1",
      "registry": "us-central1-docker.pkg.dev/example-project/tickets",
      "project_id": "example-project",
      "region": "us-central1",
      "network": "example-network",
      "subnetwork": "example-subnet",
      "site_config": { "site": { "title": "Venue north" } }
    }
  ]
}
```

Each row needs a unique company ID, public hostname, canonical private HTTPS API origin and service name. Use an immutable release tag and the registry prefix without a scheme. Use the [target-specific inputs](MULTICLOUD.md#deploy-later-to-one-environment) for the selected provider only.

| Target | Additional fields |
| --- | --- |
| `gcp` | `project_id`, `region`, `network`, `subnetwork` |
| `aws` | `region`, `private_subnet_ids` as an array, `security_group_id`, `target_group_arn`, `execution_role_arn` |
| `azure` | `resource_group_name`, `container_app_environment_id`, `identity_id`, `vault_uri` |

See the [synthetic examples](../scripts/cloud/fixture.mjs) for all three formats. Optional fields are public `site_config`, `staff_login`, `payment_provider` and `identity_methods`. Use the [cloud secret store](MULTICLOUD.md#private-configuration) for private values including inbox addresses, keys, credentials and tokens. Public website fields can enter Terraform state and the browser.

```sh
npm run company -- cloud-plan
npm run company -- cloud-prepare
npm run company -- cloud-plan
```

- `cloud-plan` validates the entire batch against existing routes and prepared targets. It reports `create`, `keep` or `update-release` without contacting a provider.
- `cloud-prepare` creates `$COMPANY_STATE_DIR/cloud.v1/<id>/<target>/` with the provider files, lock file and `terraform.tfvars.json`. The matching runtime module is beside the target directory. These steps do not run Terraform or open routes.
- A second unchanged run should report `keep`. This describes the local inputs. Always check the provider account, backend, workspace and state before making a real change. An empty or missing state could lead to duplicate resources.
- A release change updates only the variable file. A changed provider, network, route, template or other binding stops preparation for review. A renamed company is a migration. Omitting a company retains its files, route and any suspension. Keep protected copies of the registry, entire workspace tree and Terraform state.

## Before a live deployment

Live infrastructure and image publication can incur charges. The following steps require separate authorization. The [standalone infrastructure requirements](MULTICLOUD.md#what-each-configuration-deploys) still apply with the following changes.

1. Supply private connectivity between the operator, [registry reader and web replicas](REPLICAS.md#start-a-private-registry-reader) and each API. Scope access to trusted callers. Check DNS resolution and certificate trust from each host. The CLI validates URL format only. A hostname alone cannot prove a private network path.
2. Set up dedicated data services and secrets per company. Publish the API image at `<registry>/api:<release>`. Each generated root sets `company_id` and deploys only the API on port 4000. Keep the shared website and registry outside the per-company roots.
3. For Google Cloud Run retain internal ingress and caller authentication. Provide an authorized private gateway that preserves application authorization headers. For AWS use an internal ALB, one dedicated HTTP/IP target group per service on port 4000 and health path `/companies/<id>/ready`. Restrict the task security group to the ALB. The deployer needs target group and load balancer metadata access. For Azure use internal ingress with a caller or gateway inside the Container Apps environment.
4. From the generated target directory initialize Terraform with the lock file read-only. Confirm the selected account and original state, inspect the plan, then apply only the approved plan. A repeat plan for unchanged infrastructure should show no changes. Investigate unexpected creation, replacement or deletion before proceeding. Preserve the same state when rolling back to a compatible image tag.
5. Check `/companies/<id>/ready` privately from the operator and web hosts. Check a different company path returns HTTP 404. Verify database isolation, image revision and dependency recovery before registering the route.

## Register verified services

```sh
npm run company -- cloud-register
npm run company -- list
```

The CLI probes each new API over HTTPS and saves ready entries as pending. It reports failures after trying the remaining companies. Correct readiness or trust problems and repeat `cloud-register`. Existing entries retain their status and challenge. Registration does not switch traffic to a new release or verify a provider's deployed revision.

Follow [domain verification](COMPANIES.md#register-and-activate) for each approved new site. Check the correct public website, sign-in and private registry outage behavior. Test certificate renewal, suspension and recovery on each provider. Record cost, deployment results, repeated plan, incidents and cleanup independently for each environment. Keep live credentials and raw logs private.
