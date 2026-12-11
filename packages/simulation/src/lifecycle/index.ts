import {
  ADULT_AGE_MINUTES, availableHousingCapacity, initializeLifeCycle, isEligibleGuardian, isUrbanResident, nextLifeCycleDue,
  worldLifeCycleReader, type ConfirmedBirthEvent, type LifeCycleCommand, type LifeResult, type TaskOutcome, type WorldState,
} from '@blackwater/core';
import type { EngineContext } from '../context';
export { initializeLifeCycle };

const TASK_ID = 'lifecycle:due', TASK_KIND = 'lifecycle.due';
/** Runs first at its minute, so no other transaction observes an overdue transition. */
const TASK_PRIORITY = 1000;
const FIRST_NAMES = ['Ari', 'Bea', 'Caio', 'Dara', 'Eli', 'Fia', 'Gil', 'Iris', 'Joa', 'Lia', 'Noa', 'Rui', 'Tia', 'Vera'];

export interface LifeCycleSignals {
  dependents: number; pendingBirths: number; unattended: number;
  /** Dependents strictly past their transition minute: must stay 0 between advances. */
  overdueTransitions: number; overdueBirths: number;
  /** Dependents whose recorded guardians are no longer eligible: must stay 0. */
  invalidGuardians: number;
  /** Adults born or grown here that are not urban residents of their household anymore (informative). */
  adultsElsewhere: number;
}

/**
 * Scheduler adapter: one persisted task at the earliest pending life-cycle minute.
 * Each birth/transition is its own atomic proposal; a resolved item is never retried.
 */
export class LifeCycleEngine {
  private readonly off: (() => void)[] = [];
  private processing = false;
  constructor(private readonly ctx: EngineContext) {}
  install(): void {
    const { world, scheduler, bus } = this.ctx;
    if (!world.lifeCycle || this.off.length) return;
    scheduler.register(TASK_KIND, () => this.due());
    this.arm();
    this.off.push(bus.on('world.changed', event => { if (!this.processing && event.commands.some(c => c.startsWith('lifecycle.'))) this.arm(); }));
  }
  dispose(): void { for (const off of this.off.splice(0)) off(); }
  inspect() { return this.ctx.world.lifeCycle ? structuredClone(this.ctx.world.lifeCycle) : undefined; }

  scheduleBirth(request: { parentIds: string[]; homeId: string; dueAt: number; name?: string }): LifeResult & { birthId?: string } {
    const world = this.ctx.world; if (!world.lifeCycle) return { ok: false, reason: 'The life cycle is not enabled for this world.' };
    const sequence = world.lifeCycle.nextBirthSequence;
    const result = this.commit([{ type: 'lifecycle.schedule-birth', parentIds: request.parentIds, homeId: request.homeId, dueAt: request.dueAt, name: request.name ?? defaultName(world, request.parentIds, `birth:${sequence}`) }]);
    return result.ok ? { ok: true, birthId: `birth:${sequence}` } : result;
  }
  /**
   * Bridge for an external source that confirms a birth now (origin-agnostic). One atomic proposal
   * through the canonical schedule + birth resolver path. Re-delivering the same `eventId`
   * (before or after save/load) returns the existing result and changes nothing; the same ID
   * with different data is refused. Any invalid event is rejected without effects.
   */
  confirmBirth(event: ConfirmedBirthEvent): LifeResult & { birthId?: string; childId?: string; duplicate?: boolean } {
    const world = this.ctx.world, state = world.lifeCycle; if (!state) return { ok: false, reason: 'The life cycle is not enabled for this world.' };
    const existing = typeof event?.eventId === 'string' ? Object.values(state.births).find(b => b.sourceEventId === event.eventId) : undefined;
    if (existing) {
      const same = existing.homeId === event.homeId && Array.isArray(event.parentIds) && [...event.parentIds].sort().join('|') === existing.parentIds.join('|') && (event.name === undefined || event.name.trim() === existing.name);
      return same ? { ok: true, duplicate: true, birthId: existing.id, childId: existing.childId! } : { ok: false, reason: 'Birth event ID already applied with different data' };
    }
    const id = `birth:${state.nextBirthSequence}`;
    const result = this.commit([
      { type: 'lifecycle.schedule-birth', eventId: event?.eventId, parentIds: event?.parentIds, homeId: event?.homeId, dueAt: world.time, name: event?.name ?? defaultName(world, Array.isArray(event?.parentIds) ? event.parentIds : [], id) },
      { type: 'lifecycle.birth', birthId: id },
    ]);
    return result.ok ? { ok: true, birthId: id, childId: world.lifeCycle!.births[id]!.childId! } : result;
  }
  cancelBirth(birthId: string, cause: string): LifeResult { return this.commit([{ type: 'lifecycle.cancel-birth', birthId, cause }]); }
  /** Scenario fixture only: places an existing minor in a household under its adults. */
  seedDependent(request: { name: string; bornAt: number; homeId: string; parentIds: string[] }): LifeResult & { actorId?: string } {
    const world = this.ctx.world; if (!world.lifeCycle) return { ok: false, reason: 'The life cycle is not enabled for this world.' };
    const before = new Set(Object.keys(world.lifeCycle.dependents));
    const result = this.commit([{ type: 'lifecycle.seed-dependent', ...request }]);
    return result.ok ? { ok: true, actorId: Object.keys(world.lifeCycle.dependents).find(id => !before.has(id))! } : result;
  }
  signals(): LifeCycleSignals {
    const world = this.ctx.world, state = world.lifeCycle, read = worldLifeCycleReader(world);
    const s: LifeCycleSignals = { dependents: 0, pendingBirths: 0, unattended: 0, overdueTransitions: 0, overdueBirths: 0, invalidGuardians: 0, adultsElsewhere: 0 };
    if (!state) return s;
    for (const b of Object.values(state.births)) if (b.status === 'pending') { s.pendingBirths++; if (b.dueAt < world.time) s.overdueBirths++; }
    for (const d of Object.values(state.dependents)) {
      if (d.status === 'adult') { const c = world.citizens[d.id]; if (!c?.alive || !isUrbanResident(world, d.id) || c.homeId !== d.homeId) s.adultsElsewhere++; continue; }
      s.dependents++; if (!d.guardianIds.length) s.unattended++; if (d.adultAt < world.time) s.overdueTransitions++;
      for (const g of d.guardianIds) if (!isEligibleGuardian(read, g, d.homeId)) s.invalidGuardians++;
    }
    return s;
  }
  private arm(): void {
    const { world, scheduler } = this.ctx, next = nextLifeCycleDue(world.lifeCycle); if (next === undefined) return;
    const at = Math.max(world.time, next), task = scheduler.getTask(TASK_ID);
    if (!task) scheduler.schedule({ id: TASK_ID, kind: TASK_KIND, dueAt: at, priority: TASK_PRIORITY });
    else if (task.dueAt > at) scheduler.reschedule(TASK_ID, at);
  }
  private due(): TaskOutcome | void {
    const world = this.ctx.world;
    this.processing = true;
    try {
      const now = world.time;
      const births = Object.values(world.lifeCycle!.births).filter(b => b.status === 'pending' && b.dueAt <= now).sort((a, b) => a.sequence - b.sequence);
      for (const b of births) this.require(this.commit([{ type: 'lifecycle.birth', birthId: b.id }]));
      const adults = Object.values(world.lifeCycle!.dependents).filter(d => d.status === 'dependent' && d.adultAt <= now).map(d => d.id).sort();
      for (const id of adults) this.require(this.commit([{ type: 'lifecycle.adult', actorId: id }]));
    } finally { this.processing = false; }
    const next = nextLifeCycleDue(world.lifeCycle);
    return next === undefined ? undefined : { nextAt: Math.max(world.time, next) };
  }
  /** A due transition the resolver refuses is corruption or a broken invariant: never skipped silently. */
  private require(result: LifeResult): void { if (!result.ok) throw new Error(`Life-cycle transition rejected: ${result.reason}`); }
  private commit(commands: LifeCycleCommand[]): LifeResult {
    const { world, resolver } = this.ctx, result = resolver.resolve([{ id: `lifecycle:${world.time}:${world.revision}`, source: 'lifecycle', priority: 50, commands }]);
    return result.rejected.length ? { ok: false, reason: result.rejected[0]!.reason } : { ok: true };
  }
}

function defaultName(world: WorldState, parentIds: string[], seed: string): string {
  let h = 0x811c9dc5; for (let i = 0; i < seed.length; i++) { h ^= seed.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  const family = world.citizens[parentIds[0] ?? '']?.name.split(' ').at(-1) ?? 'Bay';
  return `${FIRST_NAMES[h % FIRST_NAMES.length]} ${family}`;
}

export interface LifeCycleScenarioOptions {
  /** Births due inside the window, evenly spread (minutes from now) unless explicit. */
  births?: number; birthOffsets?: number[];
  /** Scenario minors whose 18th birthday falls inside the window. */
  transitions?: number; transitionOffsets?: number[];
  windowMinutes?: number;
}
export interface LifeCycleScenarioResult { births: string[]; dependents: string[]; shortfall: { births: number; transitions: number }; homes: string[] }

/**
 * Deterministic scenario fixture: families near birth and near the adult transition,
 * placed only in homes with real spare capacity and living adult residents (sorted by ID).
 * Placements that do not fit are reported as shortfall, never forced.
 */
export function seedLifeCycleScenario(engine: LifeCycleEngine, world: WorldState, options: LifeCycleScenarioOptions = {}): LifeCycleScenarioResult {
  const window = options.windowMinutes ?? 15 * 1440, now = world.time;
  const spread = (n: number) => Array.from({ length: n }, (_, i) => Math.max(1, Math.round(window * (i + 1) / (n + 1))));
  const birthOffsets = options.birthOffsets ?? spread(options.births ?? 0);
  const transitionOffsets = options.transitionOffsets ?? spread(options.transitions ?? 0);
  const read = worldLifeCycleReader(world);
  const adultsOf = (homeId: string) => [...world.buildings[homeId]!.residents].filter(id => isEligibleGuardian(read, id, homeId)).sort();
  const homes = () => Object.values(world.buildings).filter(b => b.kind === 'home' && availableHousingCapacity(world, b.id) > 0 && adultsOf(b.id).length > 0).map(b => b.id).sort();
  const result: LifeCycleScenarioResult = { births: [], dependents: [], shortfall: { births: 0, transitions: 0 }, homes: [] };
  const busy = () => new Set(Object.values(world.lifeCycle!.births).filter(b => b.status === 'pending').flatMap(b => b.parentIds));
  for (const offset of birthOffsets) {
    const taken = busy();
    const home = homes().map(id => ({ id, parents: adultsOf(id).filter(p => !taken.has(p)) })).find(h => h.parents.length > 0);
    const placed = home && engine.scheduleBirth({ parentIds: home.parents.slice(0, 2), homeId: home.id, dueAt: now + offset });
    if (placed?.ok) { result.births.push(placed.birthId!); result.homes.push(home!.id); } else result.shortfall.births++;
  }
  for (const [i, offset] of transitionOffsets.entries()) {
    const home = homes()[0];
    const placed = home === undefined ? undefined : engine.seedDependent({ name: `${FIRST_NAMES[(i + 7) % FIRST_NAMES.length]} ${world.citizens[adultsOf(home)[0]!]!.name.split(' ').at(-1)}`, bornAt: now + offset - ADULT_AGE_MINUTES, homeId: home, parentIds: adultsOf(home).slice(0, 2) });
    if (placed?.ok) { result.dependents.push(placed.actorId!); result.homes.push(home!); } else result.shortfall.transitions++;
  }
  result.homes = [...new Set(result.homes)].sort();
  return result;
}
