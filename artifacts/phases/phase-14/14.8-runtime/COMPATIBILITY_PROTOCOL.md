# 14.8: compatibility test protocol (Claude)

**Status: prepared, not executed.** Run against the verified candidate once the 14.7 evidence and candidate provenance are available. The branch currently contains the public baseline plus this protocol.

| Interface | Positive coverage | Negative coverage |
| --- | --- | --- |
| Prototype | Create using the implicit default, import an older save, import a current save, then create a fresh world without overwriting the imported save. | Reject invalid or unsupported input without replacing a working world. |
| CLI | Run an implicit workload and an explicit workload with fixed seed and population; check how save loading and explicit upgrades are surfaced. | Unsupported workload, downgrade, and missing storage dependencies fail clearly. Independently confirm the accepted flags in the candidate. |
| API | Check creation defaults, round-trip saves from legacy and current versions, explicit upgrades, checkpoint resume and journal recovery. | Invalid workload/version, forbidden downgrade, missing required storage adapter, corrupt input. No partial instance or duplicate side effects. |
| Archived workloads | Replay pinned fixtures with matched seed, clock and runtime options. Compare the correct historical output where semantics have not changed. | Report missing fixtures or unsupported historical formats as open gaps. |

For each case, record candidate SHA, environment, options, expected/observed workload and version, canonical and scheduler/RNG hashes where applicable, side-effect counts and evidence location. Establish expected behavior from the current source, not solely from the old matrix.

Keep the creation default unchanged. Promotion requires completed 14.7 evidence, compatible version rules, successful runtime checks and independent Codex review. Do not merge this branch on the strength of the protocol alone.
