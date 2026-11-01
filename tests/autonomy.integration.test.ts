import { describe, expect, it } from 'vitest';
import { assertWorldIntegrity, getActorSkillLevel, projectDevelopmentMirrors, serializeSave } from '@blackwater/core';
import { createSimulation, Simulation } from '@blackwater/simulation';

function noviceWorld(): { simulation: Simulation; actorId: string; workplaceId: string } {
  const generated = createSimulation({ seed: 'phase04-chain', population: 100 }), save = generated.snapshot(); generated.dispose();
  const workplace = Object.values(save.world.buildings).find(b => b.kind === 'shop' && b.position.regionId === 'coast' && b.employees.length < b.jobs)!;
  const actor = Object.values(save.world.citizens).find(c => c.alive && c.age < 65 && !save.world.life!.jobs[c.id] && c.position.regionId === 'coast')!;
  // A novice is a valid initial condition, rather than fabricated XP during execution.
  const development = save.world.life!.development!.actors[actor.id]!;
  development.skills.service = { id: 'service', xp: 30, learnedAt: save.world.time, lastPracticedAt: save.world.time, lastSettledAt: save.world.time };
  projectDevelopmentMirrors(save.world, development);
  actor.position = { ...workplace.position }; actor.needs = { hunger: 0, energy: 100, social: 50, safety: 100 };
  return { simulation: Simulation.fromSave(save), actorId: actor.id, workplaceId: workplace.id };
}
describe('persistent utility goals and real career actions', () => {
  it('learns from a qualified citizen, practises through real employment, and obtains qualified work across a save', () => {
    const { simulation: s, actorId, workplaceId } = noviceWorld();
    for (const goal of Object.values(s.world.autonomy!.actors[actorId]?.goals ?? {})) if (goal.status === 'active') s.autonomy!.cancel(actorId, goal.id);
    expect(s.autonomy!.assignGoal(actorId, 'career', { id: 'novice-career', targetId: workplaceId }).ok).toBe(true);
    const initialMoney = Object.values(s.world.accounts).reduce((n, a) => n + a.balanceCents, 0);
    s.advance(60, { interruptible: false });
    const resumed = Simulation.fromSave(s.snapshot());
    for (const world of [s, resumed]) {
      world.advance(1440 * 7, { interruptible: false });
      const goal = world.world.autonomy!.actors[actorId]!.goals['novice-career']!;
      expect(goal.status, JSON.stringify(goal)).toBe('completed');
      expect(getActorSkillLevel(world.world, actorId, 'service')).toBeGreaterThanOrEqual(2);
      expect(world.world.life!.jobs[actorId]!.roleId).toBe('qualified-service');
      expect(world.world.society!.actors[actorId]!.knowledge[`training:${workplaceId}:service`]?.source.kind).toBe('person');
      expect(Object.values(world.world.society!.actors[actorId]!.contacts).some(c => c.history.some(h => h.kind === 'career'))).toBe(true);
      expect(world.world.life!.stats.wagesCents).toBeGreaterThan(0);
      expect(Object.values(world.world.accounts).reduce((n, a) => n + a.balanceCents, 0)).toBe(initialMoney);
      expect(world.bus.errors).toEqual([]); assertWorldIntegrity(world.world);
    }
    expect(serializeSave(resumed.snapshot())).toBe(serializeSave(s.snapshot())); s.dispose(); resumed.dispose();
  });

  it('retains suspended plans, rejects duplicate active goals, and archives goals on death without resurrecting routines', () => {
    const { simulation: s, actorId, workplaceId } = noviceWorld();
    for (const goal of Object.values(s.world.autonomy!.actors[actorId]?.goals ?? {})) if (goal.status === 'active') s.autonomy!.cancel(actorId, goal.id);
    expect(s.autonomy!.assignGoal(actorId, 'learn-service', { id: 'training', targetId: workplaceId }).ok).toBe(true);
    expect(s.autonomy!.assignGoal(actorId, 'learn-service', { targetId: workplaceId }).ok).toBe(false);
    s.advance(1, { interruptible: false });
    expect(s.autonomy!.suspend(actorId, 'training').ok).toBe(true);
    const plan = structuredClone(s.world.autonomy!.actors[actorId]!.goals.training!.plan);
    const resumed = Simulation.fromSave(s.snapshot()); resumed.advance(600, { interruptible: false });
    expect(resumed.world.autonomy!.actors[actorId]!.goals.training!.plan).toEqual(plan);
    expect(resumed.autonomy!.resume(actorId, 'training').ok).toBe(true);
    expect(resumed.resolver.resolve([{ id: 'death', source: 'test', priority: 100, commands: [{ type: 'citizen.die', citizenId: actorId, cause: 'Test incident', pendingConsequences: ['unsettled-estate'] }] }]).rejected).toEqual([]);
    resumed.advance(1440, { interruptible: false });
    expect(resumed.world.autonomy!.actors[actorId]!.goals.training!.status).toBe('suspended');
    expect(resumed.autonomy!.resume(actorId, 'training').ok).toBe(false);
    expect(resumed.world.citizens[actorId]!.activity.kind).toBe('idle');
    expect(resumed.world.archives[actorId]!.pendingConsequences).toContain('unsettled-estate');
    assertWorldIntegrity(resumed.world); expect(resumed.bus.errors).toEqual([]); s.dispose(); resumed.dispose();
  });

  it('loads a historical workload unchanged and upgrades only by explicit detached migration', () => {
    const legacy = createSimulation({ seed: 'explicit-upgrade', population: 10, workload: 'phase03' }), input = legacy.snapshot(), before = serializeSave(input);
    const restored = Simulation.fromSave(input), upgraded = Simulation.fromSave(input, { workload: 'phase04' });
    expect(serializeSave(input)).toBe(before); expect(serializeSave(restored.snapshot())).toBe(before);
    expect(upgraded.world.society?.version).toBe(1); expect(upgraded.world.autonomy?.version).toBe(1);
    expect(upgraded.world.transport?.version).toBe(1); expect(upgraded.world.ecology?.version).toBe(1);
    expect(upgraded.world.time).toBe(input.world.time); expect(upgraded.rng.snapshot()).toEqual(input.rng);
    expect(Object.values(upgraded.world.accounts).reduce((n, a) => n + a.balanceCents, 0)).toBe(Object.values(input.world.accounts).reduce((n, a) => n + a.balanceCents, 0));
    expect(() => Simulation.fromSave(upgraded.snapshot(), { workload: 'phase03' })).toThrow(/discard/);
    assertWorldIntegrity(upgraded.world); legacy.dispose(); restored.dispose(); upgraded.dispose();
  });
});
