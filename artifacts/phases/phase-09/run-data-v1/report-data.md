# Phase09 confirmed run data

- Metadata only: no checkpoint payload, world hydration, RNG or simulation calls.
- Daily/hourly endpoints use only the manifest-selected predecessor chain; unconfirmed tails and orphan branches are excluded.
- Day zero retains initialization persistence costs separately. Block stage/scheduler totals are cumulative and are not summed as daily costs.
- Scheduler/resolver/population attribution is overlapping wall time, not exclusive subsystem CPU. Raw turn quantiles use admitted samples.
- MEDIUM ARP09-TELEMETRY-001: Phase09 v1 expanded actorIds includes merchant buildings, violating the frozen observer single-actor assumption for paid meals; FIFO is intact. Actual consumption uses canonical deltas. Raw city-wide attributed/failed notifications are not unique actions; the focal hunger-delta helper is separate and verified.
- All ended-attempt costs include failed/unselected work; process maxRSS includes initialization/load and possible unconfirmed tails.
- Memory samples may miss short synchronous peaks. Activation follows each run configuration; absent journal/CTS/BCCS costs are not zero-cost benchmarks.
- Hourly elapsedMinutes is computed from canonical time minus startTime; observer interval fields are not cumulative elapsed time.
- Unterminated diagnostic tails are retained as warnings; malformed complete lines reject aggregation. Costs are never pooled across different run sources/environments.

| Population | Confirmed / target days | Status | Hourly points | Ended-attempt CPU ms | Max RSS bytes |
|---:|---:|---|---:|---:|---:|
| 1000 | 1 / 1.0 | PASSED | 25 | 28724.898 | 422535168 |
| 3000 | 4.208333333333333 / 30.0 | EXTERNALLY_INTERRUPTED | 102 | 997550.758 | 1295024128 |
