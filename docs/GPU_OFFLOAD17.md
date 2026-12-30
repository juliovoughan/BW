# Adaptive GPU offload controller (special task on top of 17.5)

**Status (2026-12-30): experimental, with a second round of corrections that has NOT BEEN EXECUTED.** Do not mix the two states:

- **Commit `20ec52b`, first round (fix-1418):** independent validation reported a clean type check, 1,281 tests passed and 5
  skipped, and unchanged hashes and no EventBus errors in runs of 300 people × 72 h and 3,000 people × 24 h. That was on a VM
  without a GPU, and the C# helper was not tested. A later audit reproduced two P2 defects and one P3 defect.
- **Second round, on top of it:** corrects those three and what was confirmed of four suspicions (see "Audit findings").
  Written and reviewed by reading only: the authoring session has no permission to run tests or the type check. No result
  above carries over to it.

No real GPU run, benchmark or 60-day run exists for this controller. Nothing below is a measured result unless it cites
`GPU_BASELINE17.md`. This is not a finished phase and does not complete 17.5, 17.6 or 17.7. Default behaviour is unchanged.

## What it decides

Three separate questions, each with its own answer:

| Question | Answered by |
| --- | --- |
| WHAT may be offloaded | The operation's `authority`. `verified`: checking the result costs less than recomputing it. `advisory`: the CPU does all the work anyway, so it is never offloaded. |
| WHEN | Measured host wall time (preparation, transport, upload, wait, kernel, readback, decoding, verification) against the measured CPU time for the same size |
| HOW | `transient-full`, `pooled-full` or `pooled-delta`, only those the backend implements for that adapter class |

A measured time only chooses where work runs. It never reaches world state, RNG, order, events or saves. Any doubt resolves
to the CPU. No durable data exists only in VRAM.

| File | Role |
| --- | --- |
| `packages/simulation/src/offload/contract.ts` | Interfaces between policy and backend |
| `.../offload/policy.ts`, `cost-model.ts`, `budget.ts` | Pure policy: no clock, no randomness, no Node imports |
| `.../offload/layout.ts` | Pure data contract per kernel: types, sizes, order, packing, unpacking, refusals |
| `tools/offload/cold-pages.ts` | Real integration: cold-history pages in VRAM, controlled by the policy; device lifetime |
| `tools/offload/box-session.ts`, `delta.ts` | Pooled and delta uploads of the box-count kernel; capability reader |
| `tools/offload/box-batch.ts` | One box-count batch: pack, check limits, run, unpack, verify, or the exact CPU answer |
| `tools/offload/host-memory.ts` | Available host memory; null when it cannot be established |
| `tools/offload/synthetic.ts` | Simulated scenarios; judges rules and economics separately |
| `tools/diagnostics/gpu-d3d11.cs` | New requests `caps`, `boxpool`, `trim`, and a managed lifetime; the older requests are unchanged |
| `tools/diagnostics/gpu-offload.ts` | `--synthetic` (no GPU) and `--kernel` (short real benchmark) |
| `apps/tools/src/headless.ts` | `--gpu-mode cpu-only\|essential\|maximum` |

## Modes

Test arms for placement, not player presets. Without `--gpu-mode` the program behaves as before.

| Tuning (project heuristics, not measured optima) | essential | maximum |
| --- | --- | --- |
| Enter GPU when GPU <= x × CPU | 0.60 | 0.85 |
| Leave GPU when GPU > x × CPU | 0.95 | 0.95 |
| Smallest CPU time considered | 1 ms | 0.5 ms |
| Calibration loss allowed | 20 ms + 1% of observed time | 100 ms + 5% |
| Longest kernel | 4 ms | 8 ms, 4 ms beside a renderer |
| Beside an active renderer | CPU | allowed |
| New device memory per request, and page cache size | min(256 MiB, 1/16 of the preset RAM budget) | min(256 MiB, 1/4) |
| Device budget left free | max(512 MiB, 25%) | max(256 MiB, 10%) |
| Host RAM left available | 2 GiB | 1 GiB |
| Backend start | after 2 × its estimated cost in eligible CPU time | after 1 × |

`maximum` accepts smaller gains. It does not force losses.

- **Learning:** median of the last 9 samples per operation, strategy and power-of-two size; trusted from 5; first GPU sample
  dropped. Interpolates only between two trusted sizes and never extrapolates.
- **Anti-thrashing:** separate enter and leave thresholds, a minimum stay of 20 decisions, and immediate exit when the GPU
  costs over twice the CPU. The losing side is re-measured every 100 decisions, inside the calibration allowance.
- **Startup:** compiling and starting the helper is charged. It only starts once eligible CPU work has cost as much. If no
  more work follows, startup has at most doubled the time spent, as far as its estimate holds. Derived here, not cited.
  Work counts as eligible only while a backend could take it: never without an observation, beside a renderer in
  `essential`, or with host memory unknown or short. Only the helper can read the device budget, so before the start the host
  states that this one figure comes later (`deviceMemoryAfterStart`); every other unknown blocks the start.
- **Failure:** timeout, device loss, invalid data or a backend error ends offloading for the session. A declined allocation
  pauses it for 50 decisions. The wasted time is charged.

## Limits are checked at the moment of use

A decision is only valid for the limits it was taken under. Host memory, device budget and renderer are observed again
right before every page put and get, including the first read after an upload and however recent the last view is
(`policy.forbids`). The box-count benchmark does the same before each dispatch and before the full upload that follows a
stale base. If anything is short or unknown:

- the device gets no put, get, delete or dispatch; only its budget is read;
- the page is read from durable storage and verified as always;
- the resident page stays, and is used again without a new upload once conditions recover. Only a renderer that the mode
  yields to, the cache size limit, the end of the device or failed verification removes it.

Other processes can still take memory between the check and the driver call. The helper checks its own budget as well.

`coldPages` statistics: `skipped` (placement kept it on disk), `bypassed` (held, but disk was read), `released` (given up by
the backend), `declined` (a real device refused), `rejected` (integrity only).

## Data contract: CPU → GPU → CPU

| | Box counts | Cold pages |
| --- | --- | --- |
| APIs | D3D11 only; any other name is refused | D3D11 only |
| Input | float64 x and y → two float32 arrays, 4-byte aligned, at most 4,096 points | Opaque bytes, unchanged, at most 8 MiB |
| Precision | Conservative: the kernel's tolerance covers rounding within a checked value range | Identical bytes |
| Order and identity | Slots sorted by entity id; counts are mapped back to the caller's order; duplicate ids are refused | SHA-256 key |
| Dependencies | The whole batch: never split, void if the world revision changed | None |
| Check on return | Length, range 1 to n, and samples against the exact float64 answer | Length and SHA-256 |
| Authority | Advisory | Verified; disk stays the authority |

Packing, unpacking and verification are timed and charged. Every refusal has a name and means "use the CPU". Packing
copies; it never reorders or rounds simulation data.

## Helper lifetime

The controller's helper has an idle limit (20 minutes) and an absolute one (4 hours), both enforced by the helper too. At
either limit the controller settles open decisions, waits for the old process to end and reads from disk. Another helper
starts only after new eligible work has paid for it, twice as much after each one that did not pay for itself, and at most
64 times per session. A stuck request (30 s), crash or timeout is a failure and final. The helper also ends when its input
closes, so it does not outlive its parent. Without the controller, 17.5 keeps its single 20-minute limit.

Ending a helper takes at most three steps of 2 s after the request in progress: end of input, `SIGTERM`, `SIGKILL`. If the
process still cannot be confirmed as gone, it counts as alive: `close()` of the page cache rejects, the controller starts
nothing more, and the report shows `helperGone: false` (and `device-not-ended`, unless an earlier failure is the reason).
The helper's temporary directory is then removed only if the process ends later.

- **POSIX:** `SIGTERM` can be ignored, `SIGKILL` cannot. A process stuck in the kernel can still outlast it.
- **Windows:** Node ends the process unconditionally for either signal, so `SIGKILL` is only a second attempt. The request can
  be refused, or take effect late if a thread is stuck in a driver. This path has not been tested with the real helper.

## Audit findings (second round)

| Finding | Verdict | Result |
| --- | --- | --- |
| Clear during the verification of a corrupt hit | Reproduced by the audit | The hit stays open across a clear. The store always reports bad bytes, so the failure is recorded once and the device ends |
| Shutdown without a deadline | Reproduced by the audit | See above. A refused `kill()` was also taken for the end of the process; it no longer is |
| Disk read of a resident page without a decision | Reproduced by the audit | Every measured read has one `decide()`, also without a device. The device is still not asked |
| A crash seen while observing closed unused pages as run | Confirmed by reading | They are now reported as failed, with the cost of their upload |
| Exit code 40 or 41 taken for a failure | Possible by reading; not seen with the real helper | If the input closed before the exit, the parent killed the helper and lost its code. It now waits 500 ms first. An exit not reported within 2 s is still a final failure, on purpose |
| Another disk read measured as the lookup's own | Confirmed by reading for overlapping copies and archive checks | The store announces its own read; others are ignored until the next lookup. `validate` uses ordinary lookups, so its reads count on purpose |
| `put / hits` overstates cost | Confirmed; kept on purpose | See "Known limits" |

## What this means for the game today

- **Proximity (17.5) will not be offloaded in any mode.** Its counts are advisory: the CPU repeats every query. The earlier
  run spent 85 ms on the GPU to remove at most 0.25% of queries, and proximity is below 1% of the profile.
- **Cold-history pages are the only eligible operation.** VRAM is compared with repeated disk reads; both paths verify
  SHA-256. Earlier runs showed no net gain (45.33 ms without a cache, 46.61 ms with VRAM, 18.19 ms with a RAM cache). Most
  reads are probably under the 0.5 to 1 ms minimum, so **the helper will probably never start in ordinary runs**. That is
  an expectation, not a measurement.
- So the two GPU arms should currently cost about the same as `cpu-only`. The controller is infrastructure for a future
  kernel; it creates no speed-up by itself. The time is in cohorts and object cloning, which the GPU cannot do.

## Backends

| Path | State |
| --- | --- |
| D3D11, discrete adapter | Implemented. Only the RX 5700 XT was ever tested, and only with the 17.5 requests. The new requests have never run |
| D3D11, integrated (UMA) | Detected and described, but offered no strategy: no shared-memory path has been validated. The policy already counts shared memory against host RAM |
| Software or unknown adapter | CPU |
| CUDA, HIP, Vulkan, OpenCL, D3D12 | **Not implemented, not detected, not claimed.** Vendor documentation could not be opened. A backend would implement the same contract and list only what it validated |

A hybrid laptop still uses the default adapter only. Classification uses the driver's UMA flag, never a model or vendor
name. D3D11 has no documented way to read the subgroup width, so the kernel keeps its 64-thread groups on every vendor.

## Research and its limits

One research agent, two rounds, completed and checked before any implementer started. **It was only partly possible:** web
search and gpuopen.com, docs.nvidia.com, rocm.docs.amd.com, files.inria.fr, registry.khronos.org, intel.com and doi.org were
denied by permissions. There is therefore no sourced material on RDNA1/GCN, NVIDIA or Intel tuning, CUDA/HIP support,
StarPU, Qilin or break-even studies, and no number here is attributed to them. The agent opened these Microsoft pages
(prefix `https://learn.microsoft.com/en-us/windows/win32`):

| Fact used | Page |
| --- | --- |
| Budget is a target; exceeding it risks stutter | `/api/dxgi1_4/ns-dxgi1_4-dxgi_query_video_memory_info`, `/direct3d12/residency` |
| UMA flag; one memory pool on UMA | `/api/d3d11/ns-d3d11-d3d11_feature_data_d3d11_options2`, `/direct3d12/residency` |
| `Flush` is costly and destruction is deferred | `/api/d3d11/nf-d3d11-id3d11devicecontext-flush` |
| Partial buffer updates use a byte box, but not for constant buffers | `/api/d3d11/nf-d3d11-id3d11devicecontext-updatesubresource` |
| Timestamps need a disjoint query and may be unreliable | `/api/d3d11/ns-d3d11-d3d11_query_data_timestamp_disjoint` |
| Relative GPU priority from -7 to 7 | `/api/dxgi/nf-dxgi-idxgidevice-setgputhreadpriority` |
| float32 rounding is loose and subnormals are flushed | `/direct3d11/floating-point-rules` |
| 32-bit integer add and multiply are exact | `/direct3dhlsl/iadd--sm4---asm-`, `/direct3dhlsl/imul--sm4---asm-` |
| Default GPU timeout of two seconds | `https://learn.microsoft.com/en-us/windows-hardware/drivers/display/timeout-detection-and-recovery` |

Rejected or corrected: base64 as the cause of non-linear transfer times (those times exclude it; the cause is unknown); the
floating-point page's claim that truncation stays within 0.5 ULP (it can approach 1 ULP). That pooling is faster is an
inference that `--kernel` must confirm.

Implication for future kernels: float32 cannot reproduce JavaScript float64. Prefer 32-bit integers, or a conservative
filter with an exact CPU check. float64 needs a bit-exact test per adapter and driver.

## Known limits

- No strategy, threshold or saving has been measured. `estimatedNetMs` is the policy's own estimate, not a benchmark.
- A VRAM hit is charged `get + put / hits so far`. That is the page's average cost up to then, which suits the cost model, but
  the sum over n hits charges the put 1 + 1/2 + … + 1/n times (2.9 times after 10 hits). So `gpuMs` is too high and
  `estimatedNetMs` too low. The bias favours the CPU and makes a restart harder to earn. Exact totals would need a second
  figure in the contract.
- `policy.decisions` counts answers, not runs: a GPU answer is still run on the CPU if a limit changed or four calibrations
  are open. `operations` counts runs.
- The controller must be closed after the last read. A page still being verified at that moment is counted as good; its bytes
  are checked and replaced from disk all the same.
- The lifetime limits are choices, not measurements, and were never exercised for hours with a real helper. Each restart
  compiles the helper again.
- Under memory pressure resident pages stay in VRAM (bounded by the cache size); they are not used, but not freed either.
- After memory recovers, a new admission can wait up to 250 ms for the next observation.
- If the helper's own budget check fails during a get, it still drops that page (17.5 behaviour); disk answers.
- After a planned end the store's index can lag until it asks for those pages; `residentBytes()` is exact.
- Inside a container the memory figure leaves out reclaimable cache, which errs towards the CPU.
- Page reads stay on JSON/base64 pipes. Binary transport is only worth adding if `--kernel` shows transport dominating.
- The kernel-length gate needs five samples, so about six long kernels can run first. The helper bounds each at 4096 points.
- Returning to a GPU that recovered takes about 500 decisions.
- With `--gpu-mode`, publishing a checkpoint into the cold store's own directory reads each page back once more.
- The peak device figure is sampled only when the budget is read, so a peak within a request can be missed.
- The policy accepts a "renderer active" flag, but nothing sets it yet: headless always reports none.

## Integrating 17.6 and 17.7 later

Neither checkout was read or changed, and nothing here depends on them. Each new kernel needs an operation id with a version,
an honest `authority`, a CPU path for the same request, and a check cheaper than recomputing.

- **17.7:** the scalar version avoided 87% of re-evaluations but gained 7.51% inside 8.78% noise. That is CPU work: keep it
  off by default and test it as its own factor, not inside a GPU arm. The slower masks are not a candidate.
- **17.6:** validate it on its own first. Afterwards re-measure the CPU cost, because a faster CPU path raises the bar.
- Batching several regions into one dispatch is only worth designing once a verified kernel exists.

## Validation, in this order (PowerShell, repository root)

```powershell
npm run typecheck
npx vitest run tests/phase175-offload-policy.test.ts tests/phase175-offload-backend.test.ts tests/phase175-offload-layout.test.ts --no-file-parallelism
npx vitest run tests/phase175 tests/cold-history --no-file-parallelism   # helper-input compiles the C# helper; no GPU
npm test                                                                 # the whole suite: cold-history.ts is shared
npm run diagnose:gpu-offload -- --synthetic                              # simulated costs, no GPU
# Only with the PC idle, Skyrim closed and at least 4 GiB free:
npm run diagnose:gpu-proximity -- --kernel                               # the 17.5 kernel still behaves
npm run diagnose:gpu-offload -- --kernel --confirm-idle true             # short benchmark, 15 repetitions
Get-Process gpu-d3d11 -ErrorAction SilentlyContinue                      # must list nothing afterwards
```

The synthetic command answers two questions. `functional` decides the exit code: no forbidden call or start, none after a
failure, and no loss beyond the documented bound (startup, calibration allowance, one overshoot, one failed call).
`economics` lists which rows gained with their invented costs, all parts included. A bounded calibration loss is allowed but
never listed as approved, and an approved row says nothing about real hardware.

The kernel benchmark fails on any undercount or difference from the float32 reference. Its table reports upload bytes, host
wall time, helper time and kernel time beside both CPU alternatives.

## Plan for the three arms: 3,000 NPCs × 60 days (not run)

Preconditions: everything above passes on the corrected code, an independent review accepts it, and a 1-day rehearsal of each
arm gives equal hashes.

- **Same in every arm:** machine, commit, Node version, power plan, `--preset equilibrado`, population 3000,
  `--minutes 86400`, `--batch-minutes 1440`, `--archive-history true`. New empty directories for every run, on the same disk.
- **Different:** only `--gpu-mode cpu-only`, `essential` or `maximum`.
- **Seeds:** `offload-a`, `offload-b`, `offload-c`. Rotate the order (C-E-M, E-M-C, M-C-E) so that drift does not favour an
  arm. One process at a time, nothing else running. Repeat one seed per arm to estimate noise.

```powershell
npm run headless -- --gpu-mode $mode --seed $seed --preset equilibrado --population 3000 --minutes 86400 --batch-minutes 1440 --archive-history true --cold-store "$run\cold" --save "$run\save.json"
npm run headless -- --gpu-mode $mode --load "$run\save.json" --preset equilibrado --minutes 0     # load, in its own process
```

| Reported separately | Field in `gpuOffload.measurements` or beside it |
| --- | --- |
| Advance | `advanceMs` |
| Archive writes during the run | `durabilityMs` |
| Save | `serializationMs` (encode and hash) and `persistMs` (file) |
| Load | `openMs` of the second command; `openMs` of the first is world creation |
| Peak RAM | `nodePeakRssBytes`, plus the helper's `hostPrivateBytes` under `coldPages.helper` (at the end, not a peak) |
| Peak VRAM | `helperPeakDeviceBytes`; null means the helper never started |
| Offload activity | `policy.decisions`, `operations`, `starts`, `startObstacle`, `startupMs`, `calibrationMs` |

**Acceptance:** `stateHash`, integrity and EventBus errors must match between arms for each seed; otherwise timings are void.
Report every run, the median and the spread. Call a difference real only if it exceeds the repeat noise and has the same sign
for all seeds. An arm in which the helper never started is reported as "no eligible work", not as a GPU result.
