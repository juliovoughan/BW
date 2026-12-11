import type { Tick, WorldState } from '../model';
import { ADULT_AGE_MINUTES, MINUTES_PER_YEAR_X10, type LifeCycleState } from './model';

/** Whole years lived at `now`; the single age rule of the life cycle. */
export function ageYears(bornAt: Tick, now: Tick): number {
  return Math.floor((now - bornAt) * 10 / MINUTES_PER_YEAR_X10);
}
export function adultAt(bornAt: Tick): Tick { return bornAt + ADULT_AGE_MINUTES; }
export function bornPersonId(sequence: number): string { return `npc-born-${String(sequence).padStart(12, '0')}`; }
export function birthId(sequence: number): string { return `birth:${sequence}`; }

const housingIndex = new WeakMap<LifeCycleState, Map<string, number>>();
/**
 * Places held in a home by the life cycle: dependents not yet adult plus pending births.
 * Zero when the life cycle is disabled, so legacy capacity arithmetic is unchanged.
 */
export function lifeCycleHousing(state: LifeCycleState | undefined, homeId: string): number {
  if (!state) return 0;
  // Only committed states are cached: they are replaced, never mutated (copy-on-write).
  if (isStaged(state)) return buildHousing(state).get(homeId) ?? 0;
  let index = housingIndex.get(state);
  if (!index) { index = buildHousing(state); housingIndex.set(state, index); }
  return index.get(homeId) ?? 0;
}
function buildHousing(state: LifeCycleState): Map<string, number> {
  const index = new Map<string, number>();
  for (const d of Object.values(state.dependents)) if (d.status === 'dependent') index.set(d.homeId, (index.get(d.homeId) ?? 0) + 1);
  for (const b of Object.values(state.births)) if (b.status === 'pending') index.set(b.homeId, (index.get(b.homeId) ?? 0) + 1);
  return index;
}

const guardianIndex = new WeakMap<LifeCycleState, Map<string, string[]>>();
/** Active dependents for which `actorId` is currently responsible. */
export function dependentsOf(state: LifeCycleState | undefined, actorId: string): readonly string[] {
  if (!state) return [];
  if (isStaged(state)) return buildGuardians(state).get(actorId) ?? [];
  let index = guardianIndex.get(state);
  if (!index) { index = buildGuardians(state); guardianIndex.set(state, index); }
  return index.get(actorId) ?? [];
}
function buildGuardians(state: LifeCycleState): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const d of Object.values(state.dependents).sort((a, b) => a.id < b.id ? -1 : 1)) if (d.status === 'dependent') for (const g of d.guardianIds) index.set(g, [...index.get(g) ?? [], d.id]);
  return index;
}

/** Transaction copies are registered here while they can still change. */
const stagedStates = new WeakSet<LifeCycleState>();
export function markStagedLifeCycle(state: LifeCycleState): void { stagedStates.add(state); }
export function markCommittedLifeCycle(state: LifeCycleState): void { stagedStates.delete(state); }
function isStaged(state: LifeCycleState): boolean { return stagedStates.has(state); }

/** Earliest pending life-cycle instant (birth due or adult transition), if any. */
export function nextLifeCycleDue(state: LifeCycleState | undefined): Tick | undefined {
  if (!state) return undefined;
  let next: number | undefined;
  for (const b of Object.values(state.births)) if (b.status === 'pending' && (next === undefined || b.dueAt < next)) next = b.dueAt;
  for (const d of Object.values(state.dependents)) if (d.status === 'dependent' && (next === undefined || d.adultAt < next)) next = d.adultAt;
  return next;
}

/** Commands that add or remove urban members; runtime indexes treat both like migration. */
export function changesUrbanMembership(command: string): boolean {
  return command.startsWith('demography.') || command === 'lifecycle.adult';
}

/**
 * Deterministic order for engines that cache member lists at construction: authored or
 * generated citizens first, then late joiners in the order their proposals committed.
 * Old records without a revision retain the historical minute, kind and ID order.
 * Without a life cycle this reduces to the historical admissions-last order.
 */
export function memberOrder(world: WorldState): (a: string, b: string) => number {
  const lex = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
  const admissions = world.demography?.admissions;
  const life = world.lifeCycle;
  if (!life) return (a, b) => Number(!!admissions?.[a]) - Number(!!admissions?.[b]) || lex(a, b);
  // An unstamped join at the same minute predates any join recorded after upgrade.
  const key = (id: string): [group: number, at: number, revision: number, legacyKind: number] => {
    const adult = life.dependents[id];
    if (adult?.status === 'adult') return [1, adult.becameAdultAt!, adult.memberRevision ?? -1, 0];
    const admission = admissions?.[id];
    if (admission) return [1, admission.admittedAt, admission.memberRevision ?? -1, admission.memberRevision === undefined ? 1 : 0];
    return [0, 0, -1, 0];
  };
  return (a, b) => {
    const ka = key(a), kb = key(b);
    return ka[0] - kb[0] || ka[1] - kb[1] || ka[2] - kb[2] || ka[3] - kb[3] || lex(a, b);
  };
}
