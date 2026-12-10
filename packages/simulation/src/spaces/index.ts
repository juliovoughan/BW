import { evaluateEgress, worldSpaceReader, type CommandProposal, type SpaceLayout, type SpaceRefusal, type WorldState } from '@blackwater/core';
import type { EngineContext } from '../context';

export interface SpaceLayoutOptions {
  /** Defaults to the first market shop by ID (Harbor General Store in generated cities). */
  storeId?: string;
  /** Defaults to the store-region home with most residents (ties by ID). */
  homeId?: string;
  storeCapacity?: number;
  storeroomCapacity?: number;
}
export interface SpaceRequest { actorId: string; entranceId: string }
export interface SpaceResult extends SpaceRequest { ok: boolean; reason?: SpaceRefusal; spaceId: string | null }
export type SpaceExitResult = { ok: true; actorId: string; route: string[] } | { ok: false; actorId: string; reason: SpaceRefusal };

const byId = <T extends { id: string }>(a: T, b: T): number => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** Two representative existing buildings; no new building, map or interior geometry. */
export function defaultSpaceLayout(world: WorldState, options: SpaceLayoutOptions = {}): SpaceLayout {
  const store = options.storeId ? world.buildings[options.storeId]
    : Object.values(world.buildings).filter(b => b.kind === 'shop' && world.life?.markets[b.id]).sort(byId)[0];
  if (!store) throw new Error('Logical spaces need an existing market building.');
  const home = options.homeId ? world.buildings[options.homeId]
    : Object.values(world.buildings).filter(b => b.kind === 'home' && b.residents.length > 0 && b.position.regionId === store.position.regionId)
      .sort((a, b) => b.residents.length - a.residents.length || byId(a, b))[0];
  if (!home || home.kind !== 'home') throw new Error('Logical spaces need an existing home.');
  const floor = `${store.id}#floor`, storeroom = `${store.id}#storeroom`, living = `${home.id}#living`;
  return {
    spaces: [
      { id: floor, buildingId: store.id, name: 'Sala de vendas', capacity: options.storeCapacity ?? 8, access: ['public'] },
      { id: storeroom, buildingId: store.id, name: 'Armazém', capacity: options.storeroomCapacity ?? 2, access: ['worker'] },
      { id: living, buildingId: home.id, name: 'Habitação', capacity: Math.max(1, home.capacity), access: ['resident'] },
    ],
    entrances: [
      { id: `${store.id}>door`, buildingId: store.id, from: null, to: floor, open: true },
      { id: `${store.id}>storeroom`, buildingId: store.id, from: floor, to: storeroom, open: true },
      { id: `${home.id}>door`, buildingId: home.id, from: null, to: living, open: true },
    ],
  };
}

/**
 * Runtime adapter for logical spaces. Every passage is a standalone `space.attempt`
 * proposal through the shared StateResolver, which also counts the refusals it decides.
 */
export class SpaceEngine {
  private readonly off: (() => void)[] = [];
  private readonly exteriorEntrances = new Map<string, string>();
  constructor(private readonly ctx: EngineContext) {}
  install(): void {
    const { world, bus } = this.ctx; if (!world.spaces || this.off.length) return;
    for (const entrance of Object.values(world.spaces.entrances).sort(byId)) if (entrance.from === null && !this.exteriorEntrances.has(entrance.buildingId)) this.exteriorEntrances.set(entrance.buildingId, entrance.id);
    // NPC entry is driven by real journey arrivals at a building with spaces.
    this.off.push(bus.on('world.changed', event => {
      if (event.source === 'spaces' || !event.commands.includes('mobility.arrive') || !event.actorIds?.length) return;
      const requests: SpaceRequest[] = [];
      for (const actorId of event.actorIds) {
        const journey = world.mobility?.journeys[actorId], citizen = world.citizens[actorId];
        if (!citizen || journey?.status !== 'arrived' || journey.arrivedAt !== world.time || !journey.destinationId) continue;
        const entranceId = this.exteriorEntrances.get(journey.destinationId);
        if (entranceId && world.spaces!.occupants[actorId] === undefined) requests.push({ actorId, entranceId });
      }
      if (!requests.length) return;
      const results = this.request(requests);
      // Arriving to work continues into a worker-only room when the rule allows it.
      const inner = results.flatMap(result => {
        if (!result.ok || !result.spaceId || world.mobility?.journeys[result.actorId]?.purpose !== 'work') return [];
        const next = this.innerWorkerEntrance(result.spaceId); return next ? [{ actorId: result.actorId, entranceId: next }] : [];
      });
      if (inner.length) this.request(inner);
    }));
  }
  dispose(): void { for (const off of this.off.splice(0)) off(); }
  private innerWorkerEntrance(spaceId: string): string | undefined {
    const state = this.ctx.world.spaces!;
    return Object.values(state.entrances).sort(byId).find(e => e.from === spaceId && state.spaces[e.to]!.access.includes('worker'))?.id;
  }
  /**
   * Same-instant requests resolve in one batch; the resolver's order (priority, then proposal ID) picks the winner.
   * Each request is a standalone `space.attempt`: the resolver either admits/exits the actor or counts the
   * refusal at that decision point; the reason reported here is the committed receipt in the resolution.
   */
  request(requests: readonly SpaceRequest[]): SpaceResult[] {
    const { world, resolver } = this.ctx;
    if (!world.spaces) throw new Error('Logical spaces are not enabled for this world.');
    if (new Set(requests.map(r => r.actorId)).size !== requests.length) throw new Error('One passage request per actor per batch.');
    const id = (r: SpaceRequest) => `space:${world.time}:${world.revision}:${r.actorId}:${r.entranceId}`;
    const proposals: CommandProposal[] = requests.map(r => ({ id: id(r), source: 'spaces', priority: 40, commands: [{ type: 'space.attempt', actorId: r.actorId, entranceId: r.entranceId }] }));
    // The per-proposal receipt comes back with the resolution itself, so the outcome does not depend on
    // event delivery (nested emits are deferred when this runs inside a bus listener).
    const resolution = resolver.resolve(proposals);
    if (resolution.rejected.length) throw new Error(`Space passage could not be resolved: ${resolution.rejected[0]!.reason}`);
    return requests.map((r, index) => {
      const spaceId = world.spaces!.occupants[r.actorId] ?? null, receipt = resolution.spaceRefusals?.[proposals[index]!.id];
      return receipt ? { ...r, ok: false, reason: receipt.reason, spaceId } : { ...r, ok: true, spaceId };
    });
  }
  /** Explicit egress of a current occupant along the building's deterministic route; see `evaluateEgress`. */
  exit(actorId: string): SpaceExitResult {
    const { world, resolver } = this.ctx;
    if (!world.spaces) throw new Error('Logical spaces are not enabled for this world.');
    // Pre-check with the same rule only to report the route and reason; the resolver re-evaluates and decides.
    const egress = evaluateEgress(worldSpaceReader(world), actorId);
    if (!egress.ok) return { ok: false, actorId, reason: egress.reason };
    const proposalId = `space-exit:${world.time}:${world.revision}:${actorId}`;
    const resolution = resolver.resolve([{ id: proposalId, source: 'spaces', priority: 40, commands: [{ type: 'space.exit', actorId }] }]);
    if (!resolution.accepted.includes(proposalId)) throw new Error(`Space egress could not be resolved: ${resolution.rejected[0]?.reason}`);
    return { ok: true, actorId, route: egress.route };
  }
  setDoor(entranceId: string, open: boolean): { ok: boolean; reason?: string } {
    const { world, resolver } = this.ctx;
    const proposalId = `space-door:${world.time}:${world.revision}:${entranceId}`;
    const resolution = resolver.resolve([{ id: proposalId, source: 'spaces', priority: 40, commands: [{ type: 'space.door', entranceId, open }] }]);
    return resolution.accepted.includes(proposalId) ? { ok: true } : { ok: false, reason: resolution.rejected[0]?.reason };
  }
  /** Derived, rebuildable view: counts per space from the canonical occupant map. */
  occupancy(): Record<string, number> {
    const state = this.ctx.world.spaces; if (!state) return {};
    const counts: Record<string, number> = Object.fromEntries(Object.keys(state.spaces).sort().map(id => [id, 0]));
    for (const spaceId of Object.values(state.occupants)) counts[spaceId]!++;
    return counts;
  }
}
