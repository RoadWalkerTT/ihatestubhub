# Contributing to ihatestubhub

Thank you for helping build fair, open-source ticketing infrastructure that protects fans and live-event organizers from secondary scalping.

## Mission Alignment & Non-Negotiable Invariants

Before proposing features or submitting pull requests, ensure your changes uphold the core invariants of `ihatestubhub`:

1. **No Scalper Markup:** Resale pricing must never exceed 100% of original paid face value (`resalePriceCapBps <= 10000`). Pull requests introducing dynamic surge resale, auction markups, or speculative pricing will not be merged.
2. **Zero Platform Profit Commission:** `platformProfitCents` must remain `0`. Fee handling may only cover verifiable third-party payment gateway costs (`ORGANIZER_ABSORBS`, `AT_COST_PASSTHROUGH`, or `SPLIT_AT_COST`).
3. **Zero Escrow Pools:** Never introduce designs that hold pooled buyer deposits on the platform's balance sheet. Use pre-authorized payment methods (`SetupIntent`) and atomic Refund-and-Reissue.
4. **Integer-Cent Financial Math:** All monetary values must be stored and calculated as integer cents (smallest currency unit). Floating-point money arithmetic is forbidden.
5. **Privacy-by-Default Identity:** Never persist raw government ID documents or plaintext phone numbers inside the application database. Store only irreversible salted hashes and external KYC provider references.
6. **Jurisdiction Honesty:** Transfer restrictions must remain configurable per event via `PolicyConfig` and respect statutory transferability protections where applicable.

## Local Development Workflow

Prerequisites: Node.js 22+ and npm 10+. No Docker daemon is required for local development or integration testing (embedded PGlite PostgreSQL is used automatically when `DATABASE_URL` is unset).

Running `npm install` automatically activates the repository's `.githooks/` via `git config core.hooksPath .githooks`:
- **`pre-commit`:** Scans all staged files for secrets, tokens, forbidden `.env`/key files, and CWE-798 hardcoded secret fallbacks.
- **`pre-push`:** Scans tracked and non-ignored untracked files and every unpushed commit diff (`@{u}..HEAD`) for secrets, then runs `npm run typecheck` and `npm test` before any push leaves your machine.

```bash
npm install
npm run security:scan
npm run build
npm run typecheck
npm test
```

Run the API and Web portal locally:

```bash
npm run dev:api
npm run dev:web
```

## Testing Expectations (TDD)

Every behavioral change must include automated tests:

- **Domain & Cryptography (`packages/core`):** Add pure unit tests in `packages/core/src/__tests__/`.
- **Ledger, Concurrency, Payments, & Gate Flows (`apps/api`):** Add PostgreSQL integration tests in `apps/api/src/__tests__/` verifying ACID transactions, state transitions, and failure rollback paths.

## Commit & Pull Request Conventions

- Follow [Conventional Commits](https://www.conventionalcommits.org/): `feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`.
- Keep pull requests focused on a single concern.
- Run `npm run build && npm run typecheck && npm test` locally before pushing.
- Complete the checklist in `.github/PULL_REQUEST_TEMPLATE.md`.

## License Agreement

By contributing to `ihatestubhub`, you agree that your contributions will be licensed under the [Apache License 2.0](./LICENSE).
