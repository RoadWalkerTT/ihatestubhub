# Can a new organizer publish in under 15 minutes?

The [P2.3 target](../ROADMAP.md#small-team-priorities) measures a first-time organizer’s first public event. The clock starts when the sign-in form appears. It includes getting a code, choosing a template, saving and publishing the website, and creating an event. It stops when **a signed-out visitor sees that event on the homepage**. The gate invitation has its own timestamp. The limit is strictly less than 900,000 milliseconds.

The local rehearsal uses a fresh in-memory database, an isolated HTTPS site, a practice inbox and a configured Stripe adapter with all payment calls blocked. The task uses a free event. Automated timings check the measurement and workflow. Human performance with a prepared payment account remains unverified.

## Check the rehearsal

Follow the [local quickstart](../README.md#quickstart-zero-docker-local-development) through the build and Chromium installation. Use a same-origin build with `NEXT_PUBLIC_API_BASE_URL` unset. Install OpenSSL and keep local ports 3431 and 4431 free. Run from the repository root.

```sh
npm run test:e2e -- e2e/onboarding.spec.mts
```

The script exercises desktop and phone layouts in Chromium. It reloads the inbox and studio, verifies the signed-out homepage and checks the gate assignment separately. It also covers hidden listings, edited addresses, an incorrect capacity, an unfinished attempt and the exact 15-minute boundary. The output labels these runs `scripted`. Exclude them from participant results.

## Scripted results

On 2026-12-21, three local Chromium runs used the revised guide and the same fictional task. Each used the suggested address, kept the free ticket defaults and explicitly chose email-only entry. A separate signed-out browser context checked the published site name and the first event on the homepage.

| Studio language and viewport | Website published | Event visible to a visitor | Gate invitation |
| --- | ---: | ---: | ---: |
| English, 1366 × 900 | 411 ms | 666 ms | 694 ms |
| English, 390 × 844 | 432 ms | 715 ms | 717 ms |
| Traditional Chinese, 390 × 844 | 446 ms | 721 ms | Deferred |

Times are cumulative from the sign-in form. The script fills fields immediately and reads a simulated inbox. These results verify the timer and public listing only. No first-time participants were timed. The 15-minute human target remains open.

## Run one local participant trial

1. Choose someone who has never used this studio. Explain that the practice site records elapsed times, task completion and selected help categories. Use only the supplied fictional details. Ask permission before starting. Keep the [organizer walkthrough](ORGANIZER.md#publish-your-first-free-event) for the debrief.
2. Run `npm run trial:organizer` on a computer with a display. Run one session at a time. Chromium opens a task tab. Allow the participant to read it and select **Start trial** within four minutes. Installation and reading time are excluded.
3. Hand over the browser. The participant uses the **Task and test inbox** tab for the sign-in code. Let them choose a template, publish the requested event and invite its gate worker independently. Leave the computer awake. Reloading the studio or switching tabs keeps the timer running.
4. Let the participant continue beyond 15 minutes if needed. When finished or stuck, they return to the task tab, mark any help they needed and select **Finish or stop trial**. The session ends automatically after 30 minutes. Closing the browser early can prevent a report.
5. Read the `Organizer trial` line in the terminal. The Playwright status reports whether the recorder ran successfully. Read `publication` for the task outcome. Start the command again for each new participant.

## Interpret the result

| Report field | Meaning |
| --- | --- |
| `mode` and `environment` | Only `participant` represents the human trial runner. Local providers are simulated in both modes. |
| `elapsedMs` | Cumulative milliseconds since sign-in became available. Missing milestones were never observed. |
| `signedIn`, `draft`, `website` | First successful sign-in, draft save and website publication. |
| `eventCreated` and `publicEvent` | First accepted event and first independent confirmation of that listing. A saved draft or an accepted request alone cannot satisfy the target. |
| `publication` | Under 15 minutes, 15 minutes or longer, incomplete, or a mismatch with the requested site or event. Only the first event counts. |
| `branded` and `eventMatchesTask` | Checks the published template, visible site name, event details, future start, UK policy, email-only entry, free price and 40 places. |
| `gate` and `elapsedMs.gate` | The requested worker has an active invitation for this event and gate. The timestamp measures time from the same start. |
| `help` and `timedOut` | Self-reported areas needing help and whether the 30-minute limit ended the run. A timeout may leave the help response unknown. |

Keep a tally of unique first attempts, correct publications under 15 minutes, slower publications, mismatches, incomplete attempts and verified invitations. Report assisted and independent attempts separately. Include unfinished attempts in the denominator. Record where people got stuck without names, addresses, codes or event identifiers. Keep any notes outside the repository. The runner does not add analytics to the deployed site.

## Verify the deployment target

Repeat with first-time organizers on an isolated pilot with a prepared payment account and working inbox after the [external provider checks](DEPLOYMENT.md#provider-sandbox-checks). Use a stopwatch with the same start and finish, plus a separate signed-out browser. Keep local and pilot results separate. Record the number of participants and outcomes before marking P2.3 complete. Paid sales still require the [purchase through admission rehearsal](DEPLOYMENT.md#purchase-through-admission).
