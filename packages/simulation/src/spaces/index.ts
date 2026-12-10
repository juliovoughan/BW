import { evaluatePassage, worldSpaceReader, type CommandProposal, type SpaceLayout, type SpaceRefusal, type WorldState } from '@blackwater/core';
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
 * Runtime adapter for logical spaces. Every passage is a `space.pass` proposal
 * through the shared StateResolver; refusals are recorded only through
 * `space.refuse`, which the resolver re-validates against the same rule.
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
  /** Same-instant requests resolve in one batch; the resolver's order (priority, then proposal ID) picks the winner. */
  request(requests: readonly SpaceRequest[]): SpaceResult[] {
    const { world, resolver } = this.ctx;
    if (!world.spaces) throw new Error('Logical spaces are not enabled for this world.');
    if (new Set(requests.map(r => r.actorId)).size !== requests.length) throw new Error('One passage request per actor per batch.');
    const id = (r: SpaceRequest) => `space:${world.time}:${world.revision}:${r.actorId}:${r.entranceId}`;
    const proposals: CommandProposal[] = requests.map(r => ({ id: id(r), source: 'spaces', priority: 40, commands: [{ type: 'space.pass', actorId: r.actorId, entranceId: r.entranceId }] }));
    const resolution = resolver.resolve(proposals);
    const accepted = new Set(resolution.accepted), reader = worldSpaceReader(world), refusals: SpaceResult[] = [];
    const results: SpaceResult[] = requests.map((r, index) => {
      if (accepted.has(proposals[index]!.id)) return { ...r, ok: true, spaceId: world.spaces!.occupants[r.actorId] ?? null };
      // Re-evaluate on the committed state with the same rule the resolver applied.
      const passage = evaluatePassage(reader, r.actorId, r.entranceId), spaceId = world.spaces!.occupants[r.actorId] ?? null;
      if (passage.ok) {
        // A later proposal in this batch changed the outcome (e.g. a place was freed after this request).
        // Report the resolver's reason; no counter, because the canonical rule no longer refuses it.
        const message = resolution.rejected.find(x => x.id === proposals[index]!.id)?.reason ?? '';
        const reason = /^Space passage refused: (\w+)$/.exec(message)?.[1] as SpaceRefusal | undefined;
        return { ...r, ok: false, reason: reason ?? 'unknown', spaceId };
      }
      const result: SpaceResult = { ...r, ok: false, reason: passage.reason, spaceId };
      refusals.push(result); return result;
    });
    if (refusals.length) {
      const recorded = resolver.resolve(refusals.map(r => ({ id: `space-refusal:${world.time}:${world.revision}:${r.actorId}`, source: 'spaces', priority: 40,
        commands: [{ type: 'space.refuse', actorId: r.actorId, entranceId: r.entranceId, reason: r.reason! }] })));
      if (recorded.rejected.length) throw new Error(`Space refusal could not be recorded: ${recorded.rejected[0]!.reason}`);
    }
    return results;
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
