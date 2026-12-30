# 17.4 — Preset recommendation (policy v1)

No probe or preset is enabled by default. From the repository root:

```sh
npm run headless -- --auto-preset --minutes 120
npm run headless -- --auto-preset --preset leve --save world.json --minutes 60
npm run headless -- --auto-preset --preset equilibrado --load world.json --minutes 60
npm run headless -- --auto-preset --calibrate-preset --minutes 120
```

The first command chooses a registered preset for a **new world**. An explicit
`--preset` wins. On JSON, checkpoint and journal loads, only resource hints
are taken from that selection; simulation fidelity always comes from the save.
Inspect `preset.id` (selection), `preset.fidelity` (comparison with the actual
world), and `recommendation.fidelitySource`. The third example intentionally
reports a mismatch and leaves the saved Leve distances alone. Nothing about
the host, sample or recommendation enters the save.

The pure API `recommendSimulationPreset(hardware, optionalCalibration)` takes
the 17.0 snapshot. Two effective capacities (not model names) select a band:

| Capacity | Rule, evaluated in order | Recommended |
| --- | --- | --- |
| Unknown | Either CPU count or memory limit unavailable or invalid | Leve |
| Limited | Under 6 logical CPUs or under 12 GiB | Leve |
| Strong | At least 12 logical CPUs and at least 28 GiB | Detalhado |
| Reference | All other known combinations, including 6 logical CPUs and 16 GiB | Equilibrado |

These are provisional policy boundaries, not measured requirements. The RAM
bands leave room for OS reservations. OS/Node probes are hints and may miss
some host or container limits. The recommendation is distinct from
`available` (is the candidate registered?) and `automatic` (the runtime ID
auto mode would use). On the 17.2 base Detalhado is **advisory only**:
automatic selection falls back to Equilibrado and explicitly requesting the
missing preset remains an error. Re-run three-way validation on integration.

Available RAM below 1 GiB flags low headroom, not a class change or a stop.
The optional 17.0 probe runs one disposable simulation with a cooperative
4-second budget, not a hard deadline. Unavailable, partial, failed or noisy
samples (p95 over three times the median), unknown capacities and low/unknown
headroom mean low confidence. A complete sample otherwise gives provisional
confidence only. Neither a timing spike nor transient RAM usage changes the
preset. This is not a GPU policy or proof of a performance gain.

Test with `npx vitest run tests/phase174-recommendation.test.ts`. Machine
profiles are synthetic. Pinned outputs come from 010b745 (seed phase174, 60
residents, 120 minutes, batches of 60). Each preset must match **its own**
continuous run. The two installed presets differ in the 500 m and 1,600 m
directed fixtures. After 17.3 review add the 2,300 m Detalhado comparison and
a pinned third baseline before judging performance. Measure advance stalls,
time blocked by saving and total save latency separately on real hosts.
