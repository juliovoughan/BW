import { PerformanceObserver } from 'node:perf_hooks';
import type { Simulation } from '@blackwater/simulation';
import { memorySample, quantile, type MemorySample } from '../benchmark/phase05-common';
import { EngineProfiler07 } from '../benchmark/phase07-profile-common';

export interface AuditMemory08 extends MemorySample { label: string; logicalAt: number | null }
export interface AuditPhaseToken08 {
  readonly owner: number; readonly label: string; readonly at: number; readonly cpu: NodeJS.CpuUsage;
  readonly logicalAt: number | null; readonly previousPhase: string;
}
export interface AuditPhaseMetric08 {
  label: string; logicalStart: number | null; logicalEnd: number | null; wallMs: number; userMs: number; systemMs: number; cpuMs: number;
}
interface PhaseTotal08 { calls: number; wallMs: number; userMs: number; systemMs: number; cpuMs: number; maxWallMs: number }
interface GcTotal08 { count: number; durationMs: number; maxPauseMs: number; byKind: Record<string, number>; durationHistogram: number[] }
export interface AuditProfilerOptions08 {
  /** Periodic callbacks run only when Node's event loop can run. Zero disables the timer. */
  sampleIntervalMs?: number;
  maxRecentMemorySamples?: number;
  maxTurnSamples?: number;
}
const phaseTotal = (): PhaseTotal08 => ({ calls: 0, wallMs: 0, userMs: 0, systemMs: 0, cpuMs: 0, maxWallMs: 0 });
const gcBuckets = [.1, .5, 1, 2, 5, 10, 20, 50, 100, 250, 1000, Infinity];
const gcTotal = (): GcTotal08 => ({ count: 0, durationMs: 0, maxPauseMs: 0, byKind: {}, durationHistogram: gcBuckets.map(() => 0) });
let ownerSequence = 0;
const memoryKeys = ['rss', 'heapUsed', 'heapTotal', 'external', 'arrayBuffers'] as const;
const memoryPeak = () => Object.fromEntries(memoryKeys.map(key => [key, 0])) as Record<typeof memoryKeys[number], number>;
const addPhase = (all: Record<string, PhaseTotal08>, metric: AuditPhaseMetric08) => {
  // Bounded label cardinality, including callers that accidentally pass entity IDs.
  const label = all[metric.label] || Object.keys(all).length < 64 ? metric.label : '__other_labels__';
  const total = all[label] ??= phaseTotal(); total.calls++;
  for (const key of ['wallMs', 'userMs', 'systemMs', 'cpuMs'] as const) total[key] += metric[key];
  total.maxWallMs = Math.max(total.maxWallMs, metric.wallMs);
};
function counterDifference(current: unknown, prior: unknown, key = ''): unknown {
  if (typeof current === 'number') return key.startsWith('max') || key === 'enabled' ? current : current - (typeof prior === 'number' ? prior : 0);
  if (!current || typeof current !== 'object' || Array.isArray(current)) return current;
  const before = prior && typeof prior === 'object' ? prior as Record<string, unknown> : {};
  return Object.fromEntries(Object.entries(current).map(([name, value]) => [name, counterDifference(value, before[name], name)]));
}
const turnSummary = (turns: readonly AuditPhaseMetric08[], omitted: number) => {
  const wall = turns.map(turn => turn.wallMs).sort((a, b) => a - b);
  return { measuredSamples: turns.length, omittedSamples: omitted, exactForWindow: omitted === 0,
    wallMedianMs: quantile(wall, .5), wallP95Ms: quantile(wall, .95), wallP99Ms: turns.length >= 100 ? quantile(wall, .99) : null,
    wallMaxMs: wall.at(-1) ?? 0, cpuMs: turns.reduce((sum, turn) => sum + turn.cpuMs, 0),
    note: omitted ? 'Quantiles describe only the retained tail. Full turn rows belong in the external JSONL stream.' : 'P99 is not reported with fewer than100 samples; max andp95 are retained.' };
};

/** Tool-only observation. No counters or wall clocks are written to canonical state. */
export class AuditProfiler08 {
  private readonly owner = ++ownerSequence;
  private readonly completed = new WeakSet<AuditPhaseToken08>();
  private simulation?: Simulation;
  private operational?: EngineProfiler07;
  private previousOperational?: ReturnType<EngineProfiler07['readSummary']>;
  private readonly gcObserver: PerformanceObserver;
  private timer?: ReturnType<typeof setInterval>;
  private activePhase = 'idle';
  private readonly options: Required<AuditProfilerOptions08>;
  private phases: Record<string, PhaseTotal08> = {};
  private windowPhases: Record<string, PhaseTotal08> = {};
  private turns: AuditPhaseMetric08[] = [];
  private windowTurns: AuditPhaseMetric08[] = [];
  private droppedTurns = 0;
  private windowDroppedTurns = 0;
  private gc = gcTotal();
  private windowGc = gcTotal();
  private peak = memoryPeak();
  private windowPeak = memoryPeak();
  private recentMemory: AuditMemory08[] = [];
  private omittedMemory = 0;
  private disposed = false;

  constructor(simulation?: Simulation, options: AuditProfilerOptions08 = {}) {
    this.options = { sampleIntervalMs: 1000, maxRecentMemorySamples: 128, maxTurnSamples: 4096, ...options };
    for (const [key, value] of Object.entries(this.options)) if (!Number.isSafeInteger(value) || value < (key === 'sampleIntervalMs' ? 0 : 1)) throw Error(`Invalid profiler option${key}`);
    this.gcObserver = new PerformanceObserver(list => this.acceptGc(list.getEntries()));
    this.gcObserver.observe({ entryTypes: ['gc'] });
    if (simulation) this.attach(simulation);
    if (this.options.sampleIntervalMs) { this.timer = setInterval(() => this.sampleMemory(`periodic:${this.activePhase}`), this.options.sampleIntervalMs); this.timer.unref(); }
    this.sampleMemory('profiler-start');
  }
  attach(simulation: Simulation): void {
    if (this.disposed || this.simulation) throw Error('Detach or dispose the previous operational engine before attaching another');
    this.simulation = simulation; this.operational = new EngineProfiler07(simulation); this.previousOperational = undefined;
  }
  /** Releases both hook ownership and the reference before a readback creates another engine. */
  detachSimulation(): void { this.operational?.detach(); this.operational = undefined; this.simulation = undefined; this.previousOperational = undefined; }
  beginTurn(): AuditPhaseToken08 { return this.beginPhase('engine.advance'); }
  endTurn(token: AuditPhaseToken08): AuditPhaseMetric08 {
    const metric = this.endPhase(token); this.turns.push(metric); this.windowTurns.push(metric);
    if (this.turns.length > this.options.maxTurnSamples) { this.turns.shift(); this.droppedTurns++; }
    if (this.windowTurns.length > this.options.maxTurnSamples) { this.windowTurns.shift(); this.windowDroppedTurns++; }
    return metric;
  }
  beginPhase(label: string): AuditPhaseToken08 {
    if (this.disposed) throw Error('Profiler already disposed');
    if (!label || label.length > 120) throw Error('Invalid phase label');
    this.sampleMemory(`before:${label}`);
    const token = { owner: this.owner, label, at: performance.now(), cpu: process.cpuUsage(), logicalAt: this.simulation?.world.time ?? null, previousPhase: this.activePhase };
    this.activePhase = label; return token;
  }
  endPhase(token: AuditPhaseToken08): AuditPhaseMetric08 {
    if (this.disposed || token.owner !== this.owner || this.completed.has(token)) throw Error('Foreign or already completed phase token');
    const cpu = process.cpuUsage(token.cpu), metric = { label: token.label, logicalStart: token.logicalAt,
      logicalEnd: this.simulation?.world.time ?? null, wallMs: performance.now() - token.at, userMs: cpu.user / 1000,
      systemMs: cpu.system / 1000, cpuMs: (cpu.user + cpu.system) / 1000 };
    this.completed.add(token); this.activePhase = token.previousPhase;
    addPhase(this.phases, metric); addPhase(this.windowPhases, metric); this.sampleMemory(`after:${token.label}`); return metric;
  }
  measure<T>(label: string, operation: () => T): T {
    const token = this.beginPhase(label); try { return operation(); } finally { this.endPhase(token); }
  }
  async measureAsync<T>(label: string, operation: () => Promise<T>): Promise<T> {
    const token = this.beginPhase(label); try { return await operation(); } finally { this.endPhase(token); }
  }
  sampleMemory(label: string): AuditMemory08 {
    const sample = { ...memorySample(), label, logicalAt: this.simulation?.world.time ?? null };
    for (const key of memoryKeys) { this.peak[key] = Math.max(this.peak[key], sample[key]); this.windowPeak[key] = Math.max(this.windowPeak[key], sample[key]); }
    this.recentMemory.push(sample);
    if (this.recentMemory.length > this.options.maxRecentMemorySamples) { this.recentMemory.shift(); this.omittedMemory++; }
    return sample;
  }
  /** Drain low-cost samples regularly to JSONL. Dropped records are explicit, never silently called complete. */
  drainMemorySamples() { const samples = this.recentMemory; this.recentMemory = []; const omittedSamples = this.omittedMemory; this.omittedMemory = 0; return { samples, omittedSamples }; }
  daySummary(day: number, options: { reset?: boolean } = {}) {
    if (!Number.isSafeInteger(day) || day < 0) throw Error('Invalid logical day');
    this.flushGc(); const operational = this.operational?.readSummary();
    const result = { day, logicalAt: this.simulation?.world.time ?? null, phases: structuredClone(this.windowPhases), turns: turnSummary(this.windowTurns, this.windowDroppedTurns),
      memory: { sampledPeak: { ...this.windowPeak }, processLifetimeMaxRssBytes: process.resourceUsage().maxRSS * 1024 }, gc: structuredClone(this.windowGc),
      operationalDelta: operational ? counterDifference(operational, this.previousOperational) : null,
      note: 'Operational cumulative counters are differenced. Fields named max* remain since-attachment/process maxima; nested task/resolver/brain wall times overlap. Per-subsystem CPU is not directly measured.' };
    if (options.reset !== false) {
      this.windowPhases = {}; this.windowTurns = []; this.windowDroppedTurns = 0; this.windowPeak = memoryPeak(); this.windowGc = gcTotal(); this.previousOperational = operational;
    }
    return result;
  }
  summary() {
    this.flushGc(); return { version: 'audit08-profiler-v1', phases: structuredClone(this.phases), turns: turnSummary(this.turns, this.droppedTurns),
      memory: { sampledPeak: { ...this.peak }, processLifetimeMaxRssBytes: process.resourceUsage().maxRSS * 1024, intervalMs: this.options.sampleIntervalMs },
      gc: structuredClone(this.gc), gcDurationBucketUpperBoundsMs: gcBuckets.map(value => Number.isFinite(value) ? value : 'Infinity'),
      operational: this.operational?.readSummary() ?? null,
      limitations: ['CPU phases are exact process.cpuUsage user/system measurements; nested phases overlap and are not additive.',
        'Task/resolver/population costs are overlapping wall time. Exact CPU per subsystem is unavailable; optional V8 self-time requires a separate sampling window.',
        'Periodic samples require the event loop and miss synchronous transient peaks. OS maxRSS is the process lifetime high-watermark, including initialization and prior operations.',
        'GC counts/duration/histograms are bounded aggregates, not an unbounded log. Callbacks can be delivered after the operation that caused them.',
        'The profiler releases its simulation and hook references on detachSimulation/dispose before a later load.',
        'Journal and computational-cache activity must be obtained from the configured runtime/store; no journal writes or CTS activity are invented by this observer.'] };
  }
  dispose(): void {
    if (this.disposed) return; if (this.timer) clearInterval(this.timer); this.flushGc(); this.gcObserver.disconnect(); this.detachSimulation(); this.disposed = true;
  }
  private flushGc() { this.acceptGc(this.gcObserver.takeRecords()); }
  private acceptGc(entries: readonly PerformanceEntry[]) {
    for (const entry of entries) {
      const kind = (entry as PerformanceEntry & { detail?: { kind?: number } }).detail?.kind ?? 0;
      for (const total of [this.gc, this.windowGc]) {
        total.count++; total.durationMs += entry.duration; total.maxPauseMs = Math.max(total.maxPauseMs, entry.duration);
        total.byKind[kind] = (total.byKind[kind] ?? 0) + 1;
        const index = gcBuckets.findIndex(upper => entry.duration <= upper); total.durationHistogram[index] = (total.durationHistogram[index] ?? 0) + 1;
      }
    }
  }
}
