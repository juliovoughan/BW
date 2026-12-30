/**
 * Special task on top of 17.5: contract between the offload policy (pure, host-independent) and a host that owns a GPU
 * backend. The simulation never imports this; a host opts in. Not a finished phase and not a claim of speed.
 *
 * Rules every implementation keeps:
 *  - A measured time may only choose WHERE work runs. It never reaches world state, RNG, order, events or saves.
 *  - The CPU stays authoritative and nothing durable exists only in device memory.
 *  - Every doubt (unknown adapter, memory, cost, or a failure) resolves to the CPU.
 *  - Modes are test arms for placement. They are not player presets and change no fidelity.
 */

export const OFFLOAD_MODES = ['cpu-only', 'essential', 'maximum'] as const;
export type OffloadMode = typeof OFFLOAD_MODES[number];
export function isOffloadMode(value: unknown): value is OffloadMode { return (OFFLOAD_MODES as readonly unknown[]).includes(value); }

export type AdapterClass = 'discrete' | 'integrated' | 'software' | 'unknown';
/**
 * transient-full: buffers created and released per call, everything uploaded.
 * pooled-full: device buffers kept between calls, everything uploaded.
 * pooled-delta: kept buffers, only changed ranges uploaded.
 */
export type TransferStrategy = 'transient-full' | 'pooled-full' | 'pooled-delta';

/** What a backend proved about the adapter it opened. Classification uses reported capabilities, never a model name. */
export interface AdapterCapabilities {
  /** The API that actually answered, for example 'd3d11'. An API nobody tested must not be named here. */
  readonly api: string;
  /** Opaque identity of the adapter for this session. Measurements never carry over to another key. */
  readonly adapterKey: string;
  readonly adapterClass: AdapterClass;
  readonly vendorId: number | null;
  /** True when device memory is system RAM (UMA); null when unknown. */
  readonly sharedMemory: boolean | null;
  readonly maxBufferBytes: number;
  /** The backend can prove that submitted work finished. */
  readonly completion: boolean;
  readonly doubles: boolean;
  /** Only what the backend implements for this adapter class, in order of preference. */
  readonly strategies: readonly TransferStrategy[];
  readonly operations: readonly string[];
}

/** Latest view of memory and rendering. Any null memory figure means "not observed" and keeps work on the CPU. */
export interface SystemObservation {
  /** OS budget and usage of the backend's own process, not installed VRAM. */
  readonly deviceBudgetBytes: number | null;
  readonly deviceUsageBytes: number | null;
  readonly hostAvailableBytes: number | null;
  /** A renderer shares this GPU right now. */
  readonly rendererActive: boolean;
  /**
   * Set before a backend exists, when the null device figures are only missing because the backend itself reports them. It
   * lets a start go ahead without them. Left out, an unknown device budget is a known obstacle and nothing is started.
   */
  readonly deviceMemoryAfterStart?: boolean;
}

/** Why starting a backend would be pointless now, from what can be observed without one. */
export type StartObstacle = 'never-observed' | 'renderer-active' | 'memory-unknown' | 'host-pressure' | 'device-budget';

export interface OffloadOperation {
  /** Kernel and version, for example 'cold-page.read/1'. */
  readonly id: string;
  /**
   * 'verified': an independent check of the result is cheaper than recomputing it, and only a checked result is used.
   * 'advisory': the CPU still does all of the work, so offloading can only add cost and is never chosen.
   */
  readonly authority: 'verified' | 'advisory';
}

export interface OffloadRequest {
  readonly operation: OffloadOperation;
  /** Scale of the kernel in its own unit (pair tests, bytes ...). Used only to compare like with like. Positive, finite. */
  readonly work: number;
  readonly uploadBytes: number;
  readonly readbackBytes: number;
  /** NEW device memory needed at the peak of this request, including staging; 0 when everything is already resident. */
  readonly deviceBytes: number;
  /** Bytes that changed since the retained copy; null when nothing usable is retained. */
  readonly dirtyBytes: number | null;
}

export type DecisionReason =
  | 'mode-cpu-only' | 'advisory-no-saving' | 'invalid-request' | 'backend-not-started' | 'backend-unavailable' | 'backend-failed'
  | 'adapter-unsupported' | 'operation-unsupported' | 'renderer-active' | 'memory-unknown' | 'device-budget' | 'host-pressure'
  | 'buffer-too-large' | 'cooldown' | 'cpu-unmeasured' | 'too-small' | 'dispatch-too-long' | 'calibration-budget'
  | 'calibrate-gpu' | 'calibrate-cpu' | 'cpu-faster' | 'gpu-faster' | 'dwell';

export interface OffloadDecision {
  readonly path: 'cpu' | 'gpu';
  /** 'calibrate' runs are bounded losses taken to learn a cost; 'work' runs are expected to pay. */
  readonly purpose: 'work' | 'calibrate';
  /** Null on the CPU path. */
  readonly strategy: TransferStrategy | null;
  readonly reason: DecisionReason;
  readonly predictedCpuMs: number | null;
  readonly predictedGpuMs: number | null;
  readonly request: OffloadRequest;
}

/** Host wall time of the whole call, so nothing recurring is hidden. `parts` is diagnosis only and need not add up. */
export interface GpuOutcome {
  /** Packing, preparation, transport, upload, queue wait, kernel, readback, decoding and unpacking. Excludes verifyMs. */
  readonly totalMs: number;
  /** CPU time spent checking the result. */
  readonly verifyMs: number;
  /** `packMs` and `unpackMs` rearrange data between the host's and the kernel's layout (./layout). */
  readonly parts?: { readonly packMs?: number; readonly prepareMs?: number; readonly transportMs?: number; readonly uploadMs?: number;
    readonly kernelMs?: number; readonly waitMs?: number; readonly readbackMs?: number; readonly unpackMs?: number };
}

/** 'declined' is a normal refusal (memory) and only pauses offloading. Everything else ends it for the session. */
export type GpuFailure = 'declined' | 'device-lost' | 'timeout' | 'invalid-result' | 'backend-error';

export interface OffloadPolicyOptions {
  readonly mode: OffloadMode;
  /** The preset's RAM budget (`resources.memoryBudget.maxBytes`); device memory is capped to a fraction of it. */
  readonly presetMemoryBytes?: number;
  /** Expected one-off cost of starting the backend. The backend is not started until eligible CPU time has covered it. */
  readonly startupEstimateMs?: number;
}

export interface OperationSummary {
  readonly id: string;
  readonly cpuCalls: number; readonly cpuMs: number;
  readonly gpuCalls: number; readonly gpuMs: number; readonly verifyMs: number;
  /** Sum over GPU 'work' calls of (predicted CPU - actual GPU total, verification included). An estimate, may be negative. */
  readonly estimatedSavedMs: number;
}

export interface OffloadSnapshot {
  readonly mode: OffloadMode;
  readonly state: 'cpu-only' | 'not-started' | 'active' | 'unavailable' | 'failed';
  readonly stateReason: string;
  readonly adapter: AdapterCapabilities | null;
  readonly deviceCapBytes: number;
  /** What decide() answered. What ran is in `operations`: a host still runs a GPU answer on the CPU if a limit has changed since. */
  readonly decisions: Readonly<Partial<Record<DecisionReason, number>>>;
  readonly switches: number;
  /** Backends started so far, the obstacle to starting one now (null when there is none or it does not matter), and progress towards it. */
  readonly starts: number;
  readonly startObstacle: StartObstacle | null;
  readonly eligibleCpuMs: number; readonly startNeedsCpuMs: number;
  readonly startupMs: number;
  /** Net time lost to calibration so far, and the most the policy currently allows. */
  readonly calibrationMs: number; readonly calibrationLimitMs: number;
  /** Sum of estimatedSavedMs minus startupMs and calibrationMs. An estimate, not a benchmark. */
  readonly estimatedNetMs: number;
  readonly operations: readonly OperationSummary[];
}

/**
 * Host sequence. Before a backend exists: observe() what can be seen without one; decide() answers CPU; report
 * observeCpu(); when shouldStart() is true, start the backend and call attach() or unavailable(). Afterwards: observe()
 * memory, decide(), run, then exactly one of observeCpu(), observeGpu() or failGpu(). After failGpu() the host runs the same
 * request on the CPU. When the backend reaches the end of its agreed lifetime: settle what is open, then detach().
 */
export interface OffloadPolicy {
  readonly mode: OffloadMode;
  /** False without an observation, and while a known requirement is not met. */
  shouldStart(): boolean;
  attach(capabilities: AdapterCapabilities, startupMs: number): void;
  /** A planned end, not a failure. Another start must be earned again by new CPU work: twice as much after each backend that did not pay for itself. */
  detach(reason: string): void;
  unavailable(reason: string): void;
  observe(system: SystemObservation): void;
  decide(request: OffloadRequest): OffloadDecision;
  /**
   * What forbids the GPU for this request as of the latest observe(), or null. Not a decision, and cost plays no part. A
   * host asks right before every transfer, dispatch and readback: a decision only holds for the limits it was taken under.
   */
  forbids(request: OffloadRequest): DecisionReason | null;
  /** Also valid for work the host always runs on the CPU. */
  observeCpu(request: OffloadRequest, ms: number): void;
  observeGpu(decision: OffloadDecision, outcome: GpuOutcome): void;
  /** `lostMs` is the host wall time the attempt wasted; it is charged as calibration loss. */
  failGpu(decision: OffloadDecision, failure: GpuFailure, lostMs?: number): void;
  snapshot(): OffloadSnapshot;
}

/** Implemented by `createOffloadPolicy` in ./policy. */
export type CreateOffloadPolicy = (options: OffloadPolicyOptions) => OffloadPolicy;
