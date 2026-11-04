import { Session } from 'node:inspector';
import type { CommandProposal, Resolution, WorldEventMap } from '@blackwater/core';
import type { Simulation } from '@blackwater/simulation';

export interface ProfileCost07 { calls: number; wallMs: number; cpuMs: number; maxWallMs: number }
export interface ResolverCost07 { calls: number; inclusiveWallMs: number; nestedWallMs: number; exclusiveWallMs: number; maxWallMs: number; proposals: number; accepted: number; rejected: number; commands: Record<string, number> }
const cost = (): ProfileCost07 => ({ calls: 0, wallMs: 0, cpuMs: 0, maxWallMs: 0 });
const resolverCost = (): ResolverCost07 => ({ calls: 0, inclusiveWallMs: 0, nestedWallMs: 0, exclusiveWallMs: 0, maxWallMs: 0, proposals: 0, accepted: 0, rejected: 0, commands: {} });

/** Operational instrumentation only: no hooks, counters or clocks enter the save. */
export class EngineProfiler07 {
  private readonly phases: Record<string, ProfileCost07> = {};
  private readonly resolverCosts: Record<string, ResolverCost07> = {};
  private readonly events: Record<string, number> = {};
  private readonly operationCounts: Record<string, number> = {};
  private readonly stack: { childMs: number }[] = [];
  private readonly restore: (() => void)[] = [];
  private readonly schedulerInitial: Simulation['scheduler']['metrics'];
  private readonly oldPopulationProfiling: boolean;
  private detached = false;
  constructor(readonly simulation: Simulation) {
    this.schedulerInitial = structuredClone(simulation.scheduler.metrics);
    this.oldPopulationProfiling = simulation.population.profiling.enabled;
    simulation.population.profiling.enabled = true;
    this.countMethod(simulation.population, 'contextFor', 'population.regionalContextBuilds');
    this.countMethod(simulation.population, 'foodProductionOpportunity', 'population.foodProductionQueries');
    for (const brain of ['individual', 'collective', 'simple']) {
      const engine: unknown = Reflect.get(simulation.population, brain);
      if (engine && typeof engine === 'object') this.countMethod(engine, 'decide', `population.${brain}.decisions`);
    }
    const profiler = this, resolver = simulation.resolver, originalResolve = resolver.resolve;
    const resolve = function(this: typeof resolver, proposals: readonly CommandProposal[]): Resolution {
      const source = proposals.length && proposals.every(proposal => proposal.source === proposals[0]!.source) ? proposals[0]!.source : 'mixed';
      const record = profiler.resolverCosts[source] ??= resolverCost();
      record.calls++; record.proposals += proposals.length;
      for (const proposal of proposals) for (const command of proposal.commands) record.commands[command.type] = (record.commands[command.type] ?? 0) + 1;
      const frame = { childMs: 0 }, started = performance.now(); profiler.stack.push(frame);
      try {
        const result = originalResolve.call(this, proposals);
        record.accepted += result.accepted.length; record.rejected += result.rejected.length;
        return result;
      } finally {
        const elapsed = performance.now() - started; profiler.stack.pop();
        const parent = profiler.stack.at(-1); if (parent) parent.childMs += elapsed;
        record.inclusiveWallMs += elapsed; record.nestedWallMs += frame.childMs; record.exclusiveWallMs += Math.max(0, elapsed - frame.childMs); record.maxWallMs = Math.max(record.maxWallMs, elapsed);
      }
    };
    resolver.resolve = resolve;
    this.restore.push(() => { if (resolver.resolve === resolve) resolver.resolve = originalResolve; });
    const bus = simulation.bus, originalEmit = bus.emit;
    const emit = function<K extends keyof WorldEventMap>(this: typeof bus, type: K, payload: WorldEventMap[K]): void {
      profiler.events[type] = (profiler.events[type] ?? 0) + 1;
      originalEmit.call(this, type, payload);
    };
    bus.emit = emit;
    this.restore.push(() => { if (bus.emit === emit) bus.emit = originalEmit; });
  }
  measure<T>(label: string, operation: () => T): T {
    const at = performance.now(), cpu = process.cpuUsage();
    try { return operation(); } finally { this.record(label, at, cpu); }
  }
  async measureAsync<T>(label: string, operation: () => Promise<T>): Promise<T> {
    const at = performance.now(), cpu = process.cpuUsage();
    try { return await operation(); } finally { this.record(label, at, cpu); }
  }
  measureAdvance(minutes: number) { return this.measure('engine.advance', () => this.simulation.advance(minutes, { interruptible: false })); }
  readSummary() {
    const current = this.simulation.scheduler.metrics, byKind: Record<string, unknown> = {};
    for (const [kind, value] of Object.entries(current.byKind)) {
      const previous = this.schedulerInitial.byKind[kind];
      byKind[kind] = Object.fromEntries(Object.entries(value).map(([key, number]) => [key, key.startsWith('max') ? number : number - Number(previous?.[key as keyof typeof previous] ?? 0)]));
    }
    return structuredClone({ phases: this.phases, operationCounts: this.operationCounts, resolver: this.resolverCosts, events: this.events, population: this.simulation.population.profiling.snapshot('__profile_no_actor__'),
      scheduler: { scheduled: current.scheduled - this.schedulerInitial.scheduled, executed: current.executed - this.schedulerInitial.executed, cancelled: current.cancelled - this.schedulerInitial.cancelled, rescheduled: current.rescheduled - this.schedulerInitial.rescheduled, maxQueue: current.maxQueue, byKind },
      caveats: ['Scheduler kind wall costs contain resolver and subscriber work; these categories overlap and must not be added.', 'Resolver costs include synchronous event subscribers. Exclusive costs subtract nested resolver calls, not arbitrary listener computation.', 'Per-phase CPU is process.cpuUsage; per-subsystem CPU is available through separately sampled V8 profiles. Profiling overhead is included.', 'Maximum scheduler costs and maximum queue size are process-lifetime maxima; counts and cumulative wall times are deltas since attachment.', 'Population actor-level profiling is active but actor histories are omitted from this summary.'] });
  }
  detach(): void { if (this.detached) return; this.detached = true; for (const restore of this.restore.reverse()) restore(); this.simulation.population.profiling.enabled = this.oldPopulationProfiling; }
  private countMethod(target: object, methodName: string, label: string): void {
    const original: unknown = Reflect.get(target, methodName); if (typeof original !== 'function') return;
    const profiler = this;
    const wrapped = function(this: unknown, ...parameters: unknown[]) { profiler.operationCounts[label] = (profiler.operationCounts[label] ?? 0) + 1; return Reflect.apply(original, this, parameters); };
    Reflect.set(target, methodName, wrapped);
    this.restore.push(() => { if (Reflect.get(target, methodName) === wrapped) Reflect.set(target, methodName, original); });
  }
  private record(label: string, at: number, startedCpu: NodeJS.CpuUsage): void {
    const elapsed = performance.now() - at, cpu = process.cpuUsage(startedCpu), value = this.phases[label] ??= cost();
    value.calls++; value.wallMs += elapsed; value.cpuMs += (cpu.user + cpu.system) / 1000; value.maxWallMs = Math.max(value.maxWallMs, elapsed);
  }
}

export interface CpuProfile07 { nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number; columnNumber: number }; children?: number[]; hitCount?: number }[]; startTime: number; endTime: number; samples?: number[]; timeDeltas?: number[] }
/** V8 sampling is optional and does not replace process CPU accounting. */
export async function startCpuSampling07(intervalMicros = 1000): Promise<() => Promise<CpuProfile07>> {
  const session = new Session(); session.connect();
  const post = (method: string, parameters: object = {}) => new Promise<Record<string, unknown>>((resolve, reject) => session.post(method, parameters, (error, result) => error ? reject(error) : resolve(result as Record<string, unknown>)));
  try { await post('Profiler.enable'); await post('Profiler.setSamplingInterval', { interval: intervalMicros }); await post('Profiler.start'); }
  catch (error) { session.disconnect(); throw error; }
  return async () => { try { const result = await post('Profiler.stop'); return result.profile as CpuProfile07; } finally { session.disconnect(); } };
}
export function summarizeCpuProfile07(profile: CpuProfile07) {
  const nodes = new Map(profile.nodes.map(node => [node.id, node])), functions = new Map<number, number>(), categories: Record<string, number> = {};
  const classify = (url: string, name: string) => {
    if (name === '(garbage collector)') return 'runtime.gc';
    if (name === '(idle)') return 'runtime.idle';
    if (/\/population\/brains\./.test(url)) return 'population.brains';
    if (/\/population\//.test(url)) return 'population.other';
    if (/\/society\//.test(url)) return 'society.knowledge.relationships';
    if (/\/autonomy\//.test(url)) return 'autonomy.utility.planning';
    if (/\/development\//.test(url)) return 'development.skills.personality';
    if (/\/economy\/|\/economics\//.test(url)) return 'economy';
    if (/\/industry\//.test(url)) return 'industry';
    if (/\/property\//.test(url)) return 'property.housing.construction';
    if (/\/mobility\//.test(url)) return 'transport.persons.localcargo';
    if (/\/transport\//.test(url)) return 'transport.external';
    if (/\/demography\//.test(url)) return 'demography';
    if (/\/environment\//.test(url)) return 'environment';
    if (/\/ecology\//.test(url)) return 'ecology';
    if (/\/storage\/.*journal/.test(url)) return 'persistence.journal';
    if (/\/storage\//.test(url)) return 'persistence.checkpoints.history';
    if (/\/computational-cache\/|\/causal\//.test(url)) return 'computational.caches.cts';
    if (/validation\.|\/persistence\./.test(url)) return 'validation';
    if (/\/resolver\.|\/life-resolver\.|\/extension-draft\./.test(url)) return 'resolver';
    if (/\/scheduler\./.test(url)) return 'scheduler';
    if (/\/events\./.test(url)) return 'events';
    if (/\/context\//.test(url)) return 'indices.context';
    if (/\/rng\./.test(url)) return 'rng';
    if (/\/tools\/|\/tests\//.test(url)) return 'harness';
    if (!url || /^(node:|internal\/)/.test(url)) return 'runtime.other';
    return 'engine.other';
  };
  for (const [index, id] of (profile.samples ?? []).entries()) {
    const ms = (profile.timeDeltas?.[index] ?? 0) / 1000, node = nodes.get(id); if (!node) continue;
    functions.set(id, (functions.get(id) ?? 0) + ms);
    const category = classify(node.callFrame.url, node.callFrame.functionName); categories[category] = (categories[category] ?? 0) + ms;
  }
  const top = [...functions].map(([id, sampledTimeMs]) => ({ ...nodes.get(id)!.callFrame, sampledTimeMs })).sort((a, b) => b.sampledTimeMs - a.sampledTimeMs).slice(0, 60);
  return { sampledDurationMs: (profile.endTime - profile.startTime) / 1000, sampleCount: profile.samples?.length ?? 0, categories, top,
    note: 'Self-time attribution from V8 timeDeltas is a statistical wall-time sample, not exact CPU allocation. Builtins/native work can appear on the nearest JS frame; GC/idle are separate. Use process CPU accounting for total CPU.' };
}
