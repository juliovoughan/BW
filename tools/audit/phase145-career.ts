import assert from 'node:assert/strict';
import { assertWorldIntegrity, getActorSkillLevel, projectDevelopmentMirrors } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';

const seed = 'phase04-chain';
const population = 100;
for (const deliberateActionQueue of [false, true]) {
  const initial = Simulation.create({ workload: 'phase13', ...(deliberateActionQueue ? { deliberateActionQueue: true } : {}), seed, population });
  const save = initial.snapshot();
  initial.dispose();
  const workplace = Object.values(save.world.buildings).find(place => place.kind === 'shop'
    && place.position.regionId === 'coast' && place.employees.length < place.jobs);
  const actor = Object.values(save.world.citizens).find(citizen => citizen.alive && citizen.age < 65
    && !save.world.life!.jobs[citizen.id] && citizen.position.regionId === 'coast');
  assert(workplace && actor);
  const profile = save.world.life!.development!.actors[actor.id]!;
  profile.skills.service = { id: 'service', xp: 30, learnedAt: save.world.time,
    lastPracticedAt: save.world.time, lastSettledAt: save.world.time };
  projectDevelopmentMirrors(save.world, profile);
  actor.position = { ...workplace.position };
  actor.needs = { hunger: 0, energy: 100, social: 50, safety: 100 };
  const sim = Simulation.fromSave(save);
  const id = 'novice-career';
  try {
    for (const goal of Object.values(sim.world.autonomy!.actors[actor.id]?.goals ?? {})) {
      if (goal.status === 'active') assert(sim.autonomy!.cancel(actor.id, goal.id).ok);
    }
    assert(sim.autonomy!.assignGoal(actor.id, 'career', { id, targetId: workplace.id }).ok);
    const effects: { at: number; source: string; commands: readonly string[] }[] = [];
    sim.bus.on('world.changed', evt => {
      if (evt.actorIds?.includes(actor.id) && evt.commands.some(cmd => ['job.assign', 'social.advice', 'social.discover-job'].includes(cmd))) {
        effects.push({ at: sim.world.time, source: evt.source, commands: evt.commands });
      }
    });
    const decisions = new Map<number, string>();
    for (let day = 1; day <= 7; day++) {
      for (let hour = 0; hour < 24; hour++) {
        sim.advance(60, { interruptible: false });
        const last = sim.world.autonomy!.actors[actor.id]!.lastDecision;
        if (last?.goalId === id) decisions.set(last.at, last.outcome);
      }
      assertWorldIntegrity(sim.world);
      assert.deepEqual(sim.bus.errors, []);
      const state = sim.world.autonomy!.actors[actor.id]!;
      const goal = state.goals[id]!;
      console.log(JSON.stringify({ day, time: sim.world.time, seed, population, deliberateActionQueue,
        actor: actor.id, workplace: workplace.id, status: goal.status, lastDecision: state.lastDecision,
        role: sim.world.life!.jobs[actor.id]?.roleId, service: getActorSkillLevel(sim.world, actor.id, 'service'),
        step: goal.plan[goal.step]?.kind, effects: effects.splice(0), decisions: [...decisions] }));
      decisions.clear();
    }
  } finally { sim.dispose(); }
}
