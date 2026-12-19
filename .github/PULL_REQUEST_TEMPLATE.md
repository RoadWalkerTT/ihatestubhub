## Summary

Describe the problem this PR solves and the approach taken.

## Related Issue

Closes #

## Anti-Scalping & Engineering Invariant Checklist

- [ ] Does NOT allow resale prices above 100% of original paid face value (`resalePriceCapBps <= 10000`)
- [ ] Preserves `platformProfitCents = 0` and uses integer-cent financial math
- [ ] Does NOT introduce pooled escrow balances on the platform
- [ ] Does NOT store plaintext phone numbers or raw government IDs in the database
- [ ] Preserves jurisdiction-aware policy configurability
- [ ] Includes unit or PostgreSQL integration tests covering happy path and edge cases
- [ ] Verified locally with `npm run build && npm run typecheck && npm test`
