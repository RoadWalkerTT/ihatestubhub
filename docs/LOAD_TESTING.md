# P5.2 · Sales, admission and registry load

Repeat the test on hardware representative of the planned deployment before setting a capacity limit. These are short bursts against disposable local services. They measure the complete HTTP response at the load generator. Browser rendering, human sign-in, payment provider latency, real scanners and public network latency are outside the measurement.

## Run the rehearsal

Use a built checkout, Node.js, a local Docker engine and Compose with `--wait` support. Start with the small control. Run larger profiles one at a time on an otherwise idle machine.

```sh
npm ci
npm run build
npm run trial:load
npm run trial:load -- --stress
npm run trial:load -- --stress --cold
```

Use `npm run --silent trial:load -- --stress --json` for an aggregate JSON report on standard output. The default control runs in CI. Larger profiles are opt-in. Check the revision, dirty flag, completed scenarios, HTTP errors and cleanup result before comparing timings. On an interrupted run allow the current workload to finish and cleanup to run.

| Profile | Visitors | Lottery entries | Buyers | Scanners |
| --- | ---: | ---: | ---: | ---: |
| Control | 20 | 20 | 8 | 4 |
| Stress | 1,000 | 500 | 100 | 50 |

Each number is the total across both companies. Each wave starts the listed number of operations together. The mixed wave starts buyers and scanners together. In the standard browsing profile, groups of up to 100 visitors establish connections with a health request first. The `--cold` variant sends the homepage requests on new connections. Each visitor then requests the catalog. Check `reused` for actual socket reuse. The web processes are running before either profile begins.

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

The proposed **500 ms p95** applies to successful API operations. `api.aboveTarget` lists operations that exceeded it. HTML rendering and intentionally degraded registry tests are reported separately. Timing observations do not determine the exit code. Failed reconciliation, unexpected HTTP status, transport errors or failed cleanup cause a nonzero exit. A stopped run can have only partial results.

## Local measurements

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

Profile lottery entry, payment callbacks and queue waits separately on the intended host. Repeat with an independent load generator and longer sustained traffic. The slowest registration p95 was 777 ms. The homepage took up to 1,853 ms at p95 before client rendering. Keep latency and capacity estimates provisional until repeat runs on representative hardware meet the target. The [disaster recovery exercise](plans/BETA.md#load-and-recovery) covers replacement of the operator host and its protected data.
