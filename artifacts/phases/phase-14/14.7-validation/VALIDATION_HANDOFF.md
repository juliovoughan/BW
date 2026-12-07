# 14.7: validation handoff (Codex)

**Status: PARTIAL.** The current public branch does not yet contain the locally tested candidate `256744c`. Do not interpret these results as tests of the public branch head.

- Candidate `256744c`, Linux, baseline configuration: 5/5 seeds passed with 100 residents for 3 days; 5/5 with 300 residents for 7 days.
- A 100-resident checkpoint/resume pilot matched the continuous run. The 300-resident wetland run resumed from day 2.25 and completed; it still needs a continuous twin for equivalence claims.
- The 1,000-resident batch was started; no pass is claimed here.

## Remaining tests
- Finish the 1,000- and 3,000-resident baseline matrix and required endurance runs (10,000 × 1 day, 3,000 × 30 days).
- Compare continuous, save/load and checkpoint/resume with equivalent initial worlds. Verify supported neutral variants for cache enabled, disabled, deleted, cleared and recoverably corrupted. Compare canonical state, RNG and scheduler separately where supported.
- For BW14-TEST-004, use controlled fixtures with observable operation IDs: one balanced debit/credit and settlement per payment; one stock transfer and settlement per purchase; one occupancy and release per reservation; one departure and arrival with unique costs per trip. Check persistence boundaries and report unsupported injection points, not inferred passes. Hash equality alone does not establish exactly-once behavior.
- Record paired performance measurements separately from behavior. No release decision until required scenarios and cross-review pass.
