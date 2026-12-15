# Phase 15.7: correcting stale beliefs about one subject

Base: `d9541692910c1ef33c09a98a24b9d3d92000364c`.

## Scope

Opt-in (`beliefRevision: true`, phase04 or newer). The one subject is whether a shop is open.
Worlds that do not opt in gain no fields and run as before.

- Each actor holds at most one belief per shop, with event time (`observedAt`), delivery time (`receivedAt`), original witness, immediate source, hops and confidence.
- **Direct sighting:** `social.observe-place`. The status is read from the world (opening hours and permanent closure), never supplied by the caller. Witnesses must be living urban residents, in range, awake, not travelling and not busy with an action. One bad witness rejects the whole command. Scheduled region scans issue it for residents near a shop.
- **Report:** only inside an accepted `social.encounter`. Each participant passes on at most one belief that improves on the listener's. The hop limit is `maxRumorHops`. Reports are never distorted and use no randomness.
- **Ordering:** newer event time wins; an older one never does. A newer report needs confidence of at least 0.5, or at least that of the belief it replaces. At equal event time: own sighting, fewer hops, higher confidence, lexical witness, lexical source. A later own sighting always applies. Replays change nothing.

Design choice to confirm: a report of a **later** event with confidence of at least 0.5 replaces an **older** own sighting.

A separate slot on the social actor was used because world facts are immutable and each actor learns a given fact only once.

## Verified

- `npm run typecheck`: passed.
- `npm test -- tests/phase157-beliefs.test.ts`: 16 of 16 passed. This includes a natural run (120 inhabitants, 48 hours): checkpoint at hour 17 and resume gave identical save bytes; the RNG state matched the disabled world; after removing the belief fields and the revision counter, the save matched the disabled world byte for byte.

- Independent Windows verification: 105 directed tests in ten files and TypeScript passed; the full suite was not run.
- 3,000 inhabitants × 7 days on `ae3e21a` (`node --max-old-space-size=6200 --import tsx tools/audit/phase157-beliefs.ts 3000 7`). The branch from the saved checkpoint at hour 87 restored byte for byte. All four daily comparisons after restore, days 4 through 7, and the final full save matched. Zero EventBus errors, 35 invalid inputs rejected without mutation.
- Sampled reopenings corrected 7,546 beliefs through direct observation and 951 through reports. Compact hashes and counters are in [evidence.json](evidence.json).

## Limits

- No planner or UI reads these beliefs yet, so NPC behaviour does not change.
- Existing market restock/stockout reports are untouched. They still rank by delivery time (`learnedAt`), not event time.
- Other fact kinds (job requirements, incidents, meetings) keep their write-once behaviour.
- Region scans do not run during storm, flood or fire. The player observes only through an explicit command.
