import type { Building, Citizen, Player, WorldState } from '../model';
import { invariant } from '../validation';
import { isUrbanResident } from '../demography/selectors';
import { isInTransit } from '../mobility/routes';
import type { EmploymentContract } from '../life-model';
import type { SpaceAccess, SpaceCommand, SpaceDefinition, SpaceEgress, SpaceEntrance, SpacePassage, SpaceRefusal, SpaceRefusalEvent, SpaceRelease, SpaceState, SpaceStats } from './model';
export * from './model';

/** An actor is at a building's entrances when standing within this distance of the building anchor. */
export const SPACE_PRESENCE_METERS = 60;
export const SPACE_REFUSALS: readonly SpaceRefusal[] = ['unknown', 'absent', 'closed', 'access', 'capacity'];
export const SPACE_RELEASES: readonly SpaceRelease[] = ['departure', 'death', 'residency'];
const ACCESS: readonly SpaceAccess[] = ['public', 'resident', 'worker'];

/** Read-only accessors shared by the committed world and a staged transaction. */
export interface SpaceReader {
  readonly world: WorldState;
  entrance(id: string): SpaceEntrance | undefined;
  space(id: string): SpaceDefinition | undefined;
  occupant(actorId: string): string | undefined;
  occupancy(spaceId: string): number;
  actor(id: string): Player | Citizen | undefined;
  travelling(id: string): boolean;
  urbanResident(id: string): boolean;
  /** Home and employment links as seen by the same transaction as the passage. */
  building(id: string): Building | undefined;
  job(actorId: string): EmploymentContract | undefined;
  playerHome(): string | undefined;
}

function countOccupancy(occupants: Readonly<Record<string, string>>, spaceId: string): number {
  let n = 0; for (const value of Object.values(occupants)) if (value === spaceId) n++; return n;
}
const own = <T>(record: Readonly<Record<string, T>>, id: string): T | undefined => Object.hasOwn(record, id) ? record[id] : undefined;

export function worldSpaceReader(world: WorldState): SpaceReader {
  const state = world.spaces;
  return {
    world,
    entrance: id => state ? own(state.entrances, id) : undefined,
    space: id => state ? own(state.spaces, id) : undefined,
    occupant: id => state ? own(state.occupants, id) : undefined,
    occupancy: id => state ? countOccupancy(state.occupants, id) : 0,
    actor: id => id === world.player.id ? world.player : own(world.citizens, id),
    travelling: id => isInTransit(world, id),
    urbanResident: id => isUrbanResident(world, id),
    building: id => own(world.buildings, id),
    job: id => world.life ? own(world.life.jobs, id) : undefined,
    playerHome: () => world.life?.profiles[world.player.id]?.homeId,
  };
}

export function isAtBuilding(actor: Player | Citizen, building: Building, travelling: boolean): boolean {
  return !travelling && actor.position.regionId === building.position.regionId
    && Math.hypot(actor.position.x - building.position.x, actor.position.y - building.position.y) <= SPACE_PRESENCE_METERS;
}

/**
 * Residence and work bonds come from the existing home/employment links; no new identity model.
 * Every link is read through `reader`, so inside the resolver a passage sees the job, workplace
 * and staff list staged earlier in the same proposal (and never a later or rolled-back change).
 */
export function hasSpaceAccess(reader: SpaceReader, space: SpaceDefinition, actorId: string): boolean {
  if (space.access.includes('public')) return true;
  const building = reader.building(space.buildingId)!, player = actorId === reader.world.player.id;
  const actor = reader.actor(actorId), citizen = !player && actor && 'homeId' in actor ? actor : undefined;
  if (space.access.includes('resident')) {
    if (player ? reader.playerHome() === building.id
      : citizen?.homeId === building.id && building.residents.includes(actorId)) return true;
  }
  if (space.access.includes('worker')) {
    if (reader.job(actorId)?.workplaceId === building.id) return true;
    // Employment fallback for citizens without a life contract.
    if (citizen?.workplaceId === building.id && building.employees.includes(actorId)) return true;
  }
  return false;
}

/** The single admission rule used by both runtime pre-checks and the atomic resolver. */
export function evaluatePassage(reader: SpaceReader, actorId: string, entranceId: string): SpacePassage {
  const entrance = reader.entrance(entranceId);
  if (!entrance) return { ok: false, reason: 'unknown' };
  const actor = reader.actor(actorId), building = reader.building(entrance.buildingId);
  if (!actor || !building || ('alive' in actor && !actor.alive) || !reader.urbanResident(actorId)) return { ok: false, reason: 'unknown' };
  if (!isAtBuilding(actor, building, reader.travelling(actorId))) return { ok: false, reason: 'absent' };
  const current = reader.occupant(actorId) ?? null;
  if (current !== null && reader.space(current)?.buildingId !== building.id) return { ok: false, reason: 'absent' };
  let target: string | null;
  if (current === entrance.from) target = entrance.to;
  else if (current === entrance.to) target = entrance.from;
  else return { ok: false, reason: 'absent' };
  // Egress to the exterior is never blocked by a door, rule or capacity.
  if (target === null) return { ok: true, from: current, to: null };
  const space = reader.space(target)!;
  if (!entrance.open) return { ok: false, reason: 'closed' };
  if (!hasSpaceAccess(reader, space, actorId)) return { ok: false, reason: 'access' };
  if (reader.occupancy(target) >= space.capacity) return { ok: false, reason: 'capacity' };
  return { ok: true, from: current, to: target };
}

/**
 * Deterministic egress route from `spaceId` to the building exterior: breadth-first over the
 * building's entrances (each usable in either direction), neighbours in entrance-ID order, so the
 * result is the shortest route with the lexicographically first entrance sequence. Door state and
 * capacity are deliberately not inputs: the route is only ever used to leave, in one step.
 */
export function egressRoute(entrances: Readonly<Record<string, SpaceEntrance>>, buildingId: string, spaceId: string): string[] | undefined {
  const edges = Object.values(entrances).filter(e => e.buildingId === buildingId).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const via = new Map<string, string[]>([[spaceId, []]]), queue = [spaceId];
  for (let i = 0; i < queue.length; i++) {
    const at = queue[i]!, path = via.get(at)!;
    for (const edge of edges) {
      if (edge.to !== at && edge.from !== at) continue;
      const next = edge.to === at ? edge.from : edge.to;
      if (next === null) return [...path, edge.id];
      if (!via.has(next)) { via.set(next, [...path, edge.id]); queue.push(next); }
    }
  }
  return undefined;
}

/**
 * Explicit egress. Only a current occupant, alive, resident and at the building, may leave; the
 * whole route is taken in a single transition to the exterior, so no crossed space is occupied,
 * even transiently, and closed interior doors or full rooms do not trap anyone. Nobody outside
 * can use this to enter: it only ever removes occupancy.
 */
export function evaluateEgress(reader: SpaceReader, actorId: string): SpaceEgress {
  const actor = reader.actor(actorId);
  if (!actor || ('alive' in actor && !actor.alive) || !reader.urbanResident(actorId)) return { ok: false, reason: 'unknown' };
  const current = reader.occupant(actorId), space = current === undefined ? undefined : reader.space(current);
  const building = space && reader.building(space.buildingId);
  if (!space || !building || !isAtBuilding(actor, building, reader.travelling(actorId))) return { ok: false, reason: 'absent' };
  // The entrance graph is fixed by the layout; transactions only toggle `open`, which egress ignores.
  const route = egressRoute(reader.world.spaces!.entrances, building.id, space.id);
  invariant(route, `Space ${space.id} has no egress route`);
  return { ok: true, from: space.id, route };
}

/** Why a current occupant can no longer be inside; undefined means the occupancy is valid. */
export function spaceReleaseReason(reader: SpaceReader, actorId: string): SpaceRelease | undefined {
  const spaceId = reader.occupant(actorId); if (spaceId === undefined) return undefined;
  const actor = reader.actor(actorId), space = reader.space(spaceId);
  if (!actor || ('alive' in actor && !actor.alive)) return 'death';
  if (!reader.urbanResident(actorId)) return 'residency';
  const building = space ? reader.building(space.buildingId) : undefined;
  if (!building || !isAtBuilding(actor, building, reader.travelling(actorId))) return 'departure';
  return undefined;
}

export function emptySpaceStats(): SpaceStats {
  return { admissions: 0, exits: 0, doorChanges: 0,
    refusals: { unknown: 0, absent: 0, closed: 0, access: 0, capacity: 0 },
    releases: { departure: 0, death: 0, residency: 0 } };
}

/**
 * `requireEgress` separates the two domains of the version-1 contract:
 * - new layouts (`initializeSpaces`) must give every space a route to the exterior;
 * - persisted v1 states keep the historical domain of the first 15.0 candidate, which only required
 *   an exterior entrance per building with spaces, so an empty room unreachable from the exterior
 *   still loads unchanged. No route is invented for it; it simply can never be entered.
 */
function validateLayout(world: WorldState, state: SpaceState, requireEgress: boolean): void {
  invariant(world.mobility, 'Logical spaces require the Phase06+ mobility extension');
  const exterior = new Set<string>();
  for (const [id, space] of Object.entries(state.spaces)) {
    invariant(id === space.id && typeof space.name === 'string' && space.name.length > 0, `Invalid space ${id}`);
    invariant(Object.hasOwn(world.buildings, space.buildingId), `Space ${id} references an unknown building`);
    invariant(Number.isSafeInteger(space.capacity) && space.capacity >= 0, `Invalid capacity for space ${id}`);
    invariant(Array.isArray(space.access) && space.access.length > 0 && new Set(space.access).size === space.access.length
      && space.access.every(value => ACCESS.includes(value)), `Invalid access rule for space ${id}`);
  }
  for (const [id, entrance] of Object.entries(state.entrances)) {
    invariant(id === entrance.id && typeof entrance.open === 'boolean', `Invalid entrance ${id}`);
    const to = own(state.spaces, entrance.to);
    invariant(to && to.buildingId === entrance.buildingId, `Entrance ${id} must lead into a space of its building`);
    if (entrance.from === null) exterior.add(entrance.buildingId);
    else {
      const from = own(state.spaces, entrance.from);
      invariant(from && from.buildingId === entrance.buildingId && entrance.from !== entrance.to, `Entrance ${id} must connect two distinct spaces of one building`);
    }
  }
  for (const space of Object.values(state.spaces)) {
    invariant(exterior.has(space.buildingId), `Building ${space.buildingId} has spaces but no exterior entrance`);
    if (requireEgress) invariant(egressRoute(state.entrances, space.buildingId, space.id), `Space ${space.id} has no egress route to the exterior`);
  }
}

export function assertSpaceIntegrity(world: WorldState): void {
  const state = world.spaces; if (!state) return;
  invariant(state.version === 1 && state.spaces && state.entrances && state.occupants && state.stats, 'Unsupported spaces state');
  validateLayout(world, state, false);
  const reader = worldSpaceReader(world), counts = new Map<string, number>(), reachable = new Map<string, boolean>();
  for (const [actorId, spaceId] of Object.entries(state.occupants)) {
    invariant(actorId === world.player.id || Object.hasOwn(world.citizens, actorId), `Unknown space occupant ${actorId}`);
    invariant(Object.hasOwn(state.spaces, spaceId), `Occupant ${actorId} is in an unknown space`);
    // Legacy occupancy decision: passages only ever chain from an exterior entrance, so no v1 runtime
    // could place anyone in a room without a route out. Such occupancy is rejected rather than
    // accepted, which also guarantees `space.exit` always finds a route in any state that loads.
    let routed = reachable.get(spaceId);
    if (routed === undefined) { routed = !!egressRoute(state.entrances, state.spaces[spaceId]!.buildingId, spaceId); reachable.set(spaceId, routed); }
    invariant(routed, `Occupant ${actorId} is in space ${spaceId}, which has no egress route`);
    const ghost = spaceReleaseReason(reader, actorId);
    invariant(ghost === undefined, `Ghost occupancy for ${actorId} (${ghost})`);
    counts.set(spaceId, (counts.get(spaceId) ?? 0) + 1);
  }
  for (const [spaceId, count] of counts) invariant(count <= state.spaces[spaceId]!.capacity, `Space ${spaceId} exceeds its capacity`);
  const { stats } = state;
  const values = [stats.admissions, stats.exits, stats.doorChanges, ...SPACE_REFUSALS.map(k => stats.refusals?.[k]), ...SPACE_RELEASES.map(k => stats.releases?.[k])];
  invariant(values.every(value => Number.isSafeInteger(value) && value! >= 0), 'Invalid space statistics');
}

export interface SpaceLayout { spaces: SpaceDefinition[]; entrances: SpaceEntrance[] }
/** Explicit opt-in. Starts with nobody inside, so no existing actor is relocated. */
export function initializeSpaces(world: WorldState, layout: SpaceLayout): void {
  invariant(!world.spaces, 'Logical spaces are already initialized');
  const state: SpaceState = { version: 1, spaces: {}, entrances: {}, occupants: {}, stats: emptySpaceStats() };
  for (const space of layout.spaces) { invariant(!Object.hasOwn(state.spaces, space.id), `Duplicate space ${space.id}`); state.spaces[space.id] = structuredClone(space); }
  for (const entrance of layout.entrances) { invariant(!Object.hasOwn(state.entrances, entrance.id), `Duplicate entrance ${entrance.id}`); state.entrances[entrance.id] = structuredClone(entrance); }
  validateLayout(world, state, true);
  world.spaces = state;
}

interface Host {
  world: WorldState;
  peekActor(id: string): Player | Citizen | undefined;
  isTravelling(id: string): boolean;
  isUrbanResident(id: string): boolean;
  peekBuilding(id: string): Building | undefined;
  peekJob(actorId: string): EmploymentContract | undefined;
  peekPlayerHome(): string | undefined;
  /** Queues a post-commit event; dropped with the transaction on rollback. */
  refused(event: SpaceRefusalEvent): void;
}
/** Copy-on-write participant in the existing atomic resolver; nothing escapes before commit. */
export class SpaceDraft implements SpaceReader {
  private next?: SpaceState;
  private readonly touched = new Set<string>();
  constructor(private readonly host: Host) {}
  get world(): WorldState { return this.host.world; }
  private get state(): SpaceState { const state = this.next ?? this.host.world.spaces; invariant(state, 'Logical spaces are not enabled'); return state; }
  private edit(): SpaceState {
    const base = this.state;
    return this.next ??= { ...base, entrances: { ...base.entrances }, occupants: { ...base.occupants },
      stats: { ...base.stats, refusals: { ...base.stats.refusals }, releases: { ...base.stats.releases } } };
  }
  entrance(id: string) { return own(this.state.entrances, id); }
  space(id: string) { return own(this.state.spaces, id); }
  occupant(actorId: string) { return own(this.state.occupants, actorId); }
  occupancy(spaceId: string) { return countOccupancy(this.state.occupants, spaceId); }
  actor(id: string) { return this.host.peekActor(id); }
  travelling(id: string) { return this.host.isTravelling(id); }
  urbanResident(id: string) { return this.host.isUrbanResident(id); }
  building(id: string) { return this.host.peekBuilding(id); }
  job(actorId: string) { return this.host.peekJob(actorId); }
  playerHome() { return this.host.peekPlayerHome(); }
  /** Staged location: undefined when this transaction never touched spaces. */
  stagedOccupant(actorId: string): string | null | undefined { return this.next ? own(this.next.occupants, actorId) ?? null : undefined; }
  /** Whole space state as staged by this transaction (doors and occupants); undefined when untouched. */
  stagedState(): SpaceState | undefined { return this.next; }
  private pass(actorId: string, passage: Extract<SpacePassage, { ok: true }>): void {
    const state = this.edit();
    if (passage.to === null) { delete state.occupants[actorId]; state.stats.exits++; }
    else { state.occupants[actorId] = passage.to; state.stats.admissions++; this.touched.add(passage.to); }
  }
  apply(command: SpaceCommand): void {
    switch (command.type) {
      case 'space.pass': {
        const passage = evaluatePassage(this, command.actorId, command.entranceId);
        invariant(passage.ok, `Space passage refused: ${passage.ok ? '' : passage.reason}`);
        this.pass(command.actorId, passage);
        break;
      }
      case 'space.attempt': {
        // The refusal is counted where it is decided; it commits or rolls back with this proposal.
        const passage = evaluatePassage(this, command.actorId, command.entranceId);
        if (passage.ok) { this.pass(command.actorId, passage); break; }
        this.edit().stats.refusals[passage.reason]++;
        this.host.refused({ actorId: command.actorId, entranceId: command.entranceId, reason: passage.reason, at: this.world.time });
        break;
      }
      case 'space.exit': {
        const egress = evaluateEgress(this, command.actorId);
        invariant(egress.ok, `Space egress refused: ${egress.ok ? '' : egress.reason}`);
        const state = this.edit(); delete state.occupants[command.actorId]; state.stats.exits++;
        break;
      }
      case 'space.door': {
        const entrance = this.entrance(command.entranceId);
        invariant(entrance && typeof command.open === 'boolean' && entrance.open !== command.open, 'Unknown entrance or unchanged door');
        const state = this.edit(); state.entrances[entrance.id] = { ...entrance, open: command.open }; state.stats.doorChanges++;
        break;
      }
      case 'space.release': {
        invariant(SPACE_RELEASES.includes(command.reason), 'Unknown space release');
        invariant(spaceReleaseReason(this, command.actorId) === command.reason, 'Space release does not match the occupant state');
        const state = this.edit(); delete state.occupants[command.actorId]; state.stats.releases[command.reason]++;
        break;
      }
      default: invariant(false, `Unknown space command ${(command as { type: string }).type}`);
    }
  }
  prepare(): void {
    if (!this.next) return;
    for (const spaceId of this.touched) invariant(this.occupancy(spaceId) <= this.next.spaces[spaceId]!.capacity, `Space ${spaceId} capacity exceeded`);
    const { stats } = this.next;
    for (const value of [stats.admissions, stats.exits, stats.doorChanges, ...Object.values(stats.refusals), ...Object.values(stats.releases)])
      invariant(Number.isSafeInteger(value) && value >= 0, 'Space statistic overflow');
  }
  commit(): void { if (this.next) this.host.world.spaces = this.next; }
}
export function spaceResources(command: SpaceCommand): string[] {
  switch (command.type) {
    case 'space.pass': case 'space.attempt': case 'space.exit': case 'space.release': return [`space:occupant:${command.actorId}`];
    case 'space.door': return [`space:entrance:${command.entranceId}`];
    default: return [];
  }
}
