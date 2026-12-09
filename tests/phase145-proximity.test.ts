import { serializeSave, type Position, type WorldCommand } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { expect, it } from 'vitest';

const choices = [
  ['neighbour-greeting', 'introduce'],
  ['found-keepsake', 'listen'],
  ['coastal-warning', 'thank'],
] as const;

const apply = (sim: Simulation, ...commands: WorldCommand[]) => {
  const result = sim.resolver.resolve([{
    id: `phase145-proximity:${sim.world.revision}`, source: 'fixture', priority: 1, commands,
  }]);
  expect(result.rejected).toEqual([]);
};
const move = (actorId: string, to: Position): WorldCommand =>
  ({ type: 'entity.move', actorId, to, reason: 'Directed narrative range fixture' });

function fixture(sim: Simulation, eventId: string, choiceId: string) {
  const { world } = sim;
  const actor = Object.values(world.citizens).find(c => c.alive && c.age >= 18)!;
  const here = { ...actor.position, x: Math.round(actor.position.x), y: Math.round(actor.position.y) };
  const away = Object.values(world.regions).find(r => r.id !== here.regionId)!;
  const occurrenceId = `narrative:${eventId}:${world.time}:${world.nextId}`;
  // Start at the pending-choice boundary, independent of automatic weather and trigger RNG.
  apply(sim, move(actor.id, here), move(world.player.id, here), {
    type: 'narrative.record',
    occurrence: {
      id: occurrenceId, eventId, at: world.time, actorIds: [world.player.id, actor.id],
      textId: 'fixture', text: 'Pending narrative choice', choices: [choiceId, '__skip'], resolved: false,
    },
    cooldownUntil: world.time + 180,
  });
  return { here, away, occurrenceId, player: world.player.id };
}

const create = (deliberateActionQueue: boolean) => Simulation.create({
  workload: 'phase13', ...(deliberateActionQueue ? { deliberateActionQueue: true as const } : {}), seed: 'phase06-endurance-v1', population: 10,
});
const snapshot = (sim: Simulation) => serializeSave(sim.snapshot());

it.each(choices)('rechecks %s at public choice commit, including the 100 m boundary', (eventId, choiceId) => {
  const sim = create(true);
  try {
    const { here, away, occurrenceId, player } = fixture(sim, eventId, choiceId);
    for (const to of [{ ...here, x: here.x + 101 }, { ...here, regionId: away.id }]) {
      apply(sim, move(player, to));
      expect(sim.world.player.position).toEqual(to);
      const before = snapshot(sim);
      const choice = sim.choose(occurrenceId, choiceId);
      expect(choice.ok).toBe(false);
      expect(choice.reason).toContain('100 m');
      // Includes relation, flags, memories, queue receipts, RNG and scheduler.
      expect(snapshot(sim)).toBe(before);
    }
    apply(sim, move(player, { ...here, x: here.x + 100 }));
    const result = sim.choose(occurrenceId, choiceId);
    expect(result.ok, result.reason).toBe(true);
    expect(sim.world.player.actionQueue!.intents.at(-1)).toMatchObject({
      type: 'socialize', source: 'player', purpose: choiceId, state: 'completed',
    });
    const once = snapshot(sim);
    expect(sim.choose(occurrenceId, choiceId).ok).toBe(false);
    expect(snapshot(sim)).toBe(once);
  } finally { sim.dispose(); }
});

it.each(choices)('preserves %s legacy choice behavior outside reach', (eventId, choiceId) => {
  const sim = create(false);
  try {
    const { away, occurrenceId, player } = fixture(sim, eventId, choiceId);
    apply(sim, move(player, away.center));
    const result = sim.choose(occurrenceId, choiceId);
    expect(result.ok, result.reason).toBe(true);
    expect(sim.world.player.actionQueue).toBeUndefined();
  } finally { sim.dispose(); }
});

it('can dismiss the narrative choice from another region', () => {
  const sim = create(true);
  try {
    const { away, occurrenceId, player } = fixture(sim, 'found-keepsake', 'listen');
    apply(sim, move(player, away.center));
    const result = sim.choose(occurrenceId, '__skip');
    expect(result.ok, result.reason).toBe(true);
    expect(sim.world.narrative.occurrences.find(o => o.id === occurrenceId)?.resolved).toBe(true);
    expect(sim.world.narrative.flags['old-marina-note-discussed']).not.toBe(true);
  } finally { sim.dispose(); }
});
