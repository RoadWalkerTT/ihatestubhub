# Can a new organizer publish in under 15 minutes?

The [P2.3 target](../ROADMAP.md#small-team-priorities) measures a first-time organizer’s first public event. The clock starts when the sign-in form appears. It includes getting a code, choosing a template, saving and publishing the website, and creating an event. It stops when **a signed-out visitor sees that event on the homepage**. The gate invitation has its own timestamp. The limit is strictly less than 900,000 milliseconds.

The local rehearsal uses a fresh in-memory database, an isolated HTTPS site, a practice inbox and a configured Stripe adapter with all payment calls blocked. The task uses a free event. Automated timings check the measurement and workflow. Human performance with a prepared payment account remains unverified.

## Check the rehearsal

Follow the [local quickstart](../README.md#quickstart-zero-docker-local-development) through the build and Chromium installation. Use a same-origin build with `NEXT_PUBLIC_API_BASE_URL` unset. Install OpenSSL and keep local ports 3431 and 4431 free. Run from the repository root.

```sh
npm run test:organizer
```

The script exercises desktop and phone layouts in Chromium. It reloads the inbox and studio, checks the event's slug and title on the signed-out homepage and verifies the active gate invitation separately. It also covers creating the event before publishing the website, hidden listings, edited addresses, incorrect capacity, an unfinished attempt, help reporting and the exact 15-minute boundary. The output labels these runs `scripted`. Exclude them from participant results.

## Scripted results

On 2026-12-23 UTC, all ten checks passed locally. Four standard runs used the suggested event address, kept the free ticket defaults and explicitly chose email-only entry. A separate signed-out browser context checked the published site name and the first event on the homepage.

| Studio language and viewport | Website published | Event visible to a visitor | Gate invitation |
| --- | ---: | ---: | ---: |
| English, 1366 × 900 | 374 ms | 635 ms | 694 ms |
| English, 390 × 844 | 364 ms | 661 ms | 676 ms |
| Traditional Chinese, 1366 × 900 | 394 ms | 652 ms | 724 ms |
| Traditional Chinese, 390 × 844 | 458 ms | 802 ms | Deferred |

Times are cumulative from the sign-in form. In a separate run the organizer created the event at 407 ms, published the website at 608 ms and reached the public listing at 732 ms. A fast event with four places instead of 40 failed the task check. An attempt stopped at sign-in remained incomplete.

The script fills fields immediately and reads a simulated inbox. **No first-time participants were timed.** The 15-minute human target remains open.

## Run one local participant trial

1. Choose someone who has never used this studio. Explain that the practice site records elapsed times, task completion and selected help categories. Use only the supplied fictional details. Ask permission before starting. Keep the [organizer walkthrough](ORGANIZER.md#publish-your-first-free-event) for the debrief.
2. Run `npm run trial:organizer` on a computer with a display. Run one session at a time. Hand over the browser. The participant can choose **English** or **繁體中文**, read the task and select **Start trial** or **開始測試** within four minutes. Installation and reading time are excluded.
3. The studio opens in a new tab in the chosen language. The participant uses **Task and test inbox** or **任務及模擬收件箱** for the sign-in code. Let them work independently. Avoid pointing out controls or correcting task details. Leave the computer awake. Switching tabs and reloading keep the timer running.
4. Let the participant continue beyond 15 minutes if needed. When finished or stuck, they return to the task tab, mark any help they needed and select **Finish or stop trial** or **完成或停止測試**. The session ends automatically after 30 minutes. Closing the browser early can prevent a report.
5. Read the `Organizer trial` line in the terminal. The Playwright status reports whether the recorder ran successfully. Read `publication` for the task outcome. Start the command again for each new participant.

## Interpret the result

| Report field | Meaning |
| --- | --- |
| `mode`, `environment` and `locale` | Only `participant` represents the human trial runner. Local providers are simulated in both modes. The locale records the language selected before starting. |
| `elapsedMs` | Cumulative milliseconds since sign-in became available. Missing milestones were never observed. |
| `signedIn`, `draft`, `website` | First successful sign-in, draft save and website publication. |
| `eventCreated` and `publicEvent` | First accepted event and the visitor's confirmation of its listing. If the organizer publishes or corrects the site later, the recorder checks the same event again and uses the later time for a correct result. |
| `publication` | Under 15 minutes, 15 minutes or longer, incomplete, or a mismatch with the requested site or event. Only the first event counts. |
| `branded` and `eventMatchesTask` | Checks the published template, visible site name, event details, future start, UK policy, email-only entry, free price and 40 places. |
| `gate` and `elapsedMs.gate` | The requested worker has an active invitation for this event and gate. The timestamp measures time from the same start. |
| `help` and `timedOut` | Self-reported help categories and whether the 30-minute limit ended the run. A missing questionnaire produces `null` for help. |
| `publicationAssistance` | A submitted response reporting help with sign-in, the website or the event counts as `assisted`. Help limited to the gate invitation leaves publication `independent`. Missing feedback is `unknown`. Automated runs always report `scripted`. |

Keep a tally of unique first attempts, correct publications under 15 minutes, slower publications, mismatches, incomplete attempts and verified invitations. Report assisted and independent attempts separately. Include unfinished attempts in the denominator. Record where people got stuck without names, addresses, codes or event identifiers. Keep any notes outside the repository. The runner does not add analytics to the deployed site.

Copy this blank tally for each environment. Each row's first attempts must equal the sum of the four publication outcomes. Count invitations separately, even for slower or incorrect submissions.

| Publication assistance | First attempts | Correct under 15 min | Correct at or over 15 min | Mismatch | Incomplete | Active gate invitations |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Independent | | | | | | |
| Assisted | | | | | | |
| Unknown | | | | | | |

## Verify the deployment target

Repeat with first-time organizers on an isolated pilot with a prepared payment account and working inbox after the [external provider checks](DEPLOYMENT.md#provider-sandbox-checks). Use a stopwatch with the same start and finish, plus a separate signed-out browser. Keep local and pilot results separate. Record the number of participants and outcomes before marking P2.3 complete. Paid sales still require the [purchase through admission rehearsal](DEPLOYMENT.md#purchase-through-admission).
