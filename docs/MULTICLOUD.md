# Google Cloud, AWS and Azure

The three [Terraform configurations](../deploy/) deploy the application into **existing private infrastructure**. They use the same Linux web and API images. Start with the local checks below. Running the live steps later creates billable resources, including an always-on replica.

The default standalone mode runs the web and API together. For shared web replicas and independently deployed company APIs, use [private multi-host provisioning](CLOUD_PROVISIONING.md). The company mode sets `company_id`, uses internal API ingress on port 4000 and checks `/companies/<id>/ready`. The diagram and standalone deployment steps below assume the default mode.

## Deployment architecture

Choose one cloud per deployment. The dashed box groups the web and API containers in one Cloud Run instance, ECS Fargate task or Azure Container Apps replica. Only the web container accepts incoming traffic from the private endpoint.

```mermaid
flowchart TB
    accTitle: Private ticketing deployment on Google Cloud, AWS or Azure
    accDescr: An authorized client reaches the Next.js web container through one cloud's private ingress. The web proxy forwards API calls over loopback. Only the Hono API receives credentials and connects to PostgreSQL and Redis.

    subgraph entry["Private HTTPS access · choose one cloud"]
        gcp["Google Cloud<br/>Cloud Run ingress"]
        aws["AWS ECS Fargate<br/>Internal load balancer"]
        azure["Azure<br/>Container Apps ingress"]
    end

    subgraph runtime[" "]
        web["Next.js web · 8080<br/>Portal and API proxy"]
        api["Hono API · 4000<br/>Ticketing and worker"]
        web -->|"/api-proxy/* via loopback"| api
    end

    gcp --> web
    aws --> web
    azure --> web
    branding["Public website settings<br/>SITE_CONFIG_JSON"] -.-> web
    branding -.-> api
    secrets["Cloud secret store<br/>API credentials"] -.->|Inject at startup| api
    api --> db[("PostgreSQL<br/>Tickets and settlements")]
    api --> redis[("Redis<br/>Rate limits and locks")]

    style entry fill:transparent,stroke:#849cc4
    style runtime fill:transparent,stroke:#148062,stroke-dasharray:5 4
    classDef edge fill:#eaf1ff,stroke:#5073b8,color:#173564
    classDef app fill:#e2f6ef,stroke:#148062,color:#084834,stroke-width:2px
    classDef data fill:#f0ecff,stroke:#8267b6,color:#3c2d68
    classDef config fill:#fff3d9,stroke:#b27a23,color:#654006
    class gcp,aws,azure edge
    class web,api app
    class db,redis data
    class secrets,branding config
```

The dashed arrows show the configuration supplied at startup. Both services receive public website settings. Only the API receives credentials. Both containers run as unprivileged users.

To trace a request, start with `/api-proxy/ready` on the web container. Next.js forwards it to `http://127.0.0.1:4000/ready`. The API checks PostgreSQL and Redis and returns HTTP 503 if either is unavailable.

## Local verification

Use Node.js 22+, Docker with Compose v2 and Terraform 1.10+ (CI uses 1.12.2). The first run downloads public providers, packages and base images. No cloud account, cloud credentials, `.env` or Terraform variables are needed.

```sh
npm run security:scan
npm run test:cloud
npm run test:containers
```

- `test:cloud` checks formatting and provider schemas and runs [mocked Terraform plans](https://developer.hashicorp.com/terraform/language/tests/mocking) for all targets. It does not apply infrastructure.
- `test:containers` builds the two `linux/amd64` images. It starts an isolated Compose project with generated credentials, PostgreSQL and Redis. It checks that both images run unprivileged, that API credentials stay out of the web environment, and that the web page and proxy work. It checks the [embed and SDK](EMBEDDING.md), the empty event list, API unavailability and readiness through dependency outages and recovery. It removes the disposable project and volumes afterward.

After building the workspaces, run `npm run trial:cloud` to [verify generated Terraform inputs, repeated local deployments and private HTTPS routing](CLOUD_PROVISIONING.md#rehearse-locally).

These checks cannot verify your account permissions, DNS, networking, quotas, billing or live image pulls.

## What each configuration deploys

The API uses production mode, requires PostgreSQL and Redis, disables demo seeding and reset, and defaults to mock payments. One warm replica runs periodic offer expiry and settlements. Review worker behavior and database capacity before scaling.

| Target | Terraform creates | Supply before deploying |
| --- | --- | --- |
| [Google Cloud Run](../deploy/gcp/main.tf) | Internal service, runtime service account and per-secret accessor bindings | Project with Run, Compute, IAM, Artifact Registry and Secret Manager APIs enabled, regional VPC subnet, repository and a trusted caller with invocation rights |
| [AWS ECS on Fargate](../deploy/aws/main.tf) | Cluster, log group, task definition and private service | Private subnets, task security group, ECR repositories, execution role, internal HTTPS load balancer and attached IP target group |
| [Azure Container Apps](../deploy/azure/main.tf) | One internal container app with a managed identity attached and Key Vault references | Resource group, network-connected Container Apps environment, user-assigned managed identity, ACR and Key Vault |

- **Google Cloud** uses [Direct VPC egress](https://docs.cloud.google.com/run/docs/configuring/vpc-direct-vpc) for private addresses. Allow the subnet to reach the data services. The [API startup probe](https://docs.cloud.google.com/run/docs/configuring/healthchecks) gates web startup. [Instance-based CPU allocation](https://docs.cloud.google.com/run/docs/configuring/billing-settings) keeps the worker running between requests. Leave invoker authentication enabled.
- **AWS** uses [task networking](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/fargate-task-networking.html). Allow TCP 8080 only from the load balancer security group. Set the target group to HTTP 8080 with health path `/api-proxy/ready`. Provide private endpoints or outbound access for ECR, S3, logs and Secrets Manager. The execution role needs image pull, log write, [secret read](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/secrets-envvar-secrets-manager.html) and any required KMS decrypt permissions. The Terraform principal needs secret metadata access and permission to pass the execution role.
- **Azure** uses [multiple containers](https://learn.microsoft.com/en-us/azure/container-apps/containers) in the same replica. Allow the identity to pull from ACR and read [Key Vault secrets](https://learn.microsoft.com/en-us/azure/container-apps/manage-secrets). Ensure the environment can resolve private DNS and reach the vault, registry and data services. Local aliases respect the [20-character secret key limit](https://learn.microsoft.com/en-us/cli/azure/containerapp/secret). Internal ingress is for callers in the same environment.

## Public website settings

To [customize a deployment](CUSTOMIZATION.md), validate the exported `SITE_CONFIG_JSON` with `npm run site:check` after building. Then run `export TF_VAR_site_config_json="$SITE_CONFIG_JSON"` before planning. All three targets pass the JSON to both containers. Leaving this variable unset uses the default website. Use only public values as Terraform can record them in plans and state.

## Private configuration

Supply a dedicated PostgreSQL 16+ database and Redis 7+ endpoint reachable from the target. Use TLS with certificate verification and the trust roots required by your services. The database role must be able to create the application schema on startup. Use separate databases and credentials per environment.

Create one secret per row in the target's [Google Secret Manager](https://docs.cloud.google.com/run/docs/configuring/services/secrets), AWS Secrets Manager or Azure Key Vault. Substitute the deployment slug for `<name>`. Store each raw value directly in the secret store. Only the API receives these variables.

| Secret ID | API variable | Contents |
| --- | --- | --- |
| `<name>-database-url` | `DATABASE_URL` | PostgreSQL connection URL |
| `<name>-redis-url` | `REDIS_URL` | Redis connection URL |
| `<name>-identity-pepper` | `IDENTITY_PEPPER` | Stable independent random value, at least 32 bytes before encoding |
| `<name>-stripe-webhook-secret` | `STRIPE_WEBHOOK_SECRET` | Webhook signing secret, or an independent random value for mock payments |
| `<name>-external-issuer-webhook-secret` | `EXTERNAL_ISSUER_WEBHOOK_SECRET` | Independent issuer signing secret |
| `<name>-stripe-secret-key` | `STRIPE_SECRET_KEY` | Required only when `payment_provider` is `stripe` |
| `<name>-web-origin` | `WEB_ORIGIN` | Exact public HTTPS site origin without a path or trailing slash. Required for Stripe or a provider pilot. |

For a [provider rehearsal](DEPLOYMENT.md#provider-sandbox-checks) on Google Cloud, AWS or Azure, set `provider_pilot = true` only on an isolated deployment. Enable `staff_login` for email, set `payment_provider = "stripe"` for Stripe test mode, or enable both. The API checks its pilot settings at startup. Keep the default `provider_pilot = false` for production.

The default mock configuration rejects paid orders in production. These private endpoints alone cannot receive public Stripe callbacks. Plan a controlled HTTPS route for [payment notifications](DEPLOYMENT.md#customer-sign-in-and-primary-checkout) and outbound access from the API to Stripe.

To enable [customer, organizer and staff sign-in](ORGANIZER.md#configure-a-real-deployment), set `staff_login = true` and supply the following additional secrets. The flag is off by default. Permit outbound HTTPS from the API to your transactional email relay.

| Secret ID | API variable | Contents |
| --- | --- | --- |
| `<name>-organizer-email` | `ORGANIZER_EMAIL` | Dedicated organizer inbox |
| `<name>-otp-delivery-url` | `OTP_DELIVERY_URL` | Operator's HTTPS mail endpoint |
| `<name>-otp-delivery-token` | `OTP_DELIVERY_TOKEN` | Relay credential |

For [hosted verification](IDENTITY.md), set `identity_methods` to a list containing `"sms"`, `"kyc"` or both. The default is empty. Provide only the secret pairs for the selected methods. The private API needs outbound HTTPS to each relay. Route provider callbacks to `/api-proxy/webhooks/identity` on the company’s HTTPS origin.

| Method | Endpoint secret ID | Credential secret ID |
| --- | --- | --- |
| `sms` | `<name>-identity-sms-url` | `<name>-identity-sms-token` |
| `kyc` | `<name>-identity-kyc-url` | `<name>-identity-kyc-token` |

The templates reference secret identifiers. Keep actual credentials out of Terraform inputs, container builds, tracked files and command output. Use short-lived provider authentication outside this checkout. Keep machine-specific configuration and personal identifiers out of Git. `.github/CODEOWNERS` is the sole reviewer-handle exception. Treat state and saved plans as private. Configure a separate access-controlled, encrypted backend for each shared deployment before applying.

## Deploy later to one environment

For separate private company APIs, use the [company deployment procedure](CLOUD_PROVISIONING.md#before-a-live-deployment). The commands below deploy the standalone pair.

1. Authenticate to the selected cloud and its registry. Set `TARGET` to `gcp`, `aws` or `azure`. Export `TF_VAR_name` to a nonpersonal service slug of 6–24 lowercase letters, digits and single internal hyphens starting with a letter. Export `TF_VAR_registry` to the registry prefix without scheme or trailing slash. Supply provider-specific variables via `TF_VAR_<variable>` or an ignored `deploy/<target>/local.auto.tfvars` file.

| Target | Registry prefix | Additional Terraform inputs |
| --- | --- | --- |
| Google Cloud | `<region>-docker.pkg.dev/<project>/<repository>` | `project_id`, `region`, `network`, `subnetwork` |
| AWS | `<account>.dkr.ecr.<region>.amazonaws.com` | `region`, `private_subnet_ids` (JSON array), `security_group_id`, `target_group_arn`, `execution_role_arn` |
| Azure | `<registry>.azurecr.io` | `resource_group_name`, `container_app_environment_id`, `identity_id`, `vault_uri` (HTTPS base URL). Select the subscription with `ARM_SUBSCRIPTION_ID`. |

2. From a clean, reviewed release checkout, publish both images to the selected registry. Use a unique tag and enable immutable tags in the registry. The commands below publish images and apply real infrastructure.

```sh
set -eu
: "${TARGET:?Choose a cloud}" "${TF_VAR_registry:?Set registry}" "${TF_VAR_name:?Set service slug}"
export TF_VAR_release="$(git rev-parse HEAD)"
for app in api web; do
  docker buildx build --platform linux/amd64 --push \
    -f "apps/$app/Dockerfile" -t "$TF_VAR_registry/$app:$TF_VAR_release" .
done

terraform -chdir="deploy/$TARGET" init
terraform -chdir="deploy/$TARGET" plan -out=release.tfplan
```

3. Review the plan and account selection. Apply only the reviewed plan.

```sh
terraform -chdir="deploy/$TARGET" apply release.tfplan
```

4. From an authorized internal caller, check `/` and `/api-proxy/ready` (HTTP 200). Verify `/api-proxy/health` reports `postgres`, `redis` and `demoSandboxMode=false`. For AWS, use the existing load balancer URL. Google Cloud and Azure expose a `url` output. Use an authenticated request for Cloud Run.
5. To roll back, plan and apply the previous compatible image tag. Verify database compatibility first. After rotating secrets, refresh running tasks or revisions and retest readiness. Preserve the identity pepper unless you have a data migration plan. To retire the application, review `terraform plan -destroy` in its target directory before destroying it. Separately managed databases, registries, secrets and network resources remain.

Before opening ingress to real users, configure OTP delivery, an authenticated HTTPS entry point, webhook routing and live payment integrations. See the [go-live checklist](DEPLOYMENT.md#production-go-live-checklist).
