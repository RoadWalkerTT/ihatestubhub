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
- **Phase 1 MVP Demo Authentication:** The `v0.1.0` MVP exposes an explicit identity selector in the demo API for zero-setup evaluation. Deploying publicly in production requires Phase 2 authenticated session middleware (WebAuthn Passkeys / OTP + role-based authorization) before accepting live payments.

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
