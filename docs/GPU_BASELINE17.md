# GPU baseline prerequisite for 17.5 (diagnostic version 1)

This is a technical prerequisite, not a finished 17.5, and it adds no game
mechanic. The original standalone diagnostic does not change the simulation, presets or saves. The later opt-in experiment described below is separate. The default simulation does not import
or call it. Gameplay is always CPU-only.

**Verification state (2026-12-18): validated on Windows x64, RX 5700 XT.** TypeScript and 33 focused tests passed; the default CLI stayed CPU-only; the opt-in probe and 18 real fenced round trips (3 warmups + 15 measured) succeeded with exact byte equality. Local process-specific budget was approximately 7.21 GiB at the probe.

## Running it (PowerShell, from the repository root)

```powershell
npm run typecheck
npx vitest run tests/phase175-gpu-baseline.test.ts tests/phase175-gpu-d3d11.test.ts
npm run diagnose:gpu                       # no flag: touches no GPU
npm run diagnose:gpu -- --d3d11-probe      # adapter and budget, no transfers
npm run diagnose:gpu -- --d3d11-measure    # bounded copies
```

Run the probe first. With no flag the output is `unsupported` / `no-backend`,
as it is on anything but Windows x64 with the in-box compiler. `null` means not
observed, not that the machine has no GPU. A `failed` report exits with code 1.

## How the bridge works

A flag makes `gpu-d3d11.ts` compile `gpu-d3d11.cs` with
`%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe` into a new temporary
directory, run it, and remove the directory afterwards. Nothing is installed.
The interop surface is listed at the top of the C# file. The one helper process
creates the device, queries its own budget and performs its own copies.

- **Adapter:** `D3D11CreateDevice` with the hardware driver type on the default
  adapter, then that device's `IDXGIDevice::GetAdapter`. There is no WARP
  fallback and no adapter selection: on a hybrid machine whose default is the
  integrated GPU, the run is rejected even if a discrete GPU is present.
- **Software:** the DXGI software flag or Microsoft's vendor id.
- **Integrated:** `UnifiedMemoryArchitecture` from
  [`D3D11_FEATURE_DATA_D3D11_OPTIONS2`](https://learn.microsoft.com/en-us/windows/win32/api/d3d11/ns-d3d11-d3d11_feature_data_d3d11_options2).
  If the query fails, or a non-UMA adapter shows no non-local budget, the adapter
  is `unknown` and rejected. Memory sizes are not used to classify. The signal is
  still the driver's own report.
- **Budget:** [`IDXGIAdapter3::QueryVideoMemoryInfo`](https://learn.microsoft.com/en-us/windows/win32/api/dxgi1_4/nf-dxgi1_4-idxgiadapter3-queryvideomemoryinfo),
  local segment, for the helper process. No WMI or installed-VRAM figure.
- **Copy:** staging buffer, `CopyResource` to a default-usage buffer, event
  query; `CopyResource` to a second staging buffer, event query, map. TypeScript
  compares the returned bytes with what it sent.

## What the times mean

All are host `Stopwatch` intervals inside the helper.

| Field | Interval |
| --- | --- |
| `uploadMs` | map and write the staging buffer, submit the copy, end the query, flush |
| `syncMs` | both polls until the event queries report completion |
| `readbackMs` | submit the copy back and flush, then map and copy into host memory |
| `endToEndMs` | from before the three buffers and two queries are created to after the host copy; excludes their release |

None is a pure PCIe or bus time, and the GPU may start work during submission.
Pipe transfer, base64, process start and compilation are outside all four.
Medians are taken per field and need not add up.

## Limits and failure

Buffers are 64 KiB, 1 MiB and 4 MiB, each with one warmup and five samples; only
three buffers exist at a time (12 MiB at most, besides device overhead). The
budget is re-read before each transfer and after the last. A request counts all
three buffers against local headroom, and afterwards headroom must be at least
the larger of 256 MiB and 10% of the budget. These margins are provisional.

| Limit | Value |
| --- | --- |
| Compile | 30 s |
| Event query poll, each | 2 s |
| Each runner call | 5 s, then the helper is killed |
| Helper process, external kill | 45 s |
| Helper self-kill | 60 s |

| Status | Reasons |
| --- | --- |
| `unsupported` | no backend or adapter, no budget query, missing transfer support |
| `rejected` | integrated/shared, software or unknown adapter, non-local budget, over budget, low headroom |
| `failed` | build failure, invalid or foreign budget, unconfirmed or corrupted transfer, invalid timing, timeout, backend error |

Any of these discards all timings. `probed` and `measured` do not enable offload
or imply a speed gain.

## Measured baseline (2026-12-18)

| Buffer | Median helper round trip |
| --- | ---: |
| 64 KiB | 0.496 ms |
| 1 MiB | 0.995 ms |
| 4 MiB | 4.144 ms |

These times exclude IPC, base64, helper startup and compilation. They do not measure a game mechanic or prove a speed gain. A future offload comparison must include all those costs that recur on the critical path. Raw adapter IDs and process logs are not included.

## 17.5 proximity acceleration: candidate EXPERIMENT, NOT COMPLETE (2026-12-18)

This is a prerequisite and a candidate experiment, not a finished numbered phase and not an optimization. Default behaviour is unchanged (CPU only, no flag, no GPU touched).

**Status of verification.** The author could not run the compiler or tests in its restricted session. Independent Windows validation and end-to-end measurements are recorded below.

**Mechanic.** `SocialEngine.runRegion` calls `CitizenSpatialIndex.query` once per eligible citizen. Optionally, a host may inject a `ProximityAccelerator` (`setProximityAccelerator`, default none). Once per region scan it receives the region's index positions and answers, per citizen, how many region members pass the axis-aligned box test (float32 with a 1e-5 relative slack: it may overcount, never undercount). Count 1 (only itself) is a claim that the CPU query finds nothing.

**Safety policy (no unchecked path).** Every citizen still runs the unchanged CPU `query` and its result is the one used. Every "alone" claim is checked against that result, and against `skipQuery`'s arithmetic reproduction of an empty result (`[]` and the exact `lastQueryExamined`). A mismatch, a thrown error, a wrong length, a count outside `1..n`, a stale index version (`version` changed), or a position/region different from the measured one disables the accelerator for the rest of the run or discards the batch. The earlier "spot check every 64 skips" policy and the `verifyEvery` option are removed: there is no unsafe mode, and no claim of parity rests on sampling. Consequence: **nothing is skipped, so the accelerator cannot save CPU work**; it can only add its own cost. A skipping policy would need an independent exact proof, which does not exist yet. `lastQueryExamined` behaves as before 17.5 for invalid queries (unchanged until validation passes).

**Float32 and flush-to-zero.** The GPU path accepts only operands that are exactly zero or have magnitude in `[1e-30, 1e15]` (checked in TypeScript by `acceleratable` and again in the helper). Above 1e-30 no operand, tolerance term or coordinate difference of the kernel can be subnormal, so a GPU that flushes subnormals cannot change a comparison; a test replays the kernel with flush-to-zero applied to every operand and operation. NaN, infinities, negative radius, larger or smaller values use the CPU path (TypeScript) or are refused with an error reply (helper). The helper additionally requires `tolerance == 1e-5f`, a zero spare word, and `1 <= n <= 4096`.

**Compute backend (`tools/diagnostics/gpu-d3d11.cs`, request `boxcount <base64>`).** HLSL `cs_5_0`, one thread per point, compiled once per process by `d3dcompiler_47.dll!D3DCompile` (System32 only; flags `ENABLE_STRICTNESS | IEEE_STRICTNESS`; signature as in the generated `d3dcompiler.h`). Structured float buffers for x and y (SRV), a 16-byte constant buffer, an output structured uint buffer (UAV) copied to a staging buffer. Vtable slots (checked against the generated headers): device `CreateBuffer` 3, `CreateShaderResourceView` 7, `CreateUnorderedAccessView` 8, `CreateComputeShader` 18; context `Map` 14, `Unmap` 15, `End` 28, `GetData` 29, `Dispatch` 41, `CopyResource` 47, `CSSetShaderResources` 67, `CSSetUnorderedAccessViews` 68, `CSSetShader` 69, `CSSetConstantBuffers` 71, `Flush` 111; `ID3DBlob` `GetBufferPointer` 3, `GetBufferSize` 4. Bounds: at most `16*n+16` bytes of GPU memory (n <= 2048 from the bridge, 4096 in the helper); the process-local budget is checked before and after with the same margin as the transfer baseline (max of 256 MiB and 10%); event-query wait 2 s; request 5 s; the helper kills itself after its lifetime (60 s default, 20 min for the bridge). Discrete hardware adapters only. Cost is O(n^2) pair tests per batch, at most about 4 million.

**Synchronous bridge (`tools/diagnostics/gpu-boxcount.ts`, `gpu-boxcount-worker.mjs`).** The engine's call is synchronous; a worker thread owns the helper process and the main thread blocks in `Atomics.wait` (timeout 6 s) on a shared control block. Per call it pays packing, base64, a worker message, pipe write, helper parse, GPU work, readback, base64, pipe read and JSON parse; `stats.wallMs` times the whole call. On timeout or any helper failure the bridge disposes itself, kills the helper and the engine falls back to the CPU. The worker only reports ready for a discrete hardware adapter whose process-local budget names this very helper process.

**Entry points (all opt-in).**
- `npm run headless -- --gpu-proximity true [--population N --minutes M ...]`: runs the normal headless world with the bridge injected. Output gains `gpuProximity` (status, counters, bridge timings). The save and state hash are the CPU's by construction.
- `npm run diagnose:gpu-proximity -- --kernel`: real kernel on bounded scenes (scattered, clustered, exact-boundary, large and zero coordinates) of 64 to 2048 points; fails on any row where the GPU count is below the exact float64 count; counts overcounts; sends 12 adversarial payloads (subnormal, near-subnormal, NaN, infinity, negative radius, 1e16, wrong tolerance, wrong spare word, n = 0, n too large, short payload) that the helper must refuse and then proves the helper survives; times bridge wall time against the CPU whole-batch tests.
- `npm run diagnose:gpu-proximity -- --engine [--population N --minutes M --seed S]`: the same seed advanced CPU, GPU bridge, CPU; compares the serialized saves and the social metrics and reports wall times and per-batch costs including IPC.

**Honest expectation.** The CPU query examines at most 64 candidates per citizen (microseconds), the helper alone costs about 0.5 to 1 ms per round trip before IPC and base64, and the verify-all policy removes any saving. The engine run is expected to be slower than CPU; if it is, this stays an opt-in experiment. These are expectations, not measurements.

**Verified on Windows / RX 5700 XT (2026-12-18).** TypeScript and 46 focused tests passed after fixing an undefined-index TypeScript assertion, improving the flush-to-zero test fixture to produce accepted as well as rejected cases, and removing misc flags from the CPU-readable staging buffer (Microsoft D3D11 CPU access requirements). The real HLSL kernel executed with 16 scene/size combinations, 13,568 checked rows, zero undercounts or differences from the float32 reference. All 12 malformed payloads were refused and a valid request afterwards succeeded. Five timed samples per size:

| Points | CPU exact all-pairs | GPU bridge wall (includes packing/IPC/readback) |
| ---: | ---: | ---: |
| 64 | 0.027 ms | 0.852 ms |
| 256 | 0.131 ms | 1.110 ms |
| 1024 | 1.333 ms | 1.480 ms |
| 2048 | 4.698 ms | 2.007 ms |

This compares whole-batch all-pairs calculations, NOT the engine's existing spatial index. Shader startup is a separate one-off cost.

Actual engine, seed phase175-gpu, 1500 citizens / 720 simulation minutes: CPU A 6372 ms, GPU + verification 6364 ms, CPU B 5989 ms; no speedup established. Serialized saves and social metrics identical; 50 actual GPU batches / 15,050 rows; 38 alone claims, all 38 confirmed, zero mismatch. GPU backend spent 85 ms total. Independent headless CLI CPU 6359 ms vs GPU 6482 ms, identical state hash and zero EventBus errors. No GPU-only authoritative skip; default stays CPU. This is diagnostic evidence, not successful acceleration. A short CPU profile showed structuredClone and population/runCohort above spatial proximity; measure a more substantial numeric batch workload before another candidate. Do not infer the GPU can accelerate object cloning.

## 17.5 offload assessment (2026-12-23): INCOMPLETE, no worthwhile mechanic found

Source review and arithmetic on the measurements above. Nothing was executed in this session (execution needed approval that was unavailable), no new profile exists and no simulation code changed.

**Proximity cannot pay off on the measured scene, even with a perfect certificate.** Only 38 of 15,050 queries (0.25%) had nobody in the box, so an exact skip policy would remove at most 0.25% of queries. The GPU backend alone cost 85 ms over 50 batches (about 1.7 ms per batch of about 300 rows). Saving 85 ms would need each skipped query to cost over 2 ms; a query examines at most 64 candidates. The missing certificate is therefore not the only blocker. A cheap certificate also looks unlikely: showing that a citizen is alone means examining the neighbourhood, which is the CPU query's own work. Having the GPU return full candidate lists would require reproducing bucket sampling, the 64-candidate cap, float64 `Math.hypot` rounding and ID tie-breaks in a float32 kernel; no exact way to do that is known here.

**Population cohort arithmetic is too small and sequential** (from the source; not timed). `evolveNeeds`, `chooseBrain` and `nextDecision` are a few operations per citizen. A batch is at most `COHORT_SIZE` = 128, while the measured bridge round trip is already 0.85 ms at 64 points (a different kernel, so only an indication of the fixed cost). `runCohort` commits each citizen through the resolver before the next one. Results are float64 values that reach the save.

No O(n·m) numeric loop was found in the loops searched; this was not an exhaustive audit.

**Specific alternative (CPU work, not GPU offload, not implemented or measured).** `Draft.citizen` (`core/src/resolver.ts`) runs `structuredClone` on the whole citizen, including memories, goals and relationships, in each transaction that writes it, and `citizen.update` then clones the patch. The earlier profile reports `structuredClone` as dominant but the record here does not attribute it to call sites; do that first. If this site dominates, the candidate is copy-on-write of the branches a patch does not touch. It must preserve rollback isolation. The unused `memory/citizen-draft.ts` shares only deeply frozen branches, so installing it alone would help only where state is already frozen. A smaller one: `wakeCohorts` calls `scheduler.getTask`, which clones the cohort's ID payload, to read `dueAt`.

**Next step.** In a session that can execute: `node --cpu-prof --cpu-prof-dir=<dir> --import tsx apps/tools/src/headless.ts --seed phase175-gpu --population 1500 --minutes 720`, then attribute `structuredClone` by caller and total `CitizenSpatialIndex.query`.

**Remaining blockers.**


- No policy that safely skips CPU work exists, so no acceleration is possible yet. This is the real blocker for a performance claim.
- Only a discrete adapter on Windows x64 with the in-box .NET compiler is supported.

Files: `population/proximity-accelerator.ts`, `population/spatial-index.ts` (`version`, `regionSnapshot`, `skipQuery`, a shared `plan` used by `query` as well), `society/engine.ts`, `apps/tools/src/headless.ts` (`--gpu-proximity`), `tools/diagnostics/gpu-d3d11.cs`, `gpu-d3d11.ts` (`buildD3d11Helper`), `gpu-boxcount.ts`, `gpu-boxcount-worker.mjs`, `gpu175-proximity.ts`, `package.json` (one script), `tests/phase175-proximity.test.ts`. The generated SDK headers under `tools/diagnostics/.local-sdk-reference` are git-ignored and not part of the change.

## Independent follow-up (2026-12-23): targeted tests and profiling

TypeScript and 13/13 focused proximity tests passed after the assessment. No new GPU kernel was introduced. CPU-only CLI, seed phase175-gpu, 3,000 citizens / 24 simulation hours, using the existing default workload (not the final 17.9 full matrix): 24,632.658 ms simulation elapsed, 23,436 scheduled tasks, integrity passed, zero EventBus errors, 21,863,075 serialized bytes; state hash d0bb28aea32eaeae6ee7c85b60c6a6dc136df801c8e38b3402ed16e3a212bc69. A V8 CPU profile contains 28,060.650 ms of sampled time, including setup and serialization. Inclusive sampled time by stack: structuredClone 11,056.632 ms (39.40%), of which Draft.citizen in core/resolver.ts accounts for 5,929.267 ms (21.13% of all profile time); CitizenSpatialIndex.query 119.061 ms (0.42%). Earlier 1,500/12h profile: 8,407.004 ms sampled, structuredClone 3,115.514 ms, Draft.citizen 1,748.879 ms, spatial query 41.930 ms. These are CPU profile samples, not formal benchmark attribution or a long-run comparison, and no global GPU gain is inferred. Targeting this spatial query alone has very limited headroom in these scenes; an independently safe GPU workload with a materially larger cost is still needed. Candidate CPU copy-on-write should be investigated separately with rollback and save parity validation; it does not replace the required GPU mechanic.

## Second candidate search (2026-12-23): no GPU mechanic implemented

Goal: a more substantial existing mechanic than proximity, keeping the bridge. Source review only, not exhaustive. No simulation code changed, nothing was executed for this section, and nothing here is a new timing.

| Candidate | Source | Why it was not implemented |
| --- | --- | --- |
| Citizen transaction copies (largest measured cost) | `core/src/resolver.ts:77`, `:262` | Object graphs with strings and variable-length arrays. No numeric kernel does this work. |
| Business demand aggregation, O(businesses x citizens) | `core/src/economics/resolver.ts:154-160` | Runs once per business per simulated day at most (`businessIntervalMinutes` >= 1440). Sums float64 values in citizen order into saved fields; a `cs_5_0` float32 kernel would not reproduce the bits. |
| Player pathfinding occupancy, O(cells x buildings) | `simulation/src/navigation.ts:53-57` | Real numeric loop (320 x 43 cells), but each building only covers a few cells. Rasterising per building on the CPU removes the product, which leaves a GPU nothing worth the round trip. It also runs in the browser game, where the Node D3D11 bridge cannot run. |
| Persistent VRAM cache | - | No large immutable numeric data set with repeated bulk queries was found. Road topology is a region graph already memoised on the CPU (`core/src/mobility/routes.ts`). |
| Save serialization and hash | `apps/tools/src/headless.ts:103-109` | Object traversal, then a sequential SHA-256 stream. |

The blocker is the workload, not the bridge: the loops reviewed are object-graph work, small, or cheaper to restructure on the CPU. A GPU candidate becomes plausible if the game gains a mechanic over large numeric arrays (for example a fine-grained environmental field; regions currently hold a few scalars each). That is a game design decision, not an optimisation of existing behaviour.

**Narrower next implementations (CPU, neither implemented nor measured, neither satisfies the GPU goal):**

1. Copy-on-write in `Draft.citizen`, targeting the 21.13% of sampled time above. Code mutates nested branches of the draft in place (for example `relationships` at `resolver.ts:306`), so each writer must clone its branch first. Needs rollback and save-parity tests.
2. In `navigation.ts`, build the building list once per route search: `isWalkable` calls `Object.values(world.buildings)` for every 4 m segment sample (`:14`, `:30-31`), and the string-pull repeats segments (`:82`). In `phase13`, `movePlayer` also searches the same route twice (`runtime.ts:522`, `:547`).

To measure before choosing (PowerShell, repository root):

```powershell
node --cpu-prof --cpu-prof-dir="$env:TEMP\bw175-prof" --import tsx apps/tools/src/headless.ts --seed phase175-gpu --population 3000 --minutes 1440
```

## 17.5 mechanic candidate: optional VRAM page cache for cold transaction history (2026-12-23)

**Status: implemented, not executed.** The authoring session could not run TypeScript, the tests, the C# compiler or the GPU. This replaces the "Persistent VRAM cache" row above: the immutable data set is the SHA-256 addressed cold-history pages.

**Mechanic.** `ColdHistoryStore` takes an optional `pageBackend` (`ColdPageBackend`: put, get, delete, clear). `cacheBytes` is then the LRU capacity in the backend and the store keeps only hashes and sizes on the host. Without a backend, or with `cacheBytes` 0 (the default), the backend is never called. Save format, ordinals and ledger data are unchanged.

**Safety.** Disk storage stays authoritative. Every returned page is checked for length and SHA-256; a bad page is dropped and re-read from disk. A backend exception empties the index. The process backend gives up permanently on a timeout (20 s for the first request, then 5 s), a reply that is not exactly the expected shape, or helper exit. The backend only ever receives and hands over copies. `clearCache()` drops what is held; reads already queued or in flight still return verified bytes but cache nothing, and reads requested afterwards cache normally. Publishing a checkpoint or journal (`copyTo`, cold and warm) reads every dependency from durable storage, never from a RAM or VRAM cache, also when source and target are the same adapter.

**Backend.** `tools/diagnostics/gpu-page-cache.ts` drives new `cput`, `cget`, `cdel`, `cclear`, `cstat` requests in `gpu-d3d11.cs`: one DEFAULT-usage buffer per page, filled and read through transient staging buffers with `CopyResource` and an event query, all through vtable slots already used by the transfer baseline. Discrete adapters only. Bounds: 8 MiB per page, 256 MiB total, 8192 pages, local budget margin of max(256 MiB, 10%). The helper exits after 20 minutes, after which reads come from disk.

**What it can and cannot show.** A VRAM hit costs base64, two pipe crossings, a GPU copy, a fence and a SHA-256, so no latency benefit over RAM or over the OS file cache is claimed. The default has no page cache, so this saves no RAM compared with the default. Compared with a RAM LRU of equal capacity it moves the payload out of the Node process, but the helper process has its own host memory footprint and the driver may keep or move allocations in system memory; `cstat` reports the helper working set and local video memory usage so this can be measured. Small caches are likely to cost more host memory than they move.

**Entry points.**
- `npm run diagnose:gpu-coldcache -- --cpu` (no cache and RAM LRU) or `-- --gpu` (adds VRAM LRU): real `ColdHistoryStore.page` reads over disk storage, with disk reads, hits, resident bytes and save parity.
- `npm run headless -- --archive-history true --cold-store <dir> --cold-vram-mb 64 ...`: output gains `coldVram`. Applies to the cold-history store only, not the warm archive.

## 17.5 VRAM cold-history cache: independent Windows validation (2026-12-23)

Sonnet 5.6 Medium implemented the opt-in cold-page cache. Root verified TypeScript and 32/32 focused tests across phase175-cold-cache, cold-history-completion, cold-history-query16 and phase175-gpu-d3d11. Actual D3D11 helper compiled and ran on this Windows PC. Two bounded real archive diagnostics and the real headless entry point passed:

| Scenario | Cache | Disk reads | Hits | Evictions | Host cached payload | GPU buffer payload | Page-read wall time |
|---|---|---:|---:|---:|---:|---:|---:|
| 200 NPCs / 24h / 3 pages / 512 KiB | none | 28 | 0 | 0 | 0 | 0 | 45.33 ms |
| same | RAM | 3 | 25 | 0 | 93,027 B | 0 | 18.19 ms |
| same | VRAM | 3 | 25 | 0 | 0 | 93,027 B | 46.61 ms |
| 500 NPCs / 48h / 16 pages / 128 KiB | none | 86 | 0 | 0 | 0 | 0 | 123.21 ms |
| same | RAM | 34 | 52 | 31 | 96,236 B | 0 | 76.06 ms |
| same | VRAM | 34 | 52 | 31 | 0 | 96,236 B | 172.31 ms |

All page digests and hydrated/reloaded saves matched; no backend errors or declined entries. The helper reported 3,342,336 B local GPU usage before and after the cache (allocations/residency granularity, not a byte-for-byte VRAM measurement). Helper working set ~46.4 MB before and ~51.2–51.6 MB after: these very small cache payloads do not save total process RAM. RAM cache faster on these scenes; VRAM cache reduced disk reads by 89.3% and 60.5% vs no cache, but not vs equal RAM capacity. This is real cache placement and parity evidence, NOT evidence of a net memory or performance gain.

Headless CLI, seed phase175-coldcache, 200 NPCs/1440 min, archive-history and separate durable directories: CPU/no cache vs cold-vram-mb 16. Identical state hash 308149bf351f2a5bd2f8d8daec64613491dca64e7cada74f2b58e51c18b2761d, save 1,477,452 B, both integrity passed, zero EventBus errors. VRAM status enabled, 4 entries/138,697 B, zero host cached payload, no backend errors; wall simulation 1,381.56 vs 1,401.81 ms (not a benchmark). No default changes. Cross-review should specifically check budget re-evaluation before readback staging and guaranteed helper cleanup if headless throws during execution. Full 17.9 scale test still pending; no commit/merge/push.

## 17.5 corrections after the independent review (2026-12-23): written, NOT EXECUTED

The review left 17.5 BLOCKED. These changes answer its findings. The authoring session could not run TypeScript, the tests, the C# compiler or the GPU, so nothing here is verified and the measurements above predate these changes. 17.5 stays blocked until validation and re-review.

| Finding | Change |
| --- | --- |
| P1: a cached page satisfied `copyTo` after it was lost on disk | `copyTo` reads durable storage (cold and warm archive) |
| P1: `cget` allocated staging without a budget check | Checked before the allocation and after the transfer; a decline drops the page and answers `found:false`, so the store reads disk (counted in `rejected`) |
| P2: headless leaked helpers on errors | Flags and storage are checked first; releases run through `apps/tools/src/cleanup.ts`, each isolated |
| P2: settled queues retained the last page or reply | Both queues are `Promise<void>`; reads requested before `clearCache()` no longer repopulate |
| P2: `put` could mutate the validated page | Copies in both directions |
| P2: proximity diagnostic reported `measured` after failures | `gpu175-verdict.ts`; unavailable, disabled, failed or zero-call runs exit 1 |
| P2: any notification ended `dispose` | Waits for the closed state with a deadline; the worker publishes nothing else while closing and zeroes the pid on exit |
| P3: loose replies, keys, double `onExit` | Exact reply shapes, hex keys checked before a command is built, one `onExit` |
| Helper read unbounded lines | Line capped while reading (oversize: error reply, exit 2); base64 length and decoded length capped per command |

New tests: `tests/phase175-review.test.ts` (synthetic), `tests/phase175-helper-input.test.ts` (real compiled helper, no GPU; skipped without the compiler). The budget-decline path in `cget` has no automated test.

To validate (PowerShell, repository root):

```powershell
npm run typecheck
npx vitest run tests/phase175 tests/cold-history tests/warm06 tests/runtime-memory06 tests/journal-completion tests/persistence-completion tests/recovery09-journal tests/checkpoint06 --no-file-parallelism
npm run diagnose:gpu-proximity -- --kernel
npm run diagnose:gpu-proximity -- --engine
npm run diagnose:gpu-proximity -- --engine --population 20 --minutes 10   # must report failed and exit 1
npm run diagnose:gpu-coldcache -- --gpu
npm run headless -- --archive-history true --cold-vram-mb 1 --gpu-proximity true   # must fail before any helper starts
npm run headless -- --archive-history true --cold-store "$env:TEMP\bw175-cold" --cold-vram-mb 16 --gpu-proximity true --population 200 --minutes 1440
Get-Process gpu-d3d11 -ErrorAction SilentlyContinue   # must list nothing afterwards
```
### Re-review corrections (24 December 2026)

A second independent review confirmed persistent checkpoint/journal integrity, including 16/16 independent damaged/missing cold/warm page scenarios, and GPU readback budget checks in source. It identified four further P2 issues. Public multi-segment reads now propagate one clear generation through pagination, validation, streaming and hydration; stale reads bypass the cache. Failed/closed GPU page channels release partial responses. The GPU cold-cache diagnostic fails unless real cache storage and reuse are observed, with parity and no backend errors. Box-count worker directory ownership is returned to its caller's cleanup callback only after confirmed shutdown; it never recursively removes the caller-provided directory.

Validation: TypeScript passed; 141/141 focused tests in 14 files passed. Real RX 5700 XT, 200 NPC/24h and 500 NPC/48h, both reported measured, exit 0, page/save parity, 93,027 and 96,236 bytes of VRAM payload respectively. 10 NPC/10 min with no cold pages correctly reports failed, exit 1 despite parity. No net speed or RAM reduction is claimed. Final independent re-review remains pending.

Final independent Astra 6.3 High review: APPROVED as an opt-in experimental mechanism. 8/8 multi-segment clear cases, partial response released, four inadequate GPU evidence cases rejected, owner cleanup once, and 16/16 persistence damage cases passed. No P1/P2 remaining. Residual P3: report shutdown confirmation separately from requested closure when both deadlines expire; not blocking. No gameplay or default change, no net RAM or performance claim.
