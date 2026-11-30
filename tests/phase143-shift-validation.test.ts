import { MAX_ACTION_QUEUE } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { describe, expect, it } from 'vitest';

describe.each([3, 5] as const)('Stage 14.3 behavioral depth %s', behavioralDepth => {
  it.each([false, true])('revalidates a changed shift before departure (approach already planned: %s)', approachAlreadyPlanned => {
    const sim = Simulation.create({ workload: 'phase13', population: 10, seed: 'phase06-endurance-v1',
      actionSequence: { behavioralDepth, computationalDepth: 3, cacheMode: 'enabled' } });
    try {
      const { world } = sim;
      const actorId = 'npc-00001';
      sim.advance(15, { interruptible: false });
      const job = world.life!.jobs[actorId]!;
      expect(job).toBeDefined();
      const departureOrigin = { ...world.citizens[actorId]!.position };
      const plannedWork = world.citizens[actorId]!.actionQueue?.intents.find(intent => intent.type === 'work');
      expect(plannedWork).toMatchObject({ state: 'planned', source: 'routine', targetId: job.workplaceId, earliestStart: job.startMinute });
      expect(plannedWork!.createdAt).toBeLessThan(job.startMinute);

      if (approachAlreadyPlanned) {
        sim.advance(job.startMinute - world.time, { interruptible: false });
        expect(world.citizens[actorId]!.actionQueue?.intents).toContainEqual(expect.objectContaining({
          type: 'travel', parentIntentId: plannedWork!.id, state: 'planned',
        }));
        expect(world.mobility!.journeys[actorId]).toBeUndefined();
      }

      const shiftedStart = job.startMinute + 60;
      const change = sim.resolver.resolve([{ id: `stage143-shift:${world.revision}`, source: 'test', priority: 100,
        commands: [{ type: 'job.assign', actorId, contract: { ...job, startMinute: shiftedStart } }] }]);
      expect(change.rejected).toEqual([]);
      sim.advance(job.startMinute + 5 - world.time, { interruptible: false });
      expect(world.life!.jobs[actorId]).toMatchObject({ workplaceId: job.workplaceId, startMinute: shiftedStart });
      expect(world.mobility!.journeys[actorId]).toBeUndefined();
      expect(world.citizens[actorId]!.position).toEqual(departureOrigin);
      expect(world.citizens[actorId]!.activity.kind).not.toBe('working');

      sim.advance(shiftedStart + 15 - world.time, { interruptible: false });
      expect(world.mobility!.journeys[actorId]).toMatchObject({ purpose: 'work', status: 'arrived', destinationId: job.workplaceId });
      expect(world.mobility!.journeys[actorId]!.startedAt).toBeGreaterThanOrEqual(shiftedStart);
      expect(world.citizens[actorId]!.activity).toMatchObject({ kind: 'working', targetId: job.workplaceId });
    } finally { sim.dispose(); }
  });

  it('only lets PNS displace an eligible action when the urgent purchase becomes eligible', () => {
    const sim = Simulation.create({ workload: 'phase13', population: 10, seed: 'phase06-endurance-v1',
      actionSequence: { behavioralDepth, computationalDepth: 3, cacheMode: 'enabled' } });
    try {
      const { world } = sim, actions = sim.actions!, actorId = 'npc-00001';
      const queued = Array.from({ length: MAX_ACTION_QUEUE }, (_, index) => ({
        actorId, type: 'rest' as const, source: 'system' as const, priorityTier: 2 as const,
        utilityScore: index, purpose: `capacity-test-${index}`,
      }));
      expect(actions.requestMany(actorId, queued).map(row => row.outcome)).toEqual(queued.map(() => 'created'));
      const before = structuredClone(world.citizens[actorId]!.actionQueue);
      const purchase = { actorId, type: 'buy-food' as const, source: 'pns' as const, priorityTier: 5 as const,
        utilityScore: 150, targetId: 'work-coast-0001' };

      expect(actions.request({ ...purchase, earliestStart: world.time + 60 })).toEqual({ outcome: 'full' });
      expect(world.citizens[actorId]!.actionQueue).toEqual(before);
      expect(actions.metrics().intentsSuperseded).toBe(0);

      expect(actions.request({ ...purchase, earliestStart: world.time }).outcome).toBe('created');
      const after = world.citizens[actorId]!.actionQueue!.intents;
      expect(after).toHaveLength(MAX_ACTION_QUEUE);
      expect(after.filter(intent => intent.type === 'rest')).toHaveLength(MAX_ACTION_QUEUE - 1);
      expect(actions.metrics().intentsSuperseded).toBe(1);

      const peerId = 'npc-00002';
      const ready = actions.request({ ...purchase, actorId: peerId, priorityTier: 4, utilityScore: 90 });
      expect(ready.outcome).toBe('created');
      expect(actions.request({ ...purchase, actorId: peerId, earliestStart: world.time + 60 })).toEqual({
        outcome: 'deduplicated', intentId: ready.intentId,
      });
      expect(world.citizens[peerId]!.actionQueue?.intents).toContainEqual(expect.objectContaining({
        id: ready.intentId, priorityTier: 4, utilityScore: 90,
      }));
    } finally { sim.dispose(); }
  });
});
