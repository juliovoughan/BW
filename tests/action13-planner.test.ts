import { describe, expect, it } from 'vitest';
import { serializeSave, type Citizen, type WorldState } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import {
  currentScheduledAction, nextScheduledActionAt, planScheduledActions, scheduledActionInputs, scheduledActionKey,
} from '../packages/simulation/src/actions/derived-plan';

const ACTOR = 'npc-00003';
const MARKET = 'work-coast-0001';

function employed(startMinute: number, endMinute: number) {
  const sim = Simulation.create({ workload: 'phase13', population: 10, seed: 'phase13-planner-tests' });
  const result = sim.resolver.resolve([{ id: 'planner-test:job', source: 'test', priority: 100, commands: [
    { type: 'job.assign', actorId: ACTOR, contract: { actorId: ACTOR, workplaceId: MARKET, startMinute,
      endMinute, wageCentsPerMinute: 25, experience: 0, roleId: 'entry-service' } },
  ] }]);
  expect(result.rejected).toEqual([]);
  return sim;
}

function planned(world: WorldState, citizen: Citizen, depth: number) {
  const input = scheduledActionInputs(world, citizen, depth);
  if (!input) throw new Error('Expected a resident with a scheduled work commitment');
  return { key: scheduledActionKey(input), requests: planScheduledActions(input) };
}

describe('Phase 13 derived work planning', () => {
  it('admits the same inclusive work windows at all depths, including shifts through midnight', () => {
    const sim = employed(1320, 360);
    try {
      const citizen = sim.world.citizens[ACTOR]!;
      for (const depth of [1, 3, 5]) {
        const cases = [
          { time: 0, shift: [0, 359], next: 1320 },
          { time: 359, shift: [0, 359], next: 1320 },
          { time: 360, shift: undefined, next: 1320 },
          { time: 1319, shift: undefined, next: 1320 },
          { time: 1320, shift: [1320, 1799], next: 2760 },
          { time: 1440, shift: [1320, 1799], next: 2760 },
          { time: 1799, shift: [1320, 1799], next: 2760 },
          { time: 1800, shift: undefined, next: 2760 },
        ];
        for (const { time, shift, next } of cases) {
          const world = { ...sim.world, time };
          const current = currentScheduledAction(planned(world, citizen, depth).requests, time);
          expect(current && [current.earliestStart, current.deadline]).toEqual(shift);
          expect(nextScheduledActionAt(world, citizen)).toBe(next);
        }
      }
    } finally { sim.dispose(); }
  });

  it('amortizes reconstruction across an aligned block without reacting to unrelated actor or world changes', () => {
    const sim = employed(480, 1020);
    try {
      const citizen = sim.world.citizens[ACTOR]!;
      const before = serializeSave(sim.snapshot());
      const original = planned(sim.world, citizen, 3);
      expect(original.requests.map(request => request.earliestStart)).toEqual([480, 1920, 3360]);

      const changed = { ...citizen, needs: { ...citizen.needs, hunger: 95 }, knowledge: ['new-fact'],
        position: { ...citizen.position, x: citizen.position.x + 80 } };
      const otherRevision = { ...sim.world, revision: sim.world.revision + 90, time: 1920 };
      expect(planned(otherRevision, changed, 3)).toEqual(original);
      expect(planned(otherRevision, changed, 1).key).not.toBe(planned(sim.world, citizen, 1).key);
      expect(currentScheduledAction(original.requests, otherRevision.time)).toMatchObject({ earliestStart: 1920, deadline: 2459 });
      expect(planned({ ...otherRevision, time: 4800 }, changed, 3).key).not.toBe(original.key);
      expect(serializeSave(sim.snapshot())).toBe(before);
    } finally { sim.dispose(); }
  });

  it('rebuilds a changed canonical contract and ignores an actor with no eligible contract', () => {
    const sim = employed(480, 1020);
    try {
      const citizen = sim.world.citizens[ACTOR]!;
      const world = sim.world;
      const original = planned(world, citizen, 5);
      const life = world.life!, job = life.jobs[ACTOR]!;
      const rescheduled = { ...world, life: { ...life, jobs: { ...life.jobs, [ACTOR]: { ...job, startMinute: 510, endMinute: 630 } } } };
      const updated = planned(rescheduled, citizen, 5);
      expect(updated.key).not.toBe(original.key);
      expect(updated.requests[0]).toMatchObject({ earliestStart: 510, deadline: 629 });
      expect(nextScheduledActionAt(rescheduled, citizen)).toBe(510);
      expect(scheduledActionInputs(world, { ...citizen, alive: false }, 5)).toBeUndefined();
      const unemployed = { ...world, life: { ...life, jobs: {} } };
      expect(scheduledActionInputs(unemployed, citizen, 5)).toBeUndefined();
      expect(nextScheduledActionAt(unemployed, citizen)).toBeUndefined();
      expect(() => scheduledActionInputs(world, citizen, 6)).toThrow(RangeError);
    } finally { sim.dispose(); }
  });
});
