# Can a first-time fan buy a ticket in three minutes?

[P2.4](../ROADMAP.md#p24-fan-experience) measures a signed-out fan's first direct purchase. Count the first attempt, including sign-in, verification, checkout, retries and waiting time. Start when the event is visible. Stop when the correct ticket is in view in the wallet and the server has confirmed payment. The limit is **180,000 milliseconds inclusive**. A later QR release does not extend the trial.

**First-time participant count is zero.** The [scripted results](#scripted-evidence) establish that the purchase and measurement work locally. The three-minute human target remains open.

## Rehearse locally

Use a same-origin build with `NEXT_PUBLIC_API_BASE_URL` unset. Follow the [quickstart](../README.md#quickstart-zero-docker-local-development), install Chromium and OpenSSL and keep loopback ports 3431 and 4431 free.

```sh
npm run build
npm run test:fan
```

This starts the web application behind a temporary HTTPS listener with an empty database. The fixture adds one upcoming event, two ticket tiers, a simulated inbox and a simulated checkout using the Stripe adapter. All payment traffic stays inside the test. The timer runs in the test process across browser navigation. Each run closes its browser context and discards the database and certificate.

The scripted purchase selects one East Stand ticket, retries an invalid code, leaves checkout and resumes it. A signed payment callback and a replay must produce one order and one active ticket. Separate tests cover a price change, logout, a sold-out tier, a cross-origin React handoff, invalid selections and a fresh purchase after releasing a reservation. Run `npm run test:payments` for server-side inventory, expiry, payment and recovery checks.

## Run one local participant trial

1. Invite someone who has never bought a ticket on this site. Explain that this local trial records timing, results and help categories. Obtain consent. Use a computer with a display and run `npm run trial:fan` once per person. Keep the terminal open. No real email, payment card or account is needed.
2. Hand over the browser. Give the participant up to four minutes to choose **English** or **繁體中文** and read the fictional task. The participant selects **Start trial** or **開始測試**. Reading and setup time are excluded.
3. The second tab opens at 390 × 844 in the chosen language. The first tab, **Task and test inbox** or **任務及模擬收件箱**, provides the test address and code. Let the participant work independently. Avoid pointing out controls, the correct selection or the wallet. A participant may continue past three minutes to measure a slower completion.
4. When finished or ready to stop, the participant returns to the first tab, marks any help received and selects **Finish or stop trial** or **完成或停止測試**. The recorder allows ten minutes from event display. Keep both tabs open until submission. Closing the browser early can prevent a report.
5. Read the `Fan trial` line in the terminal. Use the `result` field for the outcome. A successful Playwright run only establishes that the recorder finished. Discard browser data between people by starting a fresh run.

## Interpret the result

| Field | Meaning |
| --- | --- |
| `mode`, `services`, `locale`, `width` | Only `participant` identifies a human session. The task language and browser width describe the local setup. Both modes simulate email and payment. |
| `times`, `waitingMs` | Cumulative time to the first successful inbox request, sign-in and checkout creation. Waiting time sums inbox and purchase requests across retries and stays in the total. |
| `elapsedMs`, `result` | The recorder checks the ticket heading in the focused viewport and matches the event, stand and seat to the paid sale, order and active ticket. Correct purchases at or below 180,000 ms are `within-target`. Slower ones are `over-target`. |
| `incorrect`, `incomplete` | A paid ticket for another stand or quantity is incorrect. Stopping with a pending payment or with the ticket still below the fold is incomplete. Incomplete attempts have no completion time. |
| `assisted`, `help`, `timedOut` | Help categories cover selection, sign-in, payment and finding the ticket. Missing feedback after a timeout or a closed task tab leaves assistance unknown. |
| `checkoutRequests` | Creating a new reservation after cancellation can require a second checkout. The clock continues from the first event view. |

Keep every first attempt in the denominator, including incomplete attempts. Exclude scripted runs. Copy this tally separately for local trials and the [deployment pilot](plans/BETA.md#first-purchase-trial), which needs new participants, a real inbox and an isolated payment sandbox. Keep only anonymous counts and observations. Omit addresses, codes, payment links and ticket details.

| Help reported | First attempts | Within 3 minutes | Over 3 minutes | Incorrect | Incomplete |
| --- | ---: | ---: | ---: | ---: | ---: |
| Independent | | | | | |
| Assisted | | | | | |
| Unknown | | | | | |

## Scripted evidence

On 2026-12-23 UTC, all 13 automated checks passed locally. Each standard Chromium run included a rejected code, leaving checkout, returning to the same payment session and locating the ticket. The simulated callback was replayed after timing.

| Language and viewport | Time to confirmed ticket in view | Request waiting time | Orders | Active tickets |
| --- | ---: | ---: | ---: | ---: |
| English, 390 × 844 | 1,335 ms | 57 ms | 1 | 1 |
| English, 1366 × 844 | 1,294 ms | 32 ms | 1 | 1 |
| Traditional Chinese, 390 × 844 | 1,318 ms | 29 ms | 1 | 1 |
| Traditional Chinese, 1366 × 844 | 1,299 ms | 31 ms | 1 | 1 |

An unpaid cancellation and a paid ticket left below the fold both stayed incomplete. Buying the wrong stand or two tickets counted as incorrect. A separate cancellation and repurchase rejected the old payment link and produced one order and one active ticket. The boundary test accepts 180,000 ms and rejects 180,001 ms.
