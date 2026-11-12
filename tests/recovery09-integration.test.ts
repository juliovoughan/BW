import { describe, expect, it } from 'vitest';
import { assertWorldIntegrity, parseSave, serializeSave, type ActionFailure, type WorldCommand } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { assertConserved } from '../tools/benchmark/phase05-common';
import { createRecoveryScenario, observeRecoveryCitizen } from '../tools/benchmark/phase09-scenarios';

function commit(simulation: Simulation, commands: WorldCommand[]) {
  const result = simulation.resolver.resolve([{ id: `recovery09-test:${simulation.world.revision}`, source: 'recovery09-integration', priority: 100, commands }]);
  expect(result.rejected).toEqual([]);
  return result;
}
function verify(fixture: ReturnType<typeof createRecoveryScenario>) {
  assertConserved(fixture.simulation.world, fixture.initialTotals);
  assertWorldIntegrity(fixture.simulation.world);
  expect(fixture.simulation.bus.errors).toEqual([]);
}

describe('Phase09 recovery in the complete real urban runtime', () => {
  it('keeps historical saves inactive and enables recovery through a pure explicit upgrade', () => {
    const fixture = createRecoveryScenario({ recovery: false }), legacy = fixture.simulation;
    try {
      const save = legacy.snapshot(), serialized = serializeSave(save), restored = Simulation.fromSave(save), upgraded = Simulation.fromSave(save, { recovery: true });
      try {
        expect(save.world.recovery).toBeUndefined();
        expect(restored.world.recovery).toBeUndefined();
        expect(serializeSave(restored.snapshot())).toBe(serialized);
        expect(upgraded.world.recovery?.version).toBe(1);
        expect(upgraded.world.recovery?.settings.enabled).toBe(true);
        expect(serializeSave(save)).toBe(serialized);
        upgraded.advance(20, { interruptible: false });
        expect(upgraded.world.recovery!.actors[fixture.focalId]!.failures.some(failure => failure.reason === 'INSUFFICIENT_FUNDS')).toBe(true);
        verify({ ...fixture, simulation: upgraded });
      } finally { restored.dispose(); upgraded.dispose(); }
    } finally { legacy.dispose(); }
  });

  it('starts all existing phase06 systems plus recovery for the explicit phase09 workload', () => {
    const simulation = Simulation.create({ seed: 'phase09-workload-contract', population: 10, workload: 'phase09' });
    try {
      expect(simulation.world.industry).toBeDefined(); expect(simulation.world.property).toBeDefined();
      expect(simulation.world.mobility).toBeDefined(); expect(simulation.world.economics).toBeDefined();
      expect(simulation.world.society).toBeDefined(); expect(simulation.world.recovery?.version).toBe(1);
      expect(simulation.world.simulationConfig!.workload).toBe('phase09');
      const resumed = Simulation.fromSave(simulation.snapshot());
      try { expect(serializeSave(resumed.snapshot())).toBe(serializeSave(simulation.snapshot())); }
      finally { resumed.dispose(); }
    } finally { simulation.dispose(); }
  });

  it('requires an actual denied vital meal before creating a bounded immediate and medium-term recovery', () => {
    const fixture = createRecoveryScenario(), { simulation, focalId, marketId } = fixture;
    const observations = observeRecoveryCitizen(simulation, focalId);
    try {
      expect(simulation.world.accounts[simulation.world.citizens[focalId]!.accountId]!.balanceCents).toBe(0);
      expect(simulation.world.life!.jobs[focalId]).toBeUndefined();
      expect(simulation.world.life!.inventories[marketId]!.bread).toBeGreaterThan(0);
      simulation.advance(19, { interruptible: false });
      expect(simulation.world.recovery!.actors[focalId]).toBeUndefined();
      expect(observations.read().completedMealAttempts).toBe(0);
      simulation.advance(1, { interruptible: false });
      expect(observations.read().failedMealAttempts).toBe(1);
      let actor = simulation.world.recovery!.actors[focalId]!;
      expect(actor).toBeDefined();
      expect(actor.failures.some(failure => failure.action === 'eat' && failure.level === 5 && failure.reason === 'INSUFFICIENT_FUNDS' && ['money', 'employment'].includes(failure.blocker))).toBe(true);
      // Failure memory commits with the meal; bounded causal planning runs on
      // the existing scheduler at its following logical boundary.
      simulation.advance(1, { interruptible: false }); actor = simulation.world.recovery!.actors[focalId]!;
      expect(actor.subgoals.some(goal => goal.horizon === 'immediate' && goal.purpose === 'food')).toBe(true);
      expect(actor.subgoals.some(goal => goal.horizon === 'medium' && goal.purpose === 'income' && goal.route?.kind === 'seek-known-job')).toBe(true);
      expect(simulation.world.citizens[focalId]!.needs.hunger).toBeGreaterThan(90);
      expect(actor.failures.length).toBeLessThanOrEqual(simulation.world.recovery!.settings.maxFailures);
      expect(actor.subgoals.length).toBeLessThanOrEqual(simulation.world.recovery!.settings.maxSubgoals);
      expect(actor.recentFailureIds.length).toBeLessThanOrEqual(simulation.world.recovery!.settings.maxReceipts);
      verify(fixture);
    } finally { observations.dispose(); simulation.dispose(); }
  });

  it('reduces repeated impossible meals while retaining real poverty when no initial vacancy exists', () => {
    const conventional = createRecoveryScenario({ scenario: 'no-vacancy', recovery: false });
    const recovery = createRecoveryScenario({ scenario: 'no-vacancy' });
    const before = observeRecoveryCitizen(conventional.simulation, conventional.focalId), after = observeRecoveryCitizen(recovery.simulation, recovery.focalId);
    try {
      conventional.simulation.advance(120, { interruptible: false }); recovery.simulation.advance(120, { interruptible: false });
      expect(before.read().failedMealAttempts).toBeGreaterThan(1);
      expect(after.read().failedMealAttempts).toBeLessThan(before.read().failedMealAttempts);
      const world = recovery.simulation.world, citizen = world.citizens[recovery.focalId]!;
      expect(world.accounts[citizen.accountId]!.balanceCents).toBe(0);
      expect(world.life!.jobs[citizen.id]).toBeUndefined();
      expect(citizen.needs.hunger).toBeGreaterThanOrEqual(95);
      expect(world.recovery!.stats.preventedRetries).toBeGreaterThan(0);
      expect(recovery.simulation.scheduler.pending.filter(task => task.kind.startsWith('recovery.')).length).toBeLessThanOrEqual(Object.keys(world.recovery!.actors).length);
      verify(conventional); verify(recovery);
    } finally { before.dispose(); after.dispose(); conventional.simulation.dispose(); recovery.simulation.dispose(); }
  });

  it('consumes already-owned food through the scheduled meal without manufacturing money or triggering failure recovery', () => {
    const fixture = createRecoveryScenario({ scenario: 'owned-food' }), { simulation, focalId } = fixture;
    const observations = observeRecoveryCitizen(simulation, focalId);
    try {
      const ownedBefore = simulation.world.life!.inventories[focalId]!.bread!;
      expect(ownedBefore).toBeGreaterThan(0);
      simulation.advance(20, { interruptible: false });
      expect(simulation.world.life!.inventories[focalId]!.bread).toBe(ownedBefore - 1);
      expect(simulation.world.accounts[simulation.world.citizens[focalId]!.accountId]!.balanceCents).toBe(0);
      expect(simulation.world.citizens[focalId]!.needs.hunger).toBeLessThan(70);
      expect(observations.read().successfulMeals).toBe(1);
      expect(simulation.world.recovery!.actors[focalId]).toBeUndefined(); verify(fixture);
    } finally { observations.dispose(); simulation.dispose(); }
  });

  it('rejects recovery for user action levels one through three even when the supplied urgency is critical', () => {
    const fixture = createRecoveryScenario(), { simulation, focalId } = fixture;
    try {
      const before = serializeSave(simulation.snapshot()), pending = simulation.scheduler.pending;
      for (const level of [1, 2, 3] as const) {
        const failure: ActionFailure = { id: `low-level:${level}`, actorId: focalId, at: simulation.world.time,
          action: 'eat', level, priority: 'CRITICAL', trueReason: 'INSUFFICIENT_FUNDS', perceivedReason: 'INSUFFICIENT_FUNDS', observableByActor: true };
        expect(simulation.recovery!.recordFailure(failure)).toBe(false);
      }
      expect(serializeSave(simulation.snapshot())).toBe(before);
      expect(simulation.scheduler.pending).toEqual(pending); verify(fixture);
    } finally { simulation.dispose(); }
  });

  it('preserves recovery exactly across inspection, a JSON save/load and divided continuation', () => {
    const fixture = createRecoveryScenario({ scenario: 'no-vacancy' }), direct = fixture.simulation;
    let resumed: Simulation | undefined;
    try {
      direct.advance(20, { interruptible: false });
      const saved = serializeSave(direct.snapshot()), inspected = direct.recovery!.actor(fixture.focalId);
      expect(inspected).toBeDefined(); direct.recovery!.metrics(); direct.recovery!.actor(fixture.focalId);
      expect(serializeSave(direct.snapshot())).toBe(saved);
      resumed = Simulation.fromSave(parseSave(saved));
      expect(serializeSave(resumed.snapshot())).toBe(saved);
      direct.advance(240, { interruptible: false });
      for (const minutes of [1, 19, 40, 60, 120]) resumed.advance(minutes, { interruptible: false });
      expect(serializeSave(resumed.snapshot())).toBe(serializeSave(direct.snapshot()));
      verify(fixture); verify({ ...fixture, simulation: resumed });
    } finally { direct.dispose(); resumed?.dispose(); }
  });

  it('preserves the same canonical recovery through individual, batch and simple brain assignments', () => {
    const fixture = createRecoveryScenario({ scenario: 'no-vacancy' }), { simulation, focalId } = fixture;
    try {
      simulation.advance(20, { interruptible: false });
      const citizen = simulation.world.citizens[focalId]!, original = structuredClone({
        recovery: simulation.world.recovery!.actors[focalId], goals: citizen.goals, memories: citizen.memories,
        social: simulation.world.society!.actors[focalId], development: simulation.world.life!.development!.actors[focalId],
      });
      for (const [distance, brain] of [[1200, 'batch'], [4000, 'simple'], [100, 'individual']] as const) {
        commit(simulation, [{ type: 'entity.move', actorId: simulation.world.player.id,
          to: { x: citizen.position.x + distance, y: citizen.position.y, regionId: citizen.position.regionId }, reason: 'Observer relocation for brain continuity audit' }]);
        simulation.advance(0, { interruptible: false });
        expect(simulation.world.citizens[focalId]!.brain).toBe(brain);
        expect({ recovery: simulation.world.recovery!.actors[focalId], goals: simulation.world.citizens[focalId]!.goals,
          memories: simulation.world.citizens[focalId]!.memories, social: simulation.world.society!.actors[focalId],
          development: simulation.world.life!.development!.actors[focalId] }).toEqual(original);
        expect(Object.values(simulation.world.citizens).filter(actor => actor.origin === 'manual').every(actor => actor.brain === 'individual')).toBe(true);
      }
      verify(fixture);
    } finally { simulation.dispose(); }
  });

  it('does not let a dead actor resume recovery routines or spend resources after an actual death event', () => {
    const fixture = createRecoveryScenario({ scenario: 'no-vacancy' }), { simulation, focalId } = fixture;
    const observations = observeRecoveryCitizen(simulation, focalId);
    try {
      simulation.advance(20, { interruptible: false });
      commit(simulation, [{ type: 'citizen.die', citizenId: focalId, cause: 'Controlled integrity scenario: unrelated pre-existing fatal incident' }]);
      const actor = simulation.world.citizens[focalId]!, before = observations.read(), cash = simulation.world.accounts[actor.accountId]!.balanceCents;
      simulation.advance(360, { interruptible: false });
      expect(simulation.world.citizens[focalId]!.alive).toBe(false);
      expect(simulation.world.citizens[focalId]!.activity.kind).toBe('idle');
      expect(observations.read().completedMealAttempts).toBe(before.completedMealAttempts);
      expect(simulation.world.accounts[actor.accountId]!.balanceCents).toBe(cash); verify(fixture);
    } finally { observations.dispose(); simulation.dispose(); }
  });
});
