# Cloud & Self-Hosting Deployment Guide

For Google Cloud Run, AWS ECS Fargate and Azure Container Apps, see the [deployment architecture diagram](MULTICLOUD.md#deployment-architecture) and [local verification steps](MULTICLOUD.md#local-verification).

For an organizer-branded website, set `SITE_CONFIG_JSON` on both services and follow the [customization guide](CUSTOMIZATION.md). This setting is public. Keep all credentials separate.

`ihatestubhub` ships with a **runtime same-origin API proxy** (`/api-proxy/[...path]`) inside `@ihatestubhub/web`. That means:

1. You never need to rebuild the Next.js Docker image when changing the backend API URL.
2. First-party `HttpOnly` session cookies (`fth_session`) work cleanly over HTTPS without cross-origin cookie blocking.
3. Internal cluster networking (Docker Compose, Fly.io 6PN, Kubernetes Services) works directly via `API_INTERNAL_URL`.

---

## Option 1: Render Blueprint (1-Click Full Stack)

This repository includes [`render.yaml`](../render.yaml), which provisions:
- An isolated, in-memory PGlite database for the interactive demo. All demo state is lost on restart.
- `ihatestubhub-api` (Hono API with `/health` check and auto-generated secrets)
- `ihatestubhub-web` (Next.js portal proxying to `ihatestubhub-api`)

The blueprint is for a public demo with mock payments. It enables OTP previews and reset explicitly. For an existing deployment with persistent data, keep the database, disable `DEMO_SANDBOX_MODE` and `SEED_DEMO_DATA`, and use a separate service for demos. Sandbox startup rejects any configured database URL or PGlite data directory.

Steps:
1. Fork or push this repository to GitHub.
2. In Render Dashboard, select **New -> Blueprint**, choose your repository, and apply `render.yaml`.
3. `/api-proxy/[...path]` automatically normalizes Render's `host:port` internal address into `http://<host>:<port>` with zero manual configuration required.

---

## Option 2: Fly.io (Private 6PN Networking)

Deploy the API first, attach managed Postgres (or keep embedded PGlite for ephemeral demos), then deploy the Web portal:

```bash
# 1. Deploy API
fly launch --config fly.api.toml --copy-config --no-deploy
fly secrets set IDENTITY_PEPPER="$(openssl rand -hex 32)" STRIPE_WEBHOOK_SECRET="$(openssl rand -hex 32)" EXTERNAL_ISSUER_WEBHOOK_SECRET="$(openssl rand -hex 32)"
fly deploy --config fly.api.toml

# 2. Deploy Web Portal (talks to API over Fly private network)
fly launch --config fly.web.toml --copy-config --no-deploy
fly deploy --config fly.web.toml
```

---

## Option 3: Railway

1. Create a new Railway project with two services pointing at this repository plus a Railway PostgreSQL plugin (and optional Redis plugin):
   - **API Service:** Dockerfile `apps/api/Dockerfile`, attach `DATABASE_URL` and optional `REDIS_URL`. Set `IDENTITY_PEPPER`, `STRIPE_WEBHOOK_SECRET` and `EXTERNAL_ISSUER_WEBHOOK_SECRET` as secret variables.
   - **Web Service:** Dockerfile `apps/web/Dockerfile`, set `API_INTERNAL_URL=http://${{api.RAILWAY_PRIVATE_DOMAIN}}:4000`.

---

## Option 4: Local Docker Compose

Compose binds to loopback and uses development mode with mock payments. Store a URL-safe `POSTGRES_PASSWORD` in the ignored `.env` file. For a new volume, use the [password generation command in the README](../README.md#docker-compose-and-cloud-deployments). For an existing volume, supply its current password.

```bash
docker compose up --build -d
```

Services:
- Web Portal: `http://localhost:3000`
- API + OpenAPI 3.1 Spec: `http://localhost:4000/openapi.json`
- PostgreSQL 16 + Redis 7 pre-wired with health checks.

---

## Production Go-Live Checklist

**Beta release gate** — Keep live sales closed. The server accepts provider test settings only. These steps prepare a private rehearsal. For an isolated test installation follow the [opt-in Stripe Checkout guide](PAID_PILOT.md#dedicated-test-installation). Leave `STRIPE_CHECKOUT_ORIGIN` empty for free events and infrastructure tests. The endpoint signing secret from a registered sandbox endpoint must replace any mock-only random value before testing delivery.

1. Use `NODE_ENV=production`, `DEMO_SANDBOX_MODE=false` and `SEED_DEMO_DATA=false`. Keep service secrets in private storage. Follow the [organizer and mail setup](STAFF_ACCESS.md). The local inbox test does not establish external delivery.
2. Prepare PostgreSQL 16+ and Redis 7+. Before starting against existing data, review the [payment reference check](PAYMENT_SAFETY.md#inventory-and-settlement). Compose and Fly start without seed data.
3. Keep `PAYMENT_PROVIDER=mock` for an infrastructure check. Simulated charges are disabled on persistent installations. Use only disposable in-memory demos for walkthroughs.
4. Before any paid pilot, verify customer and staff sign-in, hosted test checkout, webhook replay, refunds and dispute handling in a dedicated provider sandbox. Check each event policy with the organizer.
5. Assign staff to events and gates, then [rehearse scanning](VENUE_SCANNING.md), duplicate entry, network loss and recovery on actual devices.
