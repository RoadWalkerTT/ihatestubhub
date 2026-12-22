# P5.2 · Sales, admission and registry load

Repeat the test on hardware representative of the planned deployment before setting a capacity limit. The local profiles measure complete HTTP responses at the load generator, either in short bursts or over a sustained minute. Browser rendering, human sign-in, payment provider latency, real scanners and public network latency are outside the measurement.

## Run the rehearsal

Use a built checkout, Node.js, a local Docker engine and Compose with `--wait` support. Start with the small control. Run larger profiles one at a time on an otherwise idle machine.

```sh
npm ci
npm run build
npm run trial:load
npm run trial:load -- --stress --check-p95
npm run trial:load -- --stress --cold --check-p95
npm run --silent trial:load -- --stress --sustained --check-p95 --json
```

Use `npm run --silent trial:load -- --stress --json` for an aggregate JSON report on standard output. The default control runs in CI. Larger profiles are opt-in. Check the revision, dirty flag, completed scenarios, HTTP errors and cleanup result before comparing timings. On an interrupted run allow the current workload to finish and cleanup to run.

| Profile | Visitors | Lottery entries | Buyers | Scanners |
| --- | ---: | ---: | ---: | ---: |
| Control | 20 | 20 | 8 | 4 |
| Stress | 1,000 | 500 | 100 | 50 |

Each number is the total across both companies. Each wave starts the listed number of operations together. The mixed wave starts buyers and scanners together. In the standard browsing profile, groups of up to 100 visitors establish connections with a health request first. The `--cold` variant sends the homepage requests on new connections. Each visitor then requests the catalog. Check `reused` for actual socket reuse. The web processes are running before either profile begins.

## Sustained local traffic

`--sustained` requires `--stress`. It runs the standard stress scenarios first, then uses the same processes, company databases and Redis service for a continuous minute. Allow several minutes for the full command. The runner prepares 120 sets of fresh lottery, sale and gate events per company before starting the clock. Only the disposable hosting plans receive the additional event allowance. It checks isolation through both replicas after preparation and again after reconciliation.

Each wave starts 500 registrations, 100 direct buyers and 50 online scanners together, split evenly between companies. Each buyer reserves a seat, races a signed payment callback, its replay and a status request, then retries the purchase. That makes 1,050 measured HTTP requests per wave. The next wave starts as soon as all workers finish, using fresh events and the same fan pool. This is a closed workload. Slower responses reduce the arrival rate.

The runner finishes the wave that reaches 60 seconds. It fails if it exhausts all 120 sets earlier. `checks.sustained` gives active seconds, completed rounds and reconciled registration, payment and admission counts. Setup, verification and cleanup are outside this timer. For each used event the runner checks pending lottery entries and identity ownership, paid orders and tickets, seat inventory, signed gate receipts and attendance. It also checks the number of successful requests on each payment path.

Use the `sustained.*` request rows to compare performance. The p95 for each operation and status uses individual responses pooled across all rounds. The original burst scenarios retain their own rows and the same 500 ms threshold. Check `waves` for changes in completion rate over time. This local run shares CPU and memory with the load generator. Repeat on representative hardware with an independent generator and report external payment delays separately.

## What runs

Two production Next.js processes use the private registry to reach two company APIs on loopback. The API handlers, registry reader and driver share a Node.js process. Each company has a separate PostgreSQL 17 container. One Redis 7 service uses company-specific key prefixes. Readiness checks connect to Redis. These bursts exercise authenticated routes with pre-created sessions and exclude OTP rate limiting and exchange-lock throughput. A local Stripe simulation supplies independent receipts and signed callbacks. No live credentials, mail, third-party requests or cloud deployment are required.

Each run generates its own credentials, test identities, billing records, registry, volume data and loopback ports. The runner tears down its own Compose project and private files on exit. Keep logs private. Share only timings and aggregate counts.

1. At each workload boundary, compare catalog IDs, inventory, site settings, private drafts and hosting invoices through both web replicas. Reject the other company's admin and wallet sessions.
2. Submit valid, excessive and repeated lottery entries. Race two draws per company. Verify the winner and waitlist sets, resume claims, replay signed notifications and reconcile orders and tickets.
3. Process concurrent direct sales and race for one remaining ticket per company. Advance only the disposable holds' database deadlines. Sell the released seats, then check late payments produce refunds without extra tickets.
4. Scan with distinct assigned staff accounts. Check the wrong host and lane, repeated passes, one contested ticket per company, offline verification, synchronization and lost acknowledgement replay. Reconstruct signed receipts from database records, reconcile attendance and retire the scanners.
5. Mix buyers and scanners. Repeat with a 100 ms delay on registry lookups, suspend one hostname and stop the reader. Require the other hostname to remain available while its peer is suspended. Require every attempted sale and scan to fail closed during the outage. After restart verify suspension still holds, restore access, check for zero writes and replay the interrupted operations twice.

## Reading the results

`waves` measures completed operations per second for each burst, including correctly rejected attempts. A purchase can involve several HTTP requests. `requests` separates HTTP status, count, requests per second and nearest-rank latency in milliseconds. A transport failure has status 0. Intended quota, duplicate, sold-out, suspension and outage responses appear separately from unexpected failures.

The target is **p95 below 500 ms** for each successful API operation and HTTP status. The report rounds nearest-rank values up to whole milliseconds. A reported 500 ms fails. `api.aboveTarget` lists operations that miss the target. HTML, expected rejections and injected registry scenarios are reported separately.

With `--check-p95`, any missed target makes the command exit nonzero after recording results and cleaning up. Without that flag timing is informational, so shared CI runners can check correctness independently. Failed reconciliation, unexpected HTTP status, transport errors or failed cleanup always cause a nonzero exit. A stopped run can have only partial results.

## Local measurements

**All six optimized runs met the API target.** The highest per-operation p95 fell from 756 ms to 370 ms. Five of the six baseline runs missed the target. The optimized runs each recorded 6,122 measured requests, including 1,050 expected rejections and zero unexpected errors. HTTP counts by operation and status and the [reconciliation totals](#reconciliation-per-stress-run) matched the baseline in every run. Cleanup succeeded throughout.

We compared clean revisions `e87a784` and `d6ef00f` on one Apple M5 with 10 logical CPUs, 32 GiB RAM, macOS arm64, Node.js 26.3.0 and Docker 29.10.2. Each revision ran six fresh stacks, alternating the standard and cold browsing profiles three times. Cold changes only the initial homepage connections. The optimized build also passed the small control. The six optimized stress runs took 9.471–10.606 seconds each including setup and cleanup.

The table shows the range of **per-run p95** values and optimized HTTP throughput for selected operations. Each metric uses its own samples. A payment status request races a signed callback and its replay. Each group measures one request per buyer.

| Operation | Baseline p95 (ms) | Optimized p95 (ms) | Optimized requests/s |
| --- | ---: | ---: | ---: |
| Lottery registration | 410–632 | 257–294 | 1641.3–1871.7 |
| Winner checkout | 152–222 | 134–142 | 679.6–728.6 |
| Lottery payment callback | 353–576 | 282–357 | 270.7–344.1 |
| Lottery callback replay | 354–574 | 282–357 | 270.7–344 |
| Lottery payment status | 355–577 | 282–357 | 270.5–343.8 |
| Direct reservation | 329–396 | 203–301 | 319.5–462.3 |
| Direct payment callback | 339–472 | 221–294 | 245.9–327 |
| Direct payment status | 344–476 | 222–294 | 245.9–326.9 |
| Mixed traffic reservation | 247–614 | 268–309 | 281.4–362.1 |
| Mixed traffic admission | 340–756 | 270–319 | 155.8–183.4 |
| Mixed traffic payment callback | 420–591 | 304–370 | 221.6–253.8 |
| Mixed traffic payment status | 429–600 | 304–369 | 221.6–253.5 |
| Reservation after recovery | 340–627 | 277–362 | 204.2–349.2 |
| Payment status after recovery | 330–688 | 251–343 | 204–237.9 |
| Public event catalog | 210–386 | 198–240 | 3940.3–4780.8 |

### Changes measured

- Registration checks the session, role revision, verification level, quantity and tier in the same statement as the insert. A shared event lock coordinates with the draw. A unique constraint still prevents repeat entries.
- Each payment notification and browser request keeps its own verification. Within one company process, concurrent confirmations of the same checkout, session and payment intent share an in-progress settlement. Late refunds share a separate operation. Both release their result on completion or failure. Database locks and provider idempotency still protect retries from other workers.
- Checkout uses the price and inventory locked for the transaction. It counts issued seats only when minting, uses a tier index and batches tickets and their audit records. A pending browser poll rechecks the latest sale without rewriting an unchanged status.
- Concurrent public catalog reads share JSON serialization within one company and discard the result after the read completes.

The six highest API p95 values in run order were 304, 350, 333, 337, 370 and 367 ms. Homepage HTML still took 903–974 ms at p95 before browser rendering. These short local bursts use simulated provider responses. Measure sustained traffic on intended hardware with a separate driver, and report external payment delays separately before setting capacity or service guarantees.

## Sustained measurements

The 2026-12-22 UTC series used two local companies and the same 650 workers and 1,050 measured HTTP requests per wave throughout. The initial run used the code from `02a57aa`. The working tree also contained documentation edits. All results below use simulated providers.

| Build | Active seconds | Waves | Registration p95 | Reservation p95 | Admission p95 | Highest payment callback, replay or status p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Initial | 60.689 | 79 | 418 ms | 523 ms | 501 ms | 339 ms |
| Database and request validation changes | 60.107 | 76 | 424 ms | 554 ms | 522 ms | 382 ms |
| With local registry changes, run 1 | 60.170 | 85 | 374 ms | 475 ms | 451 ms | 320 ms |
| With local registry changes, run 2 | 60.292 | 82 | 389 ms | 492 ms | 470 ms | 331 ms |

The initial run reconciled 39,500 entries, 7,900 purchases and 3,950 admissions. One intervening attempt stopped in the first sustained wave after a registration connection reset. It counted one transport failure, removed its temporary resources and returned a failing exit code. The next full run completed with zero unexpected errors but missed the same two latency targets. No failed requests were retried by the driver.

The database changes combine per-event buyer limits, pending payments and remaining seats in the query following the tier lock. The gate takes the assignment lock before the ticket lock and saves the receipt, ticket and audit in one statement. Request validators are reused across calls.

Revision `de3ac97` also moves loopback registry reads to Node's HTTP client. Every request still carries a fresh reference and an authenticated lookup. The concurrency limit per origin, suspension checks, credential rotation and HTTPS path remain in effect. The first run of that code completed 89,250 sustained HTTP requests. Both sites reconciled 42,500 entries, 8,500 purchases and 4,250 admissions in aggregate. The repeat completed 86,100 requests with 41,000 entries, 8,200 purchases and 4,100 admissions. Both runs finished with zero unexpected errors, successful cleanup and p95 below 500 ms for each successful API operation.

The slowest operation was reservation, only 8 ms below target in the repeat. These are single-host measurements with simulated payment responses. The earlier connection reset did not recur and its cause remains unconfirmed. Confirm on representative infrastructure before using these results to size a deployment.

## Original local measurements

Revision `6648eff`, clean checkout. Apple M5, 10 logical CPUs, 32 GiB RAM, macOS arm64, Node.js 26.3.0, Docker 29.10.2 with 10 CPUs and about 7.75 GiB RAM. One control and six stress runs finished with successful cleanup. The stress runs each used a fresh stack and lasted 11.97–14.59 seconds including setup and teardown. The control is excluded from the ranges below.

**Correctness passed in all six stress runs. The 500 ms API p95 target was missed in five runs.** Each stress run recorded 6,122 measured HTTP requests, including 1,050 expected rejections and no unexpected transport or HTTP errors. These counts exclude setup, health and boundary checks. The full runs observed no cross-company data, oversold inventory, duplicate tickets or duplicate admissions.

| Run | Total seconds | Homepage p95 (ms) | Catalog p95 (ms) | Successful API calls over the p95 target (ms) |
| --- | ---: | ---: | ---: | --- |
| Reused connections 1 | 13.952 | 1254 | 308 | `lottery.enter` 593, `direct.replay` 544, `direct.poll` 554, `direct.callback` 542, `mixed.buy` 543 |
| Reused connections 2 | 12.562 | 1254 | 271 | `lottery.enter` 585 |
| Reused connections 3 | 14.593 | 1853 | 376 | `recovery.buy` 522 |
| New connections 1 | 12.779 | 1018 | 350 | `lottery.enter` 556, `mixed.poll` 504 |
| New connections 2 | 11.965 | 1200 | 243 | None |
| New connections 3 | 12.341 | 1014 | 248 | `lottery.enter` 777 |

All 1,000 homepage requests reused sockets in each standard run. All 1,000 opened new sockets in each cold run. The following table reports ranges of per-run measurements, so each column can have a different best and worst run.

| Successful HTTP operation | Count per run | p50 (ms) | p95 (ms) | Requests/s |
| --- | ---: | ---: | ---: | ---: |
| Public event catalog | 1000 | 190–331 | 243–376 | 2384.1–3963.9 |
| Lottery registration | 500 | 363–537 | 474–777 | 631.8–1016.1 |
| Winner checkout | 100 | 137–207 | 149–224 | 430.7–652 |
| Lottery payment callback | 100 | 231–326 | 348–462 | 211.9–277.7 |
| Direct reservation | 100 | 186–201 | 278–364 | 206.9–306.1 |
| Direct payment status | 100 | 236–431 | 339–554 | 127.7–196.6 |
| Direct payment callback | 100 | 223–424 | 334–542 | 128.3–197.8 |
| Direct callback replay | 100 | 225–422 | 333–544 | 128.1–197.3 |
| Online admission | 50 | 106–192 | 116–212 | 235.8–432.5 |
| Offline sync | 50 | 103–249 | 112–268 | 185.5–446.7 |
| Mixed traffic reservation | 100 | 187–359 | 277–543 | 170.5–277.8 |
| Mixed traffic admission | 50 | 331–410 | 358–461 | 106–138.9 |
| Mixed traffic payment status | 100 | 336–400 | 406–504 | 124.9–176.7 |
| Catalog with delayed registry | 100 | 207–215 | 211–216 | 316.4–324.7 |
| Reservation after recovery | 100 | 199–279 | 414–522 | 155.8–222.8 |
| Admission after recovery | 50 | 282–417 | 355–479 | 102.5–138.9 |

| Workload | Attempts per run | Seconds | Completed attempts/s |
| --- | ---: | ---: | ---: |
| Settle lottery claims | 100 | 0.361–0.474 | 211.2–277 |
| Complete direct purchases | 100 | 0.648–0.92 | 108.6–154.4 |
| Compete for last seats | 100 | 0.124–0.179 | 559.7–807.2 |
| Compete to admit same ticket | 50 | 0.095–0.151 | 331–525.8 |
| Replay offline queues | 50 | 0.096–0.175 | 285.2–518.2 |
| Refuse writes during outage | 150 | 0.021–0.046 | 3282.1–7220.6 |
| Mix sales and admissions | 150 | 0.701–1.015 | 147.8–214.1 |
| Recover interrupted work | 150 | 0.701–1.033 | 145.3–214 |
| Replay after recovery | 150 | 0.16–0.224 | 670.3–936.7 |

### Reconciliation per stress run

- **Lottery** · 500 accepted entries, 100 paid winners and 400 waitlisted. Both companies drew once despite overlapping draw requests.
- **Direct sale** · 100 ordinary sales. In the separate race, 98 contenders received sold-out responses. Two holds expired, two replacements paid and the two late payments were refunded. The direct-sale phase ended with 102 paid orders and 102 issued tickets.
- **Gate** · 102 signed admissions, including 50 online, two contested passes and 50 offline. The system rejected 98 duplicate attempts, acknowledged 50 offline replays, cleared all pending records and retired 50 scanners.
- **Mixed and recovery** · Each phase ended with 100 paid purchases and 50 admissions. During registry failure, all 150 attempts returned HTTP 503. The suspended site remained blocked after restart. Retrying and then replaying the interrupted operations preserved the final counts.

### Limits and next checks

Earlier exploratory runs exposed dropped connections and intermittent upstream failures during simultaneous arrivals. The measured revision bounds private requests awaiting headers per origin, resolves each forwarded API request once, shares in-flight public catalog reads within one company and commits lottery results atomically. Requests and writes are never automatically retried by the load client.

On this original revision, the slowest registration p95 was 777 ms. The homepage took up to 1,853 ms at p95 before client rendering. See the [follow-up measurements](#local-measurements) for the optimized results and pending checks. The [disaster recovery exercise](DISASTER_RECOVERY.md) covers replacement of the operator host and its protected data.
