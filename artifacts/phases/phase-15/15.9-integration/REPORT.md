# Phase 15.9 integration checkpoint

The production candidate is `c86fb2be9ac3cd2f56eb1f60d496ed67c4acd15b`. The all-systems headless runner verified below is `683e2f0ace133109f0a56749a5bb36d9ed90ffba`.

- Short run passed: 300 inhabitants over 72 simulated hours, with all phase 15 pilots enabled.
- Seven bounded checkpoint/reload comparisons reproduced their reference state hashes. Final state: `6f7b535769422a4a14fe91fbeb588ebf491f3e2fe97775496659a55d7bff6684`.
- Observed birth and adulthood, participation in common pantry and cooperative, one clinic charge and none for the cancelled appointment, revised beliefs, one repair during a water cut, and one unit of water per batch.
- TypeScript passed. Targeted tests passed: 149 Linux (3 skipped) and 86 Windows; the sets overlap and are not the full suite.

**The 3,000 inhabitants × 60 days run was started and remains pending at this commit.** It still runs on the pinned runner above. This documentation does not modify the runtime, tests, or running scenario.

[Compact evidence](smoke-evidence.json)
