import { describe, expect, it } from 'vitest';
import type { ActionIntent, Citizen } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { approachRequest, BUY_FOOD_RANGE_METRES, interactionTarget, planActionApproach, withinInteractionRange } from '../packages/simulation/src/actions/interaction';
import { planPurchase } from '../packages/simulation/src/economy/planning';

const marketId = 'work-coast-0001';

function buyingIntent(actor: Citizen, at: number): ActionIntent {
  return { id: 'counter-intent', actorId: actor.id, type: 'buy-food', source: 'personal-goal',
    targetId: marketId, priorityTier: 5, utilityScore: 120, deadline: at + 10,
    interruptPolicy: 'none', createdAt: at, state: 'planned', attempts: 0 };
}

describe('Phase 12 interaction contracts', () => {
  it('quotes a real approach for a shopper 20 metres away and inherits the parent priority', () => {
    const sim = Simulation.create({ seed: 'audit-autonomy-food-range', workload: 'phase11', population: 10 });
    try {
      const world = sim.world;
      const actor = world.citizens['npc-00003']!;
      const shop = world.buildings[marketId]!;
      const position = { ...shop.position, x: shop.position.x + 20 };
      expect(sim.resolver.resolve([{ id: 'counter-position', priority: 100, source: 'test', commands: [
        { type: 'entity.move', actorId: actor.id, to: position, reason: 'Interaction test position' },
      ] }]).rejected).toEqual([]);
      const visitor = world.citizens[actor.id]!;
      const parent = buyingIntent(visitor, world.time);
      const target = interactionTarget(world, visitor, parent)!;
      expect(target).toMatchObject({ position: shop.position, range: BUY_FOOD_RANGE_METRES, purpose: 'shop' });
      expect(withinInteractionRange(visitor.position, target)).toBe(false);
      expect(planPurchase(world, visitor.id, marketId, 'bread', 1).ok).toBe(false);
      const child = approachRequest(parent, target);
      expect(child).toMatchObject({ type: 'travel', parentIntentId: parent.id, priorityTier: 5,
        utilityScore: parent.utilityScore, deadline: parent.deadline, targetId: marketId, purpose: 'shop' });
      const childTarget = interactionTarget(world, visitor, child)!;
      const travel = planActionApproach(world, visitor, child, childTarget);
      expect(travel.ok).toBe(true);
      expect(travel.journey?.route.distanceMeters).toBe(20);
      expect(world.mobility!.journeys[visitor.id]).toBeUndefined();
      expect(sim.resolver.resolve([{ id: 'counter-journey', priority: 100, source: 'test', commands: travel.commands }]).rejected).toEqual([]);
      expect(world.mobility!.journeys[visitor.id]).toMatchObject({ status: 'in-transit', purpose: 'shop', destinationId: marketId });
    } finally { sim.dispose(); }
  });

  it('requires the same region and applies each contract’s actual range', () => {
    const sim = Simulation.create({ seed: 'action-range-contract', workload: 'phase11', population: 10 });
    try {
      const world = sim.world, actor = world.citizens['npc-00003']!;
      const shop = world.buildings[marketId]!;
      const market = interactionTarget(world, actor, { type: 'buy-food', targetId: shop.id })!;
      expect(withinInteractionRange({ ...shop.position, x: shop.position.x + 4 }, market)).toBe(true);
      expect(withinInteractionRange({ ...shop.position, x: shop.position.x + 4.001 }, market)).toBe(false);
      expect(withinInteractionRange({ ...shop.position, regionId: 'town' }, market)).toBe(false);
      const home = interactionTarget(world, actor, { type: 'rest' })!;
      expect(home).toMatchObject({ destinationId: actor.homeId, range: 4, purpose: 'home' });
      const object = Object.values(world.life!.objects)[0]!;
      const objectTarget = interactionTarget(world, actor, { type: 'use-object', targetId: object.id })!;
      expect(withinInteractionRange({ ...object.position, x: object.position.x + 35 }, objectTarget)).toBe(true);
      expect(withinInteractionRange({ ...object.position, x: object.position.x + 36 }, objectTarget)).toBe(false);
    } finally { sim.dispose(); }
  });

  it('does not use a distant peer’s live location for a social approach', () => {
    const sim = Simulation.create({ seed: 'action-social-contract', workload: 'phase11', population: 10 });
    try {
      const world = sim.world, actor = world.citizens['npc-00003']!, peer = world.citizens['npc-00001']!;
      const distant = { ...actor.position, x: actor.position.x + 300 };
      expect(sim.resolver.resolve([{ id: 'distant-peer', priority: 100, source: 'test', commands: [
        { type: 'entity.move', actorId: peer.id, to: distant, reason: 'Peer outside observation' },
      ] }]).rejected).toEqual([]);
      expect(interactionTarget(world, actor, { type: 'socialize', targetId: peer.id })).toBeUndefined();
      const lastSeen = { ...actor.position, x: actor.position.x + 140 };
      expect(interactionTarget(world, actor, { type: 'socialize', targetId: peer.id, destination: lastSeen })).toMatchObject({
        position: lastSeen, range: world.society!.settings.interactionRadius, purpose: 'social',
      });
    } finally { sim.dispose(); }
  });
});
