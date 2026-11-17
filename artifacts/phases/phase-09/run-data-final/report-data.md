# Phase09 confirmed run data

- Metadata only: no checkpoint payload, world hydration, RNG or simulation calls.
- Daily/hourly endpoints use only the manifest-selected predecessor chain; unconfirmed tails and orphan branches are excluded.
- Day zero retains initialization persistence costs separately. Block stage/scheduler totals are cumulative and are not summed as daily costs.
- Partial profile windows are retained explicitly. Daily CPU and sampled peaks are unknown when the endpoint profile covers less than the whole logical day; no missing hours are interpolated.
- Scheduler/resolver/population attribution is overlapping wall time, not exclusive subsystem CPU. Raw turn quantiles use admitted samples.
- No input run has the known v1 metadata-cardinality runtime; that historical anomaly is not reported as an active defect in these runs.
- Actual consumption uses canonical deltas. Raw city-wide attributed/failed notifications are not certified unique actions; the focal hunger-delta helper is separate and verified.
- All ended-attempt costs include failed/unselected work; process maxRSS includes initialization/load and possible unconfirmed tails.
- Memory samples may miss short synchronous peaks. Activation follows each run configuration; absent journal/CTS/BCCS costs are not zero-cost benchmarks.
- Hourly elapsedMinutes is computed from canonical time minus startTime; observer interval fields are not cumulative elapsed time.
- Unterminated diagnostic tails are retained as warnings; malformed complete lines reject aggregation. Run sources remain separate. Actual run costs sum all attempts; trajectory turn quantiles may span process/executor epochs and are not benchmark medians.

| Population | Confirmed / target days | Status | Hourly points | Ended-attempt CPU ms | Max RSS bytes |
|---:|---:|---|---:|---:|---:|
| 1000 | 1 / 1.0 | PASSED | 25 | 57739.653 | 397713408 |
| 3000 | 30 / 30.0 | PASSED | 721 | 7338456.907 | 3367682048 |
| 10000 | 1 / 1.0 | PASSED | 25 | 971361.627 | 1551552512 |
