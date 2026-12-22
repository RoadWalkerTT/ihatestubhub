# Paid-site migration rehearsal

**Paid-site moves remain disabled.** The [operator migration workflow](MIGRATION.md) accepts free-event sites only. This experiment checks what a paid-site transfer would have to preserve. It uses disposable databases, generated identities, an in-memory inbox and a simulated processor. It cannot read an existing installation or switch public traffic.

## Run the offline check

After installing the workspace dependencies, run these commands at the repository root.

```sh
npm run build --workspace=@ihatestubhub/core
npm run build --workspace=@ihatestubhub/api
npm run trial:paid-migration
node --test scripts/paid-migration.test.mjs
```

The rehearsal takes no arguments. It creates private temporary files, runs the application locally and removes its data on exit. It needs no provider credentials, Docker daemon, paid infrastructure or real customer records. The program prints only counts and settlement states. A failed assertion stops the run.

## What the test proves

The ticket API runs against separate on-disk PGlite databases. The rehearsal takes a checkpoint, wraps the private data archive with the [existing transfer package](../scripts/move-package.mjs) and restores a fresh directory. The application is closed on one side before the other starts. The origin, company ID, payment account, organizer identity and customer identities must remain consistent across moves. Each receiver has a new endpoint signing secret.

| Stage | Paid orders | Open checkouts | Active tickets | Revoked seller tickets | Seller refund |
| --- | ---: | ---: | ---: | ---: | --- |
| Source before transfer | 2 | 2 | 1 | 1 | Held |
| Original reopened after rejected activation | 2 | 2 | 1 | 1 | Held |
| Destination after a delayed payment and refund | 3 | 1 | 2 | 1 | Released |
| Return to fresh storage after new writes | 4 | 0 | 3 | 1 | Released |

1. A customer buys the last seat in one tier and resells it through the waitlist. The buyer receives a replacement ticket. The simulated processor accepts the seller refund and leaves it pending. Two other customers reserve seats in a second tier.
2. The receiving side rejects a mismatched company, organizer or processor account. Before any new writes, a clean rollback checks the original ledger against the frozen candidate, clears old sessions and challenges, and requires new customer sign-ins.
3. A payment and the seller refund complete while the application is stopped. The receiver rejects callbacks signed with the old secret and a notification whose processor receipt has the wrong amount. A correctly signed callback, a browser return and repeat deliveries settle one reservation and release one refund.
4. The original database now lacks new writes. The rehearsal refuses to reopen that stale copy. It takes a fresh reverse snapshot, completes the final payment during the pause and checks the browser return before the redelivered webhook. Replaying earlier payment and refund events preserves the original order IDs, ticket IDs and owners.

The checks use the application's Stripe adapter, Checkout receipt validation, webhook handlers, refund reconciliation and wallet routes with simulated SDK responses. The regression suite runs the free-site migration checks against the fixture's actual SQL results and requires them to reject paid data.

## Before considering a real transfer

The experiment keeps one company scope and one processor account for the entire run. It does not authorize a change of merchant, company ID or domain. It uses an embedded database archive, simulated signatures and sequential application processes. It leaves the production migration commands unchanged.

An independent rehearsal would need two controlled hosts, PostgreSQL backups, server and worker fencing, owner verification, a dedicated provider sandbox with a registered endpoint on each side, real inboxes and a coordinated DNS and TLS handoff. Verify provider-side redelivery, delayed refunds, disputes, disabled old credentials, offline scanner reconciliation and cancellation of queued writes. Compare actual payment and settlement records on both sides before reopening traffic. Never restore an older database over a newer payment ledger.
