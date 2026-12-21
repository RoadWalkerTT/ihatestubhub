# Can a first-time fan buy a ticket in three minutes?

[P2.4](../ROADMAP.md#p24-fan-experience) measures a signed-out fan's first direct purchase. Count the first attempt, including sign-in, verification, checkout, retries and waiting time. Start when the event is visible. Stop when the wallet shows the correct ticket and the server has confirmed payment. The limit is **180,000 milliseconds inclusive**. A later QR release does not extend the trial.

## Rehearse locally

Use a same-origin build with `NEXT_PUBLIC_API_BASE_URL` unset. Follow the [quickstart](../README.md#quickstart-zero-docker-local-development), install Chromium and OpenSSL and keep loopback ports 3431 and 4431 free.

```sh
npm run build
npm run test:fan
```

This starts the web application behind a temporary HTTPS listener with an empty database. The fixture adds one upcoming event, two ticket tiers, a simulated inbox and a simulated checkout using the Stripe adapter. All payment traffic stays inside the test. The timer runs in the test process across browser navigation. Each run closes its browser context and discards the database and certificate.

The scripted purchase selects one East Stand ticket, retries an invalid code, leaves checkout and resumes it. A signed payment callback and a replay must produce one order and one active ticket. Separate tests cover a price change, logout, a sold-out tier, a cross-origin React handoff and invalid selections. Run `npm run test:payments` for server-side inventory, expiry, payment and recovery checks.

## Run one local participant trial

1. Recruit a first-time participant and start `npm run trial:fan`. Keep the terminal open. The browser opens a task and inbox tab. Use only its fictional address. No actual email, card or account is required.
2. Ask the participant to read the task and select **Start trial** when ready. The event opens in a second tab at mobile width. Let the participant choose the tier, sign in, use the simulated payment page and find the ticket. The inbox stays in the first tab.
3. Back on the task tab, mark any assistance and select **Finish or give up**. A participant who stops early or has no ticket after ten minutes counts as incomplete. Keep a separate anonymous note of any help and where the participant waited.
4. Record only the aggregate result. The terminal reports the mode, viewport width, elapsed milliseconds, assistance, step timestamps and time waiting for email requests and checkout creation. Waiting time stays in the total. A pending return is incomplete. A paid ticket for a different stand or quantity is incorrect. An otherwise correct attempt above 180 seconds is over target.

Keep every first attempt in the denominator. Report independent and assisted outcomes separately. Exclude scripted runs from human results. Keep local trials separate from the [deployment pilot](plans/BETA.md#first-purchase-trial), which still requires a real inbox and an isolated payment sandbox.

## Scripted evidence

A local Chromium rehearsal completed the intended purchase on the two layouts below. The times include a rejected code, a checkout cancellation and a return to the same payment session. They measure automation against simulated services.

| Layout | Time to issued ticket | Orders | Active tickets |
| --- | ---: | ---: | ---: |
| 390 × 844 | 1,316 ms | 1 | 1 |
| 1366 × 844 | 1,313 ms | 1 | 1 |

An unpaid cancellation stayed incomplete and a purchase for the wrong stand counted as incorrect. The boundary test accepts 180,000 ms and rejects 180,001 ms. These results verify the flow and its measurement. The first-time human result is pending.
