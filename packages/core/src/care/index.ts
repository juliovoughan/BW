import type { Citizen, WorldState } from '../model';
import { invariant } from '../validation';
import type { CareCommand, CareState, CareStats, Injury } from './model';
export * from './model';

export const CARE = {
  /** Recovery work per severity level, in minutes at the awake rate (8 h, 16 h, 24 h). */
  minutesPerSeverity: 480,
  /** Minutes of progress per logical minute while sleeping; awake is 1. */
  restRate: 2,
  /** A completed clinic service credits this share of the work needed, once. */
  treatmentShare: 0.5,
  healthPerSeverity: 15,
  /** Recovery is settled on this logical grid while any injury is open. */
  tickMinutes: 30,
  retention: 256,
} as const;
const own = <T>(record: Readonly<Record<string, T>>, id: string): T | undefined => Object.hasOwn(record, id) ? record[id] : undefined;
export const initializeCare = (world: WorldState): void => {
  invariant(!world.care, 'Care is already initialized');
  invariant(world.services, 'Care requires timed services (and the logical spaces they need)');
  world.care = { version: 1, injuries: {}, stats: { injured: 0, healed: 0, closed: 0, treated: 0 } };
};
export const openInjury = (world: WorldState, actorId: string): Injury | undefined => {
  if (!world.care) return undefined;
  for (const injury of Object.values(world.care.injuries)) if (injury.actorId === actorId && injury.status === 'open') return injury;
  return undefined;
};
/** An injured actor may not start work, socializing or exploring; they rest, eat or shelter instead. */
export const isIncapacitated = (world: WorldState, actorId: string): boolean => openInjury(world, actorId) !== undefined;
const healthWhileOpen = (i: Injury): number => Math.max(0, i.healthBefore - Math.ceil(i.lostHealth * (i.needMinutes - i.progressMinutes) / i.needMinutes));

export function assertCareIntegrity(world: WorldState): void {
  const state = world.care; if (state === undefined) return;
  invariant(state.version === 1 && world.services && state.injuries && typeof state.injuries === 'object' && state.stats, 'Invalid care state');
  const openBy = new Set<string>(); let open = 0, healed = 0, closed = 0, treated = 0;
  for (const [id, i] of Object.entries(state.injuries)) {
    const serial = Number(id.slice('injury:'.length));
    invariant(i && i.id === id && /^injury:[1-9]\d*$/.test(id) && serial < world.nextId && (Object.hasOwn(world.citizens, i.actorId) || Object.hasOwn(world.archives, i.actorId)), `Invalid injury ${id}`);
    invariant([1, 2, 3].includes(i.severity) && i.needMinutes === i.severity * CARE.minutesPerSeverity && i.lostHealth === i.severity * CARE.healthPerSeverity, `Invalid injury terms ${id}`);
    invariant([i.startedAt, i.healthBefore, i.progressMinutes, i.restedMinutes, i.lastAt].every(v => Number.isSafeInteger(v) && v >= 0)
      && i.healthBefore <= 100 && i.lastAt >= i.startedAt && i.restedMinutes <= i.progressMinutes, `Invalid injury progress ${id}`);
    invariant((i.treatedAt === undefined) === (i.treatedBy === undefined), `Injury ${id} treatment is incomplete`);
    if (i.treatedAt !== undefined) { invariant(Number.isSafeInteger(i.treatedAt) && i.treatedAt >= i.startedAt && typeof i.treatedBy === 'string', `Invalid treatment ${id}`); treated++; }
    if (i.status === 'open') {
      invariant(i.progressMinutes < i.needMinutes && i.endedAt === undefined && !openBy.has(i.actorId), `Open injury ${id} is inconsistent`);
      openBy.add(i.actorId); open++;
    } else {
      invariant(i.status === 'healed' || i.status === 'closed', `Unknown injury status ${id}`);
      invariant(Number.isSafeInteger(i.endedAt) && i.endedAt! >= i.startedAt && (i.status === 'closed' || i.progressMinutes >= i.needMinutes), `Ended injury ${id} is inconsistent`);
      if (i.status === 'healed') healed++; else closed++;
    }
  }
  const s = state.stats;
  invariant(Object.values(s).every(v => Number.isSafeInteger(v) && v >= 0), 'Invalid care statistics');
  // Retention may prune old ended injuries, so the retained ones are only a part of the totals.
  invariant(s.healed >= healed && s.closed >= closed && s.treated >= treated && s.injured === open + s.healed + s.closed && s.treated <= s.injured, 'Care statistics do not match injuries');
}

interface Host {
  world: WorldState;
  /** Staged, editable copy of a living citizen (the player has no health record). */
  citizen(id: string): Citizen | undefined;
  isResident(id: string): boolean;
  id(prefix: string): string;
}

/** Copy-on-write participant in the atomic resolver: injury records and the health they move commit together. */
export class CareDraft {
  private readonly changes = new Map<string, Injury>();
  private stats?: CareStats;
  constructor(private readonly host: Host) {}
  private get state(): CareState { invariant(this.host.world.care, 'Care is not enabled'); return this.host.world.care; }
  private get(id: string): Injury | undefined { return this.changes.get(id) ?? own(this.state.injuries, id); }
  private counters(): CareStats { return this.stats ??= { ...this.state.stats }; }
  private put(i: Injury): void { this.changes.set(i.id, i); }
  private openFor(actorId: string): Injury | undefined {
    for (const i of this.changes.values()) if (i.actorId === actorId && i.status === 'open') return i;
    for (const i of Object.values(this.state.injuries)) if (i.actorId === actorId && i.status === 'open' && !this.changes.has(i.id)) return i;
    return undefined;
  }

  apply(command: CareCommand): void {
    const now = this.host.world.time;
    if (command.type === 'care.injure') {
      invariant([1, 2, 3].includes(command.severity), 'Invalid injury severity');
      const citizen = this.host.citizen(command.actorId);
      invariant(citizen?.alive && this.host.isResident(command.actorId), 'Only a living urban resident can be injured');
      invariant(!this.openFor(command.actorId), 'The actor already has an open injury');
      const id = this.host.id('injury');
      const injury: Injury = { id, actorId: command.actorId, severity: command.severity, startedAt: now, healthBefore: citizen.health,
        lostHealth: command.severity * CARE.healthPerSeverity, needMinutes: command.severity * CARE.minutesPerSeverity,
        progressMinutes: 0, restedMinutes: 0, lastAt: now, status: 'open' };
      citizen.health = healthWhileOpen(injury);
      this.put(injury); this.counters().injured++;
      return;
    }
    invariant(command.type === 'care.settle', 'Unknown care command');
    const injury = this.get(command.injuryId);
    invariant(injury, 'Unknown injury');
    if (injury.status !== 'open' || now <= injury.lastAt) return; // redelivered or already settled: no second credit
    const citizen = this.host.citizen(injury.actorId);
    if (!citizen?.alive) { this.end(injury, 'closed'); return; }
    const minutes = now - injury.lastAt, asleep = citizen.activity.kind === 'sleeping';
    this.credit({ ...injury, lastAt: now }, citizen, minutes * (asleep ? CARE.restRate : 1), asleep ? minutes * CARE.restRate : 0);
  }

  /** Credits recovery work (capped at what is still needed), then heals or updates the health the injury still holds. */
  private credit(base: Injury, citizen: Citizen, work: number, rested: number): void {
    const applied = Math.min(work, base.needMinutes - base.progressMinutes);
    const next: Injury = { ...base, progressMinutes: base.progressMinutes + applied, restedMinutes: base.restedMinutes + Math.min(rested, applied) };
    if (next.progressMinutes >= next.needMinutes) { citizen.health = Math.min(100, Math.max(citizen.health, next.healthBefore)); this.end(next, 'healed'); return; }
    citizen.health = healthWhileOpen(next); this.put(next);
  }
  private end(injury: Injury, status: 'healed' | 'closed'): void {
    this.put({ ...injury, status, endedAt: this.host.world.time });
    this.counters()[status]++;
  }

  /**
   * Called by the resolver in the same transaction that completes a clinic service: the customer's open, not yet
   * treated injury gets the one fixed credit. A booking that is not completed never reaches this.
   */
  treat(customerId: string, bookingId: string): void {
    const injury = this.openFor(customerId);
    if (!injury || injury.treatedAt !== undefined) return;
    const citizen = this.host.citizen(customerId);
    if (!citizen?.alive) return;
    this.credit({ ...injury, treatedAt: this.host.world.time, treatedBy: bookingId }, citizen, Math.ceil(injury.needMinutes * CARE.treatmentShare), 0);
    this.counters().treated++;
  }

  prepare(): void {
    if (this.stats) invariant(Object.values(this.stats).every(v => Number.isSafeInteger(v) && v >= 0), 'Care statistic overflow');
  }
  commit(): void {
    if (!this.changes.size) return;
    const state = this.host.world.care!;
    let ended = false;
    for (const [id, injury] of this.changes) { state.injuries[id] = injury; ended ||= injury.status !== 'open'; }
    if (this.stats) state.stats = this.stats;
    if (!ended) return;
    const done = Object.values(state.injuries).filter(i => i.status !== 'open');
    if (done.length <= CARE.retention) return;
    done.sort((a, b) => a.endedAt! - b.endedAt! || (a.id < b.id ? -1 : 1));
    for (const old of done.slice(0, done.length - CARE.retention)) delete state.injuries[old.id];
  }
}

export function careResources(command: CareCommand, world: WorldState): string[] {
  if (command.type === 'care.injure') return [`care:actor:${command.actorId}`, `citizen:${command.actorId}:health`];
  const injury = world.care && own(world.care.injuries, command.injuryId);
  return [`care:injury:${command.injuryId}`, ...(injury ? [`citizen:${injury.actorId}:health`] : [])];
}
