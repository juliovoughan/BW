import { describe, expect, it } from 'vitest';
import { assertWorldIntegrity, parseSave, serializeSave, type WorldCommand } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';

describe('portable personal-goal continuity', () => {
  it('assigns a newly discovered workplace in the same portable field order after a restart', () => {
    const live = Simulation.create({ workload: 'phase13', seed: 'personal-goal-action-levels', population: 10 });
    let restored: Simulation | undefined;
    try {
      const workplace = live.world.buildings['work-coast-0001']!;
      const resident = Object.values(live.world.citizens).find(actor => actor.alive && !live.world.life!.jobs[actor.id]
        && !Object.keys(live.world.autonomy!.actors[actor.id]?.goals ?? {}).length)!;
      expect(resident).toBeDefined();
      const goalId = 'career-after-wait';
      const goal = (simulation: Simulation) => simulation.world.autonomy!.actors[resident.id]!.goals[goalId]!;
      const advance = (simulation: Simulation) => simulation.advance(1, { interruptible: false });
      const commit = (simulation: Simulation, ...commands: WorldCommand[]) => {
        const proposalId = `phase14.2-portable-order:${simulation.world.revision}`;
        expect(simulation.resolver.resolve([{ id: proposalId, source: 'test', priority: 100, commands }])).toEqual({ accepted: [proposalId], rejected: [] });
      };
      const now = live.world.time;
      commit(live,
        { type: 'entity.move', actorId: resident.id, to: { ...workplace.position, x: workplace.position.x + 5000 }, reason: 'Wait outside the observation radius' },
        { type: 'citizen.update', citizenId: resident.id, patch: { needs: { hunger: 0, energy: 100, social: 60, safety: 100 },
          activity: { kind: 'idle', startedAt: now, until: now }, nextDecisionAt: now + 720 } },
      );
      expect(live.autonomy!.assignGoal(resident.id, 'career', { id: goalId }).ok).toBe(true);
      advance(live);
      expect(live.autonomy!.inspect(resident.id)?.lastDecision?.outcome).toBe('waiting-opportunity');
      expect(goal(live).targetId).toBeUndefined();
      expect(goal(live).retryAt).toBeGreaterThan(live.world.time);

      const portable = serializeSave(live.snapshot());
      restored = Simulation.fromSave(parseSave(portable));
      expect(serializeSave(restored.snapshot())).toBe(portable);
      for (const simulation of [live, restored]) {
        commit(simulation, { type: 'entity.move', actorId: resident.id, to: workplace.position, reason: 'Discover a previously unknown employer' });
        expect(simulation.autonomy!.resume(resident.id, goalId).ok).toBe(true);
        advance(simulation);
        expect(goal(simulation).targetId).toBeDefined();
        expect(simulation.bus.errors).toEqual([]);
        assertWorldIntegrity(simulation.world);
      }
      expect(goal(restored)).toEqual(goal(live));
      expect(JSON.stringify(goal(restored))).toBe(JSON.stringify(goal(live)));
      expect(serializeSave(restored.snapshot())).toBe(serializeSave(live.snapshot()));
    } finally {
      restored?.dispose();
      live.dispose();
    }
  });
});
