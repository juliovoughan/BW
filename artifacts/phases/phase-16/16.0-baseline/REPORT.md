# 16.0 · Reproducible headless baseline

**Instrumentation verified; controlled timing pending.** On Linux x64, Node v24.24.0,
the 300-resident, **three-hour** check reproduced h0, 1, 2 and 3 including four
disk reloads and the 0→1, 1→3 and 2→3 continuations. The h3 portable save was
1,966,873 bytes. TypeScript and all three focused tests passed. [Compact check](check.json).

This check shared a host with the separate 15.9 3,000 × 60-day verification. Do
not use either verification timer to claim a speedup. No full-scale conclusion,
controlled baseline time, or candidate result is included here.

## Reproduce

Use a quiet host, stable CPU/power settings and the same local filesystem. Finish
other simulation jobs first. Use clean checkouts, the same Node binary (tested on
v24.24.0) and `npm ci` in each. From the 16.0 reference checkout:

```sh
npm run typecheck
npm test -- tests/phase160-benchmark.test.ts --maxWorkers=1
npm run benchmark:phase160 -- --check
npm run benchmark:phase160
```

The last command, **without** `--check`, measures the reference only. To assess a
candidate, use a separate committed checkout with **identical** 16.0 tooling and
control files, e.g. on a disposable candidate branch, bring in the 16.0 commits
from the common base `13ef543`. Run the following from the reference instead of
comparing independent files:

```sh
npm run benchmark:phase160 -- --candidate ../BW161
```

Use a trusted checkout: the command executes the candidate. It runs both arms
serially. Never pool different hosts, phase versions, or separate invocations.
Check the reported package trees: the original reference is
`776112d9e853f3a981ebf84373fcf4292100984b`. Only a new npm command, not a change
to the engine, causes the broad `sourceProvenance` runtime hash to differ from
15.9: the manifest is part of that fingerprint. The original integration runner
and its working copy must stay pinned for any 15.9 resume.

## Timing and acceptance

- Inherit the [15.9 scenario](../../../../tools/audit/phase159-scenario.ts)
  unmodified: phase13, 300 initial residents, seed `phase151-households`, all
  nine phase 15 pilots including the staged clinic, 72 one-hour steps. See
  [15.9 evidence](../../phase-15/15.9-integration/smoke-evidence.json).
  The 12 [controls](controls.json) project only hour, portable SHA-256 and byte
  length from the 683e2f0 smoke receipt (receipt SHA-256
  `7afdd01432c1fb4ed7aa4ef92b421369e9bc72eda587ee7d34a4bef5de238061`).
- One excluded run per arm, then four measured repetitions (paired: AB, BA,
  AB, BA). Every run gets a fresh Node process and fresh directory. For JIT
  warmup, advance and discard a separate 300-resident world for one simulated
  hour and request GC, then start again. No cold-start timing, page-cache flush,
  CPU affinity or guaranteed isolation. The OS file cache may be warm.
- `stepWallMsPerDay` and `stepCpuMsPerDay` sum only forward calls to `step`
  (including scenario commands and hourly assertions), divided by simulated
  days. Use a monotonic clock and process user + system CPU, not host load.
  Exclude setup, inspection, hashing, persistence and replay; incidental GC may
  still affect steps. `peakRssMiB` covers the whole worker, including replays.
- At every control, time `checkpoint` to local gzip level 1 storage (512 KiB
  segments, application cache off, fresh slot, shared blobs within one worker).
  After disposing the forward world, time `fromCheckpoint` per slot. GC before
  each load and active-pointer checks are outside those intervals. No raw saves
  are retained by a normally exiting worker.
- Require complete portable-save SHA-256 **and** byte length at all 12 controls
  and their loads, including the final state. Replay the seven 15.9 windows and
  require the same endpoints and scenario reports. Compare report digests across
  all workers and final counters to 15.9. Dirty or changing inputs, mismatched
  tooling, failed invariants or a divergent state abort without a success report.
- The JSON report under `artifacts/runs/phase160-<id>.json` has schema
  `blackwater.phase160.v1`. It records config, environment, reference/candidate
  provenance, ordered sample rows and summary. Repeat 0 is excluded. Keep all
  measured observations. Summaries give min/median/max and nearest-rank p95
  (for four values this is the max), with pooled checkpoint latencies per arm.
  Paired changes are `100 × (candidate/reference − 1)` per repeat; for latency
  compare within-repeat medians. Negative means less cost, not proof of a gain.
  The check mode has zero measured repetitions and a null summary.
