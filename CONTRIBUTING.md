# Contributing to ihatestubhub

Thank you for helping build fair, open-source ticketing infrastructure that protects fans and live-event organizers from secondary scalping.

## Mission Alignment & Non-Negotiable Invariants

Before proposing features or submitting pull requests, ensure your changes uphold the core invariants of `ihatestubhub`:

1. **No Scalper Markup:** Resale pricing must never exceed 100% of original paid face value (`resalePriceCapBps <= 10000`). Pull requests introducing dynamic surge resale, auction markups, or speculative pricing will not be merged.
2. **Zero Platform Profit Commission:** `platformProfitCents` must remain `0`. Fee handling may only cover verifiable third-party payment gateway costs (`ORGANIZER_ABSORBS`, `AT_COST_PASSTHROUGH`, or `SPLIT_AT_COST`).
3. **Zero Escrow Pools:** Never introduce designs that hold pooled buyer deposits on the platform's balance sheet. Require confirmed payment before the atomic ticket swap. Record the seller obligation in that transaction and attempt settlement after commit.
4. **Integer-Cent Financial Math:** All monetary values must be stored and calculated as integer cents (smallest currency unit). Floating-point money arithmetic is forbidden.
5. **Privacy-by-Default Identity:** Never persist raw government ID documents or plaintext phone numbers inside the application database. Store only irreversible salted hashes and external KYC provider references.
6. **Jurisdiction Honesty:** Transfer restrictions must remain configurable per event via `PolicyConfig` and respect statutory transferability protections where applicable.

## Local Development Workflow

Prerequisites: Node.js 22+ and npm 10+. The default test suite runs on embedded PGlite. The additional `npm run test:issuance:postgres` and `npm run test:containers` checks require local Docker. See [P0.1 verification](docs/PAYMENT_SAFETY.md#reproduce-locally).

## Git privacy

Use the project identity in this checkout before making a commit or an annotated tag. These settings apply only to this repository. Check that your editor does not override them.

```bash
git config --local user.name "ihatestubhub Project"
git config --local user.email "project@ihatestubhub.invalid"
git config --local user.useConfigOnly true
npm install
npm run security:scan
npm run security:history
npm run security:test
```

Installing dependencies activates the hooks in `.githooks/`. The pre-commit and commit-msg hooks check your effective Git identity, staged files and commit message. The pre-push hook checks the actual outgoing branches and tags, including previously deleted files, merge parents, commit headers, messages and tag annotations. It also runs the working tree scan, type checks and tests.

The history check needs a full clone. It accepts the project identities and the platform bots listed in `scripts/check-git-privacy.mjs`. Use reserved example domains for fixtures. Keep personal details out of file and ref names. The only exception for an individual reviewer handle is `.github/CODEOWNERS`. A clean scan cannot rule out sensitive text inside an image or a new credential format. Check screenshots and documents manually.

After a history rewrite, clone the cleaned branches again. Reapply any private work as reviewed changes. Merging an old branch could restore the data that was removed.

```bash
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
- Run `npm run build && npm run security:artifacts && npm run typecheck && npm test` locally before pushing.
- Complete the checklist in `.github/PULL_REQUEST_TEMPLATE.md`.

## License Agreement

By contributing to `ihatestubhub`, you agree that your contributions will be licensed under the [Apache License 2.0](./LICENSE).
