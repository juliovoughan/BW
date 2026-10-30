import { describe, expect, it } from 'vitest';
import { EventBus, RandomStreams, StateResolver, WorldScheduler, assertWorldIntegrity, type WorldCommand } from '@blackwater/core';
import { createWorld } from '../world';
import { chooseBrain } from './brains';
import { PopulationEngine } from './engine';

function setup(count = 100, seed = 'population-test') {
  const rng = new RandomStreams(seed);
  const world = createWorld(seed, count, rng);
  const bus = new EventBus();
  const resolver = new StateResolver(world, bus);
  const scheduler = new WorldScheduler(world.time);
  const engine = new PopulationEngine({ world, rng, bus, resolver, scheduler });
  const apply = (commands: WorldCommand[]) => {
    const result = resolver.resolve([{ id: `test:${world.revision}`, source: 'test', priority: 100, commands }]);
    expect(result.rejected).toEqual([]);
  };
  const advance = (minutes: number) => scheduler.advanceTo(world.time + minutes, { onTime: time => { world.time = time; } });
  return { rng, world, bus, resolver, scheduler, engine, apply, advance };
}

describe('persistent population generation', () => {
  it('generates adults with coherent housing, jobs, accounts and reciprocal housemates', () => {
    const { world } = setup(300);
    expect(Object.keys(world.citizens)).toHaveLength(300);
    expect(world.citizens['npc-00001']?.origin).toBe('manual');
    for (const citizen of Object.values(world.citizens)) {
      expect(citizen.age).toBeGreaterThanOrEqual(18);
      expect(world.buildings[citizen.homeId]!.residents).toContain(citizen.id);
      if (citizen.workplaceId) expect(world.buildings[citizen.workplaceId]!.employees).toContain(citizen.id);
      for (const id of Object.keys(citizen.relationships)) expect(world.citizens[id]!.relationships[citizen.id]).toEqual(citizen.relationships[id]);
    }
    expect(() => assertWorldIntegrity(world)).not.toThrow();
  });

  it('uses seed-separated deterministic generation and all three shared brain tiers', () => {
    const a = setup(300, 'same'); const b = setup(300, 'same'); const c = setup(300, 'other');
    expect(a.world).toEqual(b.world);
    expect(a.world.citizens).not.toEqual(c.world.citizens);
    const counts = a.engine.brainCounts();
    expect(counts.individual).toBeGreaterThan(0); expect(counts.batch).toBeGreaterThan(0); expect(counts.simple).toBeGreaterThan(0);
  });
});

describe('brain selection and continuity', () => {
  it('keeps manual citizens and temporarily promoted citizens in the individual brain', () => {
    const { world } = setup(2);
    const manual = world.citizens['npc-00001']!;
    const procedural = { ...world.citizens['npc-00002']!, promotedUntil: world.time + 60 };
    const far = { x: 10000, y: 10000, regionId: 'island' };
    expect(chooseBrain(manual, far, world.time)).toBe('individual');
    expect(chooseBrain(procedural, far, world.time)).toBe('individual');
    expect(chooseBrain(procedural, far, world.time + 61)).toBe('simple');
  });

  it('applies distance hysteresis at both boundaries', () => {
    const { world } = setup(2);
    const base = world.citizens['npc-00002']!;
    const player = { x: 0, y: 0, regionId: 'coast' };
    expect(chooseBrain({ ...base, brain: 'individual', position: { ...player, x: 650 } }, player, world.time)).toBe('individual');
    expect(chooseBrain({ ...base, brain: 'individual', position: { ...player, x: 681 } }, player, world.time)).toBe('batch');
    expect(chooseBrain({ ...base, brain: 'batch', position: { ...player, x: 550 } }, player, world.time)).toBe('batch');
    expect(chooseBrain({ ...base, brain: 'batch', position: { ...player, x: 519 } }, player, world.time)).toBe('individual');
    expect(chooseBrain({ ...base, brain: 'simple', position: { ...player, x: 1950 } }, player, world.time)).toBe('simple');
    expect(chooseBrain({ ...base, brain: 'simple', position: { ...player, x: 1919 } }, player, world.time)).toBe('batch');
    expect(chooseBrain({ ...base, brain: 'batch', position: { ...player, x: 2081 } }, player, world.time)).toBe('simple');
  });

  it('wakes on player movement while preserving ongoing actions, goals and memories', () => {
    const { world, engine, apply, advance, scheduler } = setup(2);
    const id = 'npc-00002';
    apply([{ type: 'citizen.update', citizenId: id, patch: {
      nextDecisionAt: world.time + 90,
      activity: { kind: 'sleeping', startedAt: world.time, until: world.time + 240 },
      memories: [{ id: 'important', at: world.time, kind: 'promise', summary: 'Uma promessa persistente.', importance: 0.9 }],
      goals: [{ id: 'long-term', kind: 'explore', priority: 90 }],
    } }]);
    engine.install(); advance(0);
    const before = structuredClone(world.citizens[id]!);
    apply([{ type: 'entity.move', actorId: world.player.id, to: { x: 5700, y: 500, regionId: 'island' }, reason: 'test' }]);
    expect(scheduler.pending.find(task => task.kind === 'population.cohort')!.dueAt).toBe(world.time);
    advance(0);
    const after = world.citizens[id]!;
    expect(after.brain).toBe('simple');
    expect(after.memories).toEqual(before.memories); expect(after.goals).toEqual(before.goals); expect(after.activity).toEqual(before.activity);
    expect(world.citizens['npc-00001']!.brain).toBe('individual');
    expect(world.stats.brainTransitions).toBe(1);
  });

  it('preserves important narrative memories through repeated danger compaction and brain changes', () => {
    const { world, engine, apply, advance } = setup(2);
    const id = 'npc-00002';
    const citizen = world.citizens[id]!;
    const workplace = world.buildings[citizen.workplaceId!]!;
    const originalGoals = structuredClone(citizen.goals);
    const narrativeMemory = { id: 'narrative:promise', at: world.time, kind: 'promise', summary: 'Uma promessa importante recebida num acontecimento narrativo.', importance: 0.8 };
    apply([{ type: 'citizen.update', citizenId: id, patch: { memories: [...citizen.memories, narrativeMemory] } }]);
    engine.install();
    const region = world.regions[citizen.position.regionId]!;
    apply([{ type: 'region.update', regionId: region.id, patch: { weather: { ...region.weather, condition: 'storm', wind: 25, stormUntil: world.time + 120 } } }]);
    for (let index = 0; index < 32; index++) {
      apply([
        { type: 'entity.move', actorId: id, to: workplace.position, reason: 'test new hazard exposure' },
        { type: 'citizen.update', citizenId: id, patch: { activity: { kind: 'working', startedAt: world.time, until: world.time + 60 }, nextDecisionAt: world.time + 60 } },
        { type: 'entity.move', actorId: world.player.id, to: index % 2 === 0 ? { x: 5700, y: 500, regionId: 'island' } : { x: 500, y: 560, regionId: 'coast' }, reason: 'test changing cognitive detail' },
      ]);
      advance(1);
    }
    const after = world.citizens[id]!;
    expect(after.memories).toContainEqual(narrativeMemory);
    expect(after.memories.some(memory => memory.kind === 'biography' && memory.importance === 0.9)).toBe(true);
    expect(after.memories.filter(memory => memory.kind === 'danger')).toHaveLength(24);
    expect(after.memories.every(memory => memory.importance >= 0 && memory.importance <= 1)).toBe(true);
    expect(after.goals).toEqual(originalGoals);
    expect(world.stats.brainTransitions).toBeGreaterThanOrEqual(30);
    expect(() => assertWorldIntegrity(world)).not.toThrow();
  });
});

describe('adaptive routines', () => {
  it('reacts immediately to severe weather, travels home and takes shelter', () => {
    const { world, engine, apply, advance } = setup(2);
    const id = 'npc-00002'; const citizen = world.citizens[id]!;
    const workplace = world.buildings[citizen.workplaceId!]!;
    apply([{ type: 'entity.move', actorId: id, to: workplace.position, reason: 'test' },
      { type: 'citizen.update', citizenId: id, patch: { activity: { kind: 'working', startedAt: world.time, until: world.time + 60 }, nextDecisionAt: world.time + 60 } }]);
    engine.install(); advance(0);
    const region = world.regions[citizen.position.regionId]!;
    apply([{ type: 'region.update', regionId: region.id, patch: { weather: { ...region.weather, condition: 'storm', wind: 25, precipitation: 12, stormUntil: world.time + 90 } } }]);
    advance(0);
    expect(world.citizens[id]!.activity.kind).toBe('walking');
    expect(world.citizens[id]!.activity.targetId).toBe(citizen.homeId);
    advance(8);
    expect(world.citizens[id]!.activity.kind).toBe('sheltering');
    expect(world.citizens[id]!.position).toEqual(world.buildings[citizen.homeId]!.position);
    expect(world.citizens[id]!.memories.some(memory => memory.kind === 'danger')).toBe(true);
  });

  it('conserves money and does not pay a completed shift twice', () => {
    const { world, engine, advance } = setup(1);
    const sum = () => Object.values(world.accounts).reduce((total, account) => total + account.balanceCents, 0);
    const initial = sum(); engine.install(); advance(420); // 07:00 -> 14:00, enough for several completed work segments.
    expect(world.stats.wagesPaidCents).toBeGreaterThan(0);
    expect(sum()).toBe(initial);
    const paid = world.stats.wagesPaidCents; const transactions = world.transactions.length;
    advance(0);
    expect(world.stats.wagesPaidCents).toBe(paid); expect(world.transactions).toHaveLength(transactions);
    expect(world.transactions.reduce((total, transaction) => total + transaction.amountCents, 0)).toBe(paid);
    expect(() => assertWorldIntegrity(world)).not.toThrow();
  });

  it('stops all routines of dead citizens and retains archive consequences', () => {
    const { world, engine, apply, advance, scheduler } = setup(1);
    engine.install(); advance(10);
    apply([{ type: 'citizen.die', citizenId: 'npc-00001', cause: 'test incident', pendingConsequences: ['inheritance:house'] }]);
    const before = structuredClone(world.citizens['npc-00001']);
    advance(1440);
    expect(world.citizens['npc-00001']).toEqual(before);
    expect(world.archives['npc-00001']!.pendingConsequences).toContain('inheritance:house');
    expect(engine.brainCounts()).toEqual({ individual: 0, batch: 0, simple: 0 });
    expect(scheduler.pending.filter(task => task.kind === 'population.cohort')).toHaveLength(0);
    expect(() => assertWorldIntegrity(world)).not.toThrow();
  });

  it('uses bounded cohorts and deterministic adaptive scheduling', () => {
    const a = setup(300); const b = setup(300);
    a.engine.install(); b.engine.install();
    expect(a.scheduler.pending).toHaveLength(3);
    for (const task of a.scheduler.pending) expect((task.payload as string[]).length).toBeLessThanOrEqual(128);
    a.advance(720); b.advance(720);
    expect(a.world).toEqual(b.world); expect(a.scheduler.snapshot()).toEqual(b.scheduler.snapshot());
    expect(Object.values(a.world.citizens).every(citizen => citizen.nextDecisionAt >= a.world.time)).toBe(true);
    expect(a.world.stats.decisions).toBeGreaterThan(300);
  });
});
