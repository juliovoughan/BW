import { isUrbanResident, type EventBus, type WorldEventMap, type WorldState } from '@blackwater/core';

interface Entry { regionId: string; homeId: string; employed: number; hunger: number }
interface Aggregate { residents: number; employed: number; hungerSum: number }
/** Rebuildable numeric projections. No copied biographies, goods, accounts or second world state. */
export class UrbanContextIndex {
  private readonly entries = new Map<string, Entry>();
  private readonly regions = new Map<string, Aggregate>();
  private readonly households = new Map<string, Aggregate>();
  private readonly off: () => void;
  constructor(private readonly world: WorldState, bus: EventBus<WorldEventMap>) {
    this.rebuild();
    this.off = bus.on('world.changed', event => {
      for (const id of event.actorIds ?? []) this.refresh(id);
      if (event.commands.includes('citizen.die') && !event.actorIds) this.rebuild();
    });
  }
  dispose(): void { this.off(); this.entries.clear(); this.regions.clear(); this.households.clear(); }
  rebuild(): void { this.entries.clear(); this.regions.clear(); this.households.clear(); for (const id of Object.keys(this.world.citizens)) this.refresh(id); }
  region(id: string) { const a = this.regions.get(id); return { regionId: id, residents: a?.residents ?? 0, employed: a?.employed ?? 0, meanHunger: a?.residents ? a.hungerSum / a.residents : 0 }; }
  household(id: string) { const a = this.households.get(id); return { homeId: id, residents: a?.residents ?? 0, employed: a?.employed ?? 0, meanHunger: a?.residents ? a.hungerSum / a.residents : 0, capacity: this.world.buildings[id]?.capacity ?? 0 }; }
  city() { const n = { residents: 0, employed: 0, hungerSum: 0 }; for (const a of this.regions.values()) { n.residents += a.residents; n.employed += a.employed; n.hungerSum += a.hungerSum; } return { residents: n.residents, employed: n.employed, meanHunger: n.residents ? n.hungerSum / n.residents : 0 }; }
  private change(map: Map<string, Aggregate>, key: string, e: Entry, sign: number): void {
    const a = map.get(key) ?? { residents: 0, employed: 0, hungerSum: 0 }; a.residents += sign; a.employed += sign * e.employed; a.hungerSum += sign * e.hunger;
    if (!a.residents) map.delete(key); else map.set(key,a);
  }
  private refresh(id: string): void {
    const previous = this.entries.get(id); if (previous) { this.change(this.regions,previous.regionId,previous,-1); this.change(this.households,previous.homeId,previous,-1); this.entries.delete(id); }
    const c = this.world.citizens[id]; if (!c?.alive || !isUrbanResident(this.world,id)) return;
    const e = { regionId: c.position.regionId, homeId: c.homeId, employed: Number(!!this.world.life!.jobs[id]), hunger: c.needs.hunger };
    this.entries.set(id,e); this.change(this.regions,e.regionId,e,1); this.change(this.households,e.homeId,e,1);
  }
}
