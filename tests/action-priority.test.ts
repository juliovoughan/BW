import { describe, expect, it } from 'vitest';
import { ACTION_LEVELS, actionLevel, compareActionPriority, isRecoveryActionLevel, serializeSave } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { CollectiveFullBrain, CollectiveSimpleBrain, IndividualBrain, regionalContext } from '../packages/simulation/src/population/brains';

describe('shared gameplay action categories', () => {
  it('preserves all five levels and sorts by level before a utility tie-break', () => {
    const candidates = [
      { kind: 'read', priority: 900 }, { kind: 'conversation', priority: 800 }, { kind: 'seek-advice', priority: 700 },
      { kind: 'work', priority: 600 }, { kind: 'rest', priority: 1 }, { kind: 'eat', priority: 2 },
    ] as const;
    const ordered = candidates.map(candidate => ({ ...candidate, level: actionLevel(candidate.kind) })).sort(compareActionPriority);
    expect(ordered.map(({ kind, level }) => [kind, level])).toEqual([
      ['eat', 5], ['rest', 5], ['work', 4], ['seek-advice', 3], ['conversation', 2], ['read', 1],
    ]);
    expect(actionLevel('travel')).toBe(ACTION_LEVELS.IMPORTANT);
    expect(actionLevel('wash')).toBe(ACTION_LEVELS.VITAL);
    expect(actionLevel('buy-food')).toBe(ACTION_LEVELS.IMPORTANT);
    expect(actionLevel('obtain-meal')).toBe(ACTION_LEVELS.VITAL);
    expect([0, 1, 2, 3, 4, 5, 6, '5', null].filter(isRecoveryActionLevel)).toEqual([4, 5]);
  });

  it('exposes ranked usable object actions without persisting a derived level', () => {
    const base = Simulation.create({ population: 10, seed: 'object-action-levels' });
    try {
      const save = base.snapshot();
      const bench = save.world.life!.objects['object:public:bench']!;
      const bookshelf = save.world.life!.objects['object:public:bookshelf']!;
      const rest = save.world.life!.objectDefinitions[bench.definitionId]!.actions.find(action => action.kind === 'rest')!;
      const read = save.world.life!.objectDefinitions[bookshelf.definitionId]!.actions.find(action => action.kind === 'read')!;
      save.world.life!.objectDefinitions[bench.definitionId]!.actions = [read, rest];
      save.world.player.position = { ...bench.position };
      const simulation = Simulation.fromSave(save);
      try {
        const before = serializeSave(simulation.snapshot());
        const available = simulation.objects.available('player', bench.id);
        expect(available.map(({ kind, level }) => [kind, level])).toEqual([['rest', 5], ['read', 1]]);
        expect(serializeSave(simulation.snapshot())).toBe(before);
      } finally { simulation.dispose(); }
    } finally { base.dispose(); }
  });
});

describe('action levels in Phase 11 routine decisions', () => {
  it('keeps low-need rest and meals ineligible and ranks available work above optional socializing', () => {
    const simulation = Simulation.create({ workload: 'phase11', population: 10, seed: 'routine-action-levels' });
    try {
      const world = simulation.world;
      const focal = world.citizens['npc-00001']!;
      const citizen = { ...focal, workplaceId: 'work-coast-0001', needs: { hunger: 20, energy: 90, social: 0, safety: 100 },
        personality: { ...focal.personality, sociability: 100 } };
      const friend = { ...world.citizens['npc-00002']!, position: { ...focal.position } };
      const context = { ...regionalContext(world, world.regions[focal.position.regionId]!, [friend]), storm: false,
        isWorkTime: true, isNight: false, preparedFriendId: undefined, socialActors: undefined, socialCitizens: undefined };
      const brain = new IndividualBrain();
      expect(brain.decide(citizen, context).kind).toBe('socialize');
      expect(brain.decide(citizen, { ...context, prioritizeActionLevels: true }).kind).toBe('work');
      expect(brain.decide({ ...citizen, needs: { ...citizen.needs, energy: 39 } }, { ...context, prioritizeActionLevels: true }).kind).toBe('rest');
    } finally { simulation.dispose(); }
  });

  it('puts an available vital meal above productive work in all three brains and retains the legacy choice without the flag', () => {
    const simulation = Simulation.create({ workload: 'phase11', population: 10, seed: 'meal-over-work-level' });
    try {
      const world = simulation.world, focal = world.citizens['npc-00001']!;
      const citizen = { ...focal, workplaceId: 'work-coast-0001', needs: { hunger: 96, energy: 90, social: 100, safety: 100 } };
      const context = { ...regionalContext(world, world.regions[focal.position.regionId]!, []), storm: false,
        isWorkTime: true, isNight: false, foodProductionOpportunity: true };
      for (const brain of [new IndividualBrain(), new CollectiveFullBrain(), new CollectiveSimpleBrain()]) {
        expect(brain.decide(citizen, context).kind).toBe('work');
        expect(brain.decide(citizen, { ...context, prioritizeActionLevels: true }).kind).toBe('eat');
        expect(brain.decide(citizen, { ...context, prioritizeActionLevels: true, blockedMeal: true }).kind).toBe('work');
      }
    } finally { simulation.dispose(); }
  });

  it('orders personal goals by their eligible action type before their numerical utility', () => {
    const simulation = Simulation.create({ workload: 'phase11', population: 10, seed: 'personal-goal-action-levels' });
    try {
      const id = 'npc-00003';
      const autonomy = simulation.autonomy!;
      expect(autonomy.assignGoal(id, 'maintain-contact', { id: 'very-high-social-utility', priority: 100 }).ok).toBe(true);
      expect(autonomy.assignGoal(id, 'learn-service', { id: 'low-utility-workplace-visit', priority: 1 }).ok).toBe(true);
      simulation.advance(1, { interruptible: false });
      expect(autonomy.inspect(id)?.lastDecision).toMatchObject({ goalId: 'low-utility-workplace-visit', action: 'visit-workplace' });
    } finally { simulation.dispose(); }
  });
});
