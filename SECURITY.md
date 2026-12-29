# Security Policy

## Scope of Security & Anti-Scalping Vulnerabilities

Because `ihatestubhub` coordinates real money, cryptographic venue entry credentials, and anti-scalping economic invariants, we treat the following classes of flaws as high-priority security vulnerabilities:

1. **Anti-Scalping Bypass:** Any flaw enabling resale above original paid face value, bypassing per-identity purchase quotas, jumping FIFO waitlist order, or bypassing jurisdiction policy rules.
2. **Double-Spend & Concurrency Races:** Race conditions allowing one ticket to be matched twice, refunded twice, transferred and checked in simultaneously, or scanned at multiple venue gates.
3. **Open FairPass Cryptography Flaws:** Signature forgery, Ed25519 verification bypasses, Certificate Revocation List (CRL) evasion, replay of expired/superseded credentials, or bypassing Delayed Credential Reveal windows.
4. **Commit-Reveal Lottery Manipulation:** Bias in deterministic PRNG shuffling or inability to detect post-commitment seed tampering.
5. **Payment & Settlement Integrity:** Unauthorized refund triggers, webhook signature spoofing, or exposure of secret keys (`ed25519PrivateKeyHex`, `lotterySecretSeedHex`, `STRIPE_SECRET_KEY`, `IDENTITY_PEPPER`).
6. **PII Leakage:** Storing or exposing raw phone numbers or government ID numbers in logs, API responses, or database tables.

## Known & Documented Security Boundaries

To remain transparent with event organizers and security researchers:

- **Pure Web Client Screen-Sharing:** In a standard web browser without hardware-backed native app attestation, cryptography alone cannot 100% prevent a malicious holder from live-streaming a screen during the reveal window. `ihatestubhub` mitigates this structurally through verified lotteries, anonymous waitlist matching, delayed reveal windows, short-TTL signed tokens, and gate ID spot-checks.
- **Demo sign-in** — A disposable in-memory database and mock payments are required for OTP previews. The local sample server can enable them without reset. An explicit demo can also expose previews on a production build. Keep real accounts and production data out of demos. Disable both demo mode and seeding on any persistent installation.
- **Email and venue access** — Use separate inboxes and dedicated scanner profiles. Keep the mail key, sender and identity pepper server-side. Invitations require acceptance by the signed-in recipient. Revoke the assignment in Account to stop online access. An offline device may still hold passes and verification data. Recover it for private reconciliation. See [staff access and recovery](docs/STAFF_ACCESS.md).
- **Payment and session controls** — Live charging is disabled during beta. The [P0.1 safety guide](docs/PAYMENT_SAFETY.md) explains payment evidence, stalled exchanges, sign-out and local queues. Gate verification data and telemetry require a staff or organizer session, including in a demo.
- **Build outputs** — Run `npm run security:artifacts` after a clean build to inspect packages, compiled code, source maps and public browser assets. Review binary assets and final deployment artifacts separately.
- **Git privacy and secret checks** run at commit, push and CI. The local hooks check effective identities and messages. The push hook reads every proposed ref update and scans reachable commits, trees, files and annotated tags. CI checks a full history checkout. Run `npm run security:scan` for working files and `npm run security:history` for all local refs. See [Git privacy](CONTRIBUTING.md#git-privacy) for the accepted project identity. Keep credentials, private keys, infrastructure state and personal data outside version control. Only the individual review handle in `.github/CODEOWNERS` is exempt. Report any exposure privately without copying the sensitive value.

## Reporting a Vulnerability

**Do not open a public GitHub issue for security vulnerabilities.**

1. Use GitHub's **Private Vulnerability Reporting** ("Security" tab -> "Report a vulnerability") on this repository.
2. Include:
   - Affected package and file paths
   - Step-by-step reproduction or minimal failing Vitest test case
   - Potential security or financial impact
3. Target response SLA:
   - Initial acknowledgement within 72 hours
   - Triage and remediation timeline within 7 days
   - Coordinated disclosure after a fix is released in `CHANGELOG.md`
