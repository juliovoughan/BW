# Phase07 — performance diagnosis and safe allocation changes

IMPLEMENTADO / TESTADO: population regional context is prepared only when an actor needs an update or a brain transition. Direct construction counters at 100/day are 4,550 → 1,446. Decisions remain 898 individual, 469 collective-full and 1,104 collective-simple, with 2,471 food-production queries unchanged. This is 68.2% fewer context constructions, not 68.2% less CPU.

IMPLEMENTADO / TESTADO: property transactions copy only dictionaries actually written. A rent collection copies leases/stats while preserving untouched records/plots/projects. Rejection retains all prior objects, balances and receipts. Full property validation remains mandatory before every property commit.

IMPLEMENTADO / TESTADO: rent/project conservation totals are accumulated during the mandatory full validation traversals, in the original enumeration order. All individual checks and all ledger equalities remain. Negative tests cover malformed untouched lease/property records, rent totals and every construction-ledger aggregate.20 targeted tests pass; this is not the final global regression count.

REJEITADO: skipping full validation based only on mutable object identity or freezing public canonical records to establish trust. Neither was integrated.

All comparison workers use phase06 seed blackwater-phase07-profile-v1, 1,440 logical minutes in 60-minute commands, a separate 100-NPC/240-minute warmup per process, 5 measured fresh processes plus 1 excluded-but-retained warmup repetition per variant/population. Variant order rotates. Source trees are frozen independently of the evolving main repository. No food-rule corrections are included in these optimisation comparisons.

## Original vs deferred context vs lazy property copying

| Population | Frozen variant | CPU median(s) | Wall median(s) | OS maxRSS median(MiB) |
|---:|---|---:|---:|---:|
| 100 | phase06-reference | 1.742 | 2.496 | 165.7 |
| 100 | deferred-context-only | 1.887 | 3.405 | 169.3 |
| 100 | deferred-context-and-lazy-property | 1.649 | 2.253 | 165.6 |
| 300 | phase06-reference | 4.398 | 7.010 | 236.1 |
| 300 | deferred-context-only | 4.412 | 6.672 | 230.8 |
| 300 | deferred-context-and-lazy-property | 4.360 | 6.136 | 238.8 |
| 1000 | phase06-reference | 16.661 | 46.700 | 377.4 |
| 1000 | deferred-context-only | 16.429 | 43.905 | 350.1 |
| 1000 | deferred-context-and-lazy-property | 16.241 | 39.269 | 357.2 |

Context-only worsens the 100-NPC CPUmedian. Adding lazy property copying gives CPU medians 5.3%, 0.9% and 2.5% below reference at 100/300/1000, respectively. These small differences and the recorded dispersion do not demonstrate a general speedup or RSS reduction.

## Separate comparison of full-validation aggregation

| Population | Frozen variant | CPU median(s) | Wall median(s) | OS maxRSS median(MiB) |
|---:|---|---:|---:|---:|
| 300 | deferred-context-and-lazy-property | 4.714 | 10.597 | 236.8 |
| 300 | deferred-context-lazy-property-singlepass-validation | 4.349 | 9.229 | 231.7 |
| 1000 | deferred-context-and-lazy-property | 16.627 | 44.398 | 350.9 |
| 1000 | deferred-context-lazy-property-singlepass-validation | 16.789 | 35.573 | 356.5 |

The single-pass validator has 7.7% lower CPUmedian at 300 but 1.0% higher at 1000; RSS also rises at 1000. Both outcomes are retained. Wall-time gains cannot be equated to total-CPU gains on a contended host.

All 78 completed raw workers preserve identical full initial/final portable SHA256 and byte counts per population, including world, RNG and scheduler. Of these, 65 are declared measured repetitions and 13 are separately retained warmup repetitions. Historical Intel 8573C samples are diagnostic only; these comparisons ran in the later AMD EPYC7763 epoch with two-core quota, 8 GiB memory and Node24.19. Concurrent endurance/food/CTS jobs are explicitly recorded. No forced GC or discarded outliers.

PENDENTE: full property validation and copying the changed leases dictionary still scan O(N) perindividual rent collection, yielding a quadratic repeated cost across all rents. This phase reduces waste without weakening that integrity boundary. Whole-city financial/history/journal costs and longer-run memory growth remain separate measurements.

Raw evidence: optimization-comparison.json, validation-comparison.json, context-count-comparison.json, property-singlepass-tests.*, exact *.patch source snapshots. The final corrected-food 3k profile is a different workload and must not be compared to these figures as proof of optimisation.
