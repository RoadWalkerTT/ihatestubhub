# Changelog

All notable changes to `ihatestubhub` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-20

### Added
- **Project Governance & Architecture Research:**
  - Apache-2.0 license, attribution `NOTICE`, bilingual mission-driven documentation (`README.md`, `README.zh-TW.md`), `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, `.env.example`, GitHub Actions CI, and industry research (`docs/research.md`).
- **`@ihatestubhub/core`:**
  - Jurisdiction-aware Policy Engine with compliance validation for US mandatory-transfer states (`US-NY`, `US-CO`, `US-IL`, `US-VA`, `US-CT`, `US-UT`) and strict closed-loop presets (`STRICT_FACE_VALUE`, `TW_REAL_NAME_STRICT`, `US_TRANSFER_COMPLIANT`).
  - Integer-cent zero-profit fee breakdown calculators (`ORGANIZER_ABSORBS`, `AT_COST_PASSTHROUGH`, `SPLIT_AT_COST`) and 170-day Settlement Router.
  - Deterministic Ticket State Machine validator.
  - Open FairPass Ed25519 Protocol (key generation, delayed reveal gating, short-TTL signed tokens, 100% offline verification with CRL & duplicate-scan checks, signed gate check-in receipts).
  - Commit-Reveal verifiable deterministic fair lottery engine.
- **`@ihatestubhub/api`:**
  - Hono REST API and Drizzle PostgreSQL schema with dual-mode support (`node-postgres` for production/Docker + embedded `PGlite` for zero-Docker dev & CI).
  - 4-phase Atomic Refund-and-Reissue exchange engine using PostgreSQL `FOR UPDATE SKIP LOCKED`, FIFO Waitlist with `SetupIntent` Auto-Buy, card decline recovery, and 170-day store-credit/payout fallback.
  - Pluggable Payment (`StripePaymentAdapter`, `MockPaymentAdapter`), Privacy-Preserving Identity (`DefaultIdentityAdapter` with VoIP blocking and salted SHA-256 hashing), and External-Issuer Webhook Bridge adapters.
  - Organizer Anti-Scalping Telemetry and immutable append-only audit trail.
- **`@ihatestubhub/web`:**
  - Next.js 15 App Router console featuring Face-Value Exchange Pool, Verified Lottery, Live QR FairPass Wallet, Browser Offline Ed25519 Gate Scanner, and Organizer Telemetry Dashboard.
