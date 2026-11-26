import { describe, expect, it } from 'vitest';
import { type Position, type WorldCommand } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { KnowledgeView, marketRestockLabel, phase12FoodProductionOpportunity } from '../packages/simulation/src/actions/knowledge';

const marketId = 'work-coast-0001', actorId = 'npc-00001', bystander = 'npc-00002';

function commit(sim: Simulation, ...commands: WorldCommand[]) {
  const resolution = sim.resolver.resolve([{ id: `knowledge-fixture:${sim.world.revision}`,
    source: 'knowledge-fixture', priority: 100, commands }]);
  expect(resolution.rejected).toEqual([]);
}

function move(id: string, to: Position): WorldCommand {
  return { type: 'entity.move', actorId: id, to, reason: 'Controlled knowledge fixture' };
}

describe('Phase 12 knowledge projection', () => {
  it('keeps the advertised default market known without consulting distant stock or changing food work', () => {
    const sim = Simulation.create({ seed: 'requirement-audit-stock', workload: 'phase11', population: 100 });
    try {
      sim.advance(61, { interruptible: false });
      const { world } = sim, shop = world.buildings[marketId]!.position;
      expect(world.life!.jobs[actorId]!.workplaceId).toBe(marketId);
      commit(sim, move(actorId, { ...shop, x: shop.x + 300 }));
      const actor = { ...world.citizens[actorId]!, needs: { hunger: 96, energy: 95, social: 100, safety: 100 } };
      const view = new KnowledgeView(world, actor), context = { minuteOfDay: 481, storm: false, isNight: false };
      const reports = structuredClone(world.society!.actors[actorId]);
      const before = phase12FoodProductionOpportunity(world, actor, context);
      expect(view.knowsMarket(marketId)).toBe(true);
      expect(view.marketHours(marketId)).toEqual({ opensAt: 420, closesAt: 1260 });
      expect(view.marketOffer(marketId, 'bread')).toBeUndefined();
      expect(view.restockEvidence(marketId, 'bread')).toBe(false);
      const quantity = world.life!.inventories[marketId]!.bread!;
      expect(quantity).toBeGreaterThan(0);
      commit(sim, { type: 'food.transfer', fromId: marketId, toId: 'world', goodId: 'bread', quantity });
      expect(world.society!.actors[actorId]).toEqual(reports);
      expect(view.marketOffer(marketId, 'bread')).toBeUndefined();
      expect(view.restockEvidence(marketId, 'bread')).toBe(false);
      expect(phase12FoodProductionOpportunity(world, actor, context)).toBe(before);
    } finally { sim.dispose(); }
  });

  it('observes nearby stock, ignores unrelated facts and retains only the actor’s actual reports after leaving', () => {
    const sim = Simulation.create({ seed: 'knowledge-path-scope', workload: 'phase11', population: 10 });
    let restored: Simulation | undefined;
    try {
      const { world } = sim, shop = world.buildings[marketId]!.position, far = { ...shop, x: shop.x + 300 };
      commit(sim, move(actorId, shop), move(bystander, far));
      const view = (id: string) => new KnowledgeView(world, world.citizens[id]!);
      const fact = (id: string, label: string): WorldCommand => ({ type: 'social.fact', fact: { id, at: world.time,
        regionId: shop.regionId, entityIds: [marketId], claim: { type: 'incident', subjectId: actorId, label },
        origin: 'observation', importance: 0.5, disclosure: 'public', transmissions: 0 }, witnessIds: [actorId] });
      expect(view(actorId).marketOffer(marketId, 'bread')?.quantity).toBeGreaterThan(0);
      expect(view(bystander).observedFoodAvailable(marketId, 'bread')).toBeUndefined();
      commit(sim, fact('irrelevant-fact', 'conversation-about-weather'));
      commit(sim, move(actorId, far));
      expect(view(actorId).restockEvidence(marketId, 'bread')).toBe(false);
      commit(sim, move(actorId, shop));
      commit(sim, fact('observed-bread-restock', marketRestockLabel(marketId, 'bread')));
      commit(sim, move(actorId, far));
      expect(view(actorId).marketOffer(marketId, 'bread')).toBeUndefined();
      expect(view(actorId).restockEvidence(marketId, 'bread', world.time - 1)).toBe(true);
      expect(view(actorId).restockEvidence(marketId, 'bread', world.time)).toBe(false);
      expect(view(actorId).restockEvidence(marketId, 'cracker')).toBe(false);
      expect(view(bystander).restockEvidence(marketId, 'bread')).toBe(false);
      restored = Simulation.fromSave(sim.snapshot());
      expect(new KnowledgeView(restored.world, restored.world.citizens[actorId]!).restockEvidence(marketId, 'bread')).toBe(true);
    } finally { sim.dispose(); restored?.dispose(); }
  });
});
