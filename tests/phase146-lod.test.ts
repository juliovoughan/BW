import { createHash } from 'node:crypto';
import { CheckpointStore, ComputationalCacheSystem, MemoryCheckpointStorage, MemoryComputationalCacheStorage, assertWorldIntegrity, parseSave, serializeSave, type Position, type WorldCommand } from '@blackwater/core';
import { nodeSha256 } from '../tools/storage/node';
import { ActionCacheStore, Simulation, type ActionSequenceOptions } from '@blackwater/simulation';
import { expect, it } from 'vitest';

const adaptive: ActionSequenceOptions = { behavioralDepth: 3, computationalDepth: 5, computationalPolicy: 'lod', cacheMode: 'enabled' };
const options = { workload: 'phase13', deliberateActionQueue: true, seed: 'phase06-endurance-v1', population: 10, actionSequence: adaptive } as const;
const save = (sim: Simulation) => serializeSave(sim.snapshot());
const advance = (sim: Simulation, minutes = 0) => sim.advance(minutes, { interruptible: false });
const move = (actorId: string, to: Position): WorldCommand => ({ type: 'entity.move', actorId, to, reason: 'Directed LOD boundary' });

function apply(sim: Simulation, ...commands: WorldCommand[]) {
  expect(sim.resolver.resolve([{ id: `lod-fixture:${sim.world.revision}`, source: 'fixture', priority: 1, commands }]).rejected).toEqual([]);
}

function observeAt(sim: Simulation, actorId: string, distance: number) {
  const pos = sim.world.citizens[actorId]!.position;
  apply(sim, move(sim.world.player.id, { ...pos, x: pos.x + distance }));
  advance(sim);
}

it('keeps the active journey, deferred queue, personal commitment and memory across all three brains and save/load', () => {
  const sim = Simulation.create(options);
  let restored: Simulation | undefined;
  try {
    const { world } = sim;
    const citizen = Object.values(world.citizens).find(actor => actor.origin === 'procedural' && actor.position.regionId === 'coast')!;
    const id = citizen.id;
    const memory = { id: 'lod-promise', kind: 'promise', summary: 'Return after the shift.', importance: .95, at: world.time };
    apply(sim, { type: 'citizen.update', citizenId: id, patch: { memories: [memory] } });
    expect(sim.autonomy!.assignGoal(id, 'provision', { id: 'lod-commitment' }).ok).toBe(true);
    expect(sim.autonomy!.suspend(id, 'lod-commitment').ok).toBe(true);
    const destination = world.regions.forest!.center;
    const travel = sim.actions!.request({ type: 'travel', actorId: id, destination, purpose: 'training', source: 'personal-goal', priorityTier: 5, utilityScore: 1000 });
    const future = sim.actions!.request({ type: 'rest', actorId: id, source: 'personal-goal', priorityTier: 4, utilityScore: 1, earliestStart: world.time + 300 });
    expect([travel.outcome, future.outcome]).toEqual(['created', 'created']);
    observeAt(sim, id, 100);
    for (let minute = 0; minute < 10 && world.mobility!.journeys[id]?.status !== 'in-transit'; minute++) advance(sim, 1);
    const journey = structuredClone(world.mobility!.journeys[id]!);
    expect(journey?.status).toBe('in-transit');
    expect(world.citizens[id]!.brain).toBe('individual');
    const queue = structuredClone(world.citizens[id]!.actionQueue);
    const goal = structuredClone(world.autonomy!.actors[id]!.goals['lod-commitment']);
    observeAt(sim, id, 900);
    expect(world.citizens[id]!.brain).toBe('batch');
    restored = Simulation.fromSave(parseSave(save(sim)), { actionSequence: adaptive });
    for (const branch of [sim, restored]) {
      const current = branch.world;
      for (const [distance, tier] of [[2500, 'simple'], [900, 'batch'], [100, 'individual']] as const) {
        observeAt(branch, id, distance);
        expect(current.citizens[id]!.brain).toBe(tier);
        expect(current.mobility!.journeys[id]).toEqual(journey);
        expect(current.citizens[id]!.actionQueue).toEqual(queue);
        expect(current.citizens[id]!.memories).toContainEqual(memory);
        expect(current.autonomy!.actors[id]!.goals['lod-commitment']).toEqual(goal);
        expect(Object.values(current.citizens).find(person => person.origin === 'manual')?.brain).toBe('individual');
      }
      advance(branch, journey.eta - current.time + 1);
      expect(current.mobility!.journeys[id]).toMatchObject({ id: journey.id, status: 'arrived' });
      expect(current.transactions.filter(entry => entry.reason === `Regional travel: ${journey.id}`)).toHaveLength(1);
      expect(current.citizens[id]!.actionQueue!.intents.find(item => item.id === future.intentId)?.state).toBe('planned');
      assertWorldIntegrity(current);
      expect(branch.bus.errors).toEqual([]);
    }
    expect(save(restored)).toBe(save(sim));
  } finally { sim.dispose(); restored?.dispose(); }
});

it('preserves a narrative promotion after reload and returns the procedural actor to distance rules at expiry', () => {
  const sim = Simulation.create(options);
  let restored: Simulation | undefined;
  try {
    const { world } = sim;
    const citizen = Object.values(world.citizens).find(actor => actor.origin === 'procedural')!;
    const id = citizen.id;
    observeAt(sim, id, 2600);
    expect(world.citizens[id]!.brain).toBe('simple');
    apply(sim, move(world.player.id, world.citizens[id]!.position));
    expect(sim.interact(id).ok).toBe(true);
    const until = world.citizens[id]!.promotedUntil;
    observeAt(sim, id, 2600);
    expect(world.citizens[id]!.brain).toBe('individual');
    restored = Simulation.fromSave(parseSave(save(sim)), { actionSequence: adaptive });
    for (const branch of [sim, restored]) {
      advance(branch, until - branch.world.time - 1);
      observeAt(branch, id, 2601);
      expect(branch.world.citizens[id]!.brain).toBe('individual');
      advance(branch, 1);
      observeAt(branch, id, 2602);
      expect(branch.world.citizens[id]!.brain).toBe('simple');
    }
    expect(save(restored)).toBe(save(sim));
  } finally { sim.dispose(); restored?.dispose(); }
});

it('reuses cohort context while members retain different decisions and bound their disposable memos', () => {
  const sim = Simulation.create(options);
  try {
    const { world } = sim;
    const pair = Object.values(world.citizens).filter(actor => actor.origin === 'procedural' && actor.position.regionId === 'coast').slice(0, 2);
    const home = world.buildings[pair[0]!.homeId]!.position;
    for (const [i, actor] of pair.entries()) {
      apply(sim, move(actor.id, home), { type: 'goods.adjust', ownerId: actor.id, goodId: 'bread', delta: 1, reason: 'Equal owned food' },
        { type: 'citizen.update', citizenId: actor.id, patch: { nextDecisionAt: world.time, needs: { ...actor.needs, hunger: i === 0 ? 99 : 0, energy: 100 } } });
    }
    sim.population.profiling.enabled = true;
    observeAt(sim, pair[0]!.id, 900);
    expect(pair.map(actor => world.citizens[actor.id]!.brain)).toEqual(['batch', 'batch']);
    const hasMeal = (id: string) => world.citizens[id]!.actionQueue?.intents.some(item => item.type === 'eat') ?? false;
    expect(pair.map(actor => hasMeal(actor.id))).toEqual([true, false]);
    const profile = sim.population.profiling.snapshot();
    expect(pair.every(actor => (profile.actors[actor.id]?.decisions ?? 0) > 0)).toBe(true);
    expect(profile.brains.batch.context?.count).toBeGreaterThanOrEqual(2);
    for (const actorId of sim.actionSequence!.residentActors()) {
      const cap = { individual: 5, batch: 3, simple: 1 }[world.citizens[actorId]!.brain];
      expect(sim.actionSequence!.inspect(actorId)!.steps.length).toBeLessThanOrEqual(cap);
    }
    assertWorldIntegrity(world);
  } finally { sim.dispose(); }
});

it('restores adaptive sequence memos through a checkpoint, isolates the fixed namespace and preserves the same future after clearing', async () => {
  const continuous = Simulation.create(options);
  const runs = [continuous];
  try {
    for (let i = 0; i < 24 && continuous.actionSequence!.residentActors().length < 3; i++) advance(continuous, 30);
    expect(continuous.actionSequence!.residentActors().length).toBeGreaterThanOrEqual(3);
    const canonical = save(continuous);
    const boundary = createHash('sha256').update(canonical).digest('hex');
    const storage = new MemoryComputationalCacheStorage();
    const cache = () => new ActionCacheStore(new ComputationalCacheSystem(storage, {
      worldId: 'lod-pilot', branchId: 'isolated', schemaVersion: 1, rulesVersion: 'action-cache-v1', configurationHash: 'phase13',
    }, {}, nodeSha256));
    expect((await cache().persist(continuous, boundary)).durable).toBe(true);
    const checkpoints = new CheckpointStore(new MemoryCheckpointStorage(), nodeSha256);
    await continuous.checkpoint(checkpoints, 'lod-boundary');
    for (const [mode, policy] of [
      ['warm', adaptive],
      ['fixed', { behavioralDepth: 3, computationalDepth: 5, cacheMode: 'enabled' }],
      ['cleared', adaptive],
    ] as const) {
      const restored = await Simulation.fromCheckpoint(checkpoints, 'lod-boundary', { actionSequence: policy });
      if (!restored) throw new Error('Missing directed LOD checkpoint.');
      runs.push(restored);
      const store = cache();
      if (mode === 'cleared') expect(await store.clear(restored)).toBe(true);
      const loaded = await store.hydrate(restored, boundary);
      if (mode === 'warm') expect(loaded.sequences).toBeGreaterThan(0);
      else expect(loaded.sequences).toBe(0);
      expect(save(restored)).toBe(canonical);
    }
    for (const sim of runs) advance(sim, 240);
    const final = save(continuous);
    for (const restored of runs.slice(1)) expect(save(restored)).toBe(final);
  } finally { for (const sim of runs) sim.dispose(); }
});
