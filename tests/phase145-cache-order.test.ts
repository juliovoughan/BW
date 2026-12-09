import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertWorldIntegrity, CheckpointStore, ComputationalCacheSystem, serializeSave } from '@blackwater/core';
import { ActionCacheStore, ActionPlanCache, Simulation, type ActionSequenceOptions } from '@blackwater/simulation';
import { expect, it } from 'vitest';
import { findWalkingRoute } from '../packages/simulation/src/navigation';
import { NodeCheckpointStorage, nodeSha256 } from '../tools/storage/node';
import { NodeComputationalCacheStorage, nodeCacheSha256 } from '../tools/storage/cache-node';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');

it('reopens the same paid player order through a real corrupted Node cache without replaying effects', async () => {
  const root = await mkdtemp(join(tmpdir(), 'bw145-player-cache-'));
  const actionSequence: ActionSequenceOptions = { behavioralDepth: 1, computationalDepth: 3, cacheMode: 'enabled' };
  const checkpoints = () => new CheckpointStore(new NodeCheckpointStorage(join(root, 'saves')), nodeSha256);
  const openCaches = () => {
    const storage = new NodeComputationalCacheStorage(join(root, 'cache'));
    const cache = new ComputationalCacheSystem(storage, { worldId: 'phase145-active-order', branchId: 'local', schemaVersion: 1,
      rulesVersion: 'action-cache-v1', configurationHash: 'phase13-deliberate-b1-c3' }, {}, nodeCacheSha256);
    return { storage, cache, store: new ActionCacheStore(cache), plans: new ActionPlanCache({ turnCache: cache }) };
  };
  const writer = openCaches();
  const sim = Simulation.create({ workload: 'phase13', deliberateActionQueue: true, population: 30, seed: 'phase06-endurance-v1', actionSequence, actionPlanCache: writer.plans });
  const openSimulations = [sim];
  try {
    for (let i = 0; i < 48 && sim.actionSequence!.residentActors().length < 5; i++) sim.advance(30, { interruptible: false });
    expect(sim.actionSequence!.residentActors().length).toBeGreaterThanOrEqual(5);
    const { id, position } = sim.world.player;
    const destination = Object.values(sim.world.regions).map(place => place.center)
      .find(place => place.regionId !== position.regionId && findWalkingRoute(sim.world, position, place))!;
    expect(destination).toBeDefined();
    const order = sim.commitPlayerJourney(destination);
    expect(order.ok, order.reason).toBe(true);
    const journey = structuredClone(sim.world.mobility!.journeys[id]!);
    const intent = structuredClone(sim.world.player.actionQueue!.intents.find(event => event.state === 'active')!);
    const boundary = serializeSave(sim.snapshot()), before = digest(boundary);
    await sim.checkpoint(checkpoints(), 'active-order');
    expect(await writer.store.persist(sim, before)).toMatchObject({ durable: true });
    sim.dispose();

    const verify = async (variant: 'warm' | 'corrupted') => {
      const reader = openCaches();
      const reopened = await Simulation.fromCheckpoint(checkpoints(), 'active-order', { actionSequence, actionPlanCache: reader.plans });
      assert(reopened, 'The active order checkpoint must reopen');
      openSimulations.push(reopened);
      const hydrated = await reader.store.hydrate(reopened, before);
      const rejects = reader.cache.getCacheStats().corruptSegments;
      if (variant === 'warm') expect(hydrated.sequences).toBeGreaterThan(0);
      else {
        expect(hydrated).toMatchObject({ sequences: 0, plans: 0 });
        expect(rejects).toBeGreaterThan(0);
      }
      expect(serializeSave(reopened.snapshot())).toBe(boundary);
      expect(reopened.world.player.actionQueue!.intents).toContainEqual(intent);
      expect(reopened.world.mobility!.journeys[id]).toEqual(journey);
      const arrivals: number[] = [];
      reopened.bus.on('world.changed', evt => {
        if (evt.commands.includes('mobility.arrive') && evt.actorIds?.includes(id)) arrivals.push(evt.at);
      });
      reopened.advance(order.durationMinutes! + 120, { interruptible: false });
      expect(arrivals).toEqual([journey.eta]);
      expect(reopened.world.mobility!.journeys[id]).toMatchObject({ id: journey.id, status: 'arrived' });
      const charges = reopened.world.transactions.filter(transaction => transaction.reason === `Regional travel: ${journey.id}`);
      expect(charges).toHaveLength(1);
      assertWorldIntegrity(reopened.world);
      expect(reopened.bus.errors).toEqual([]);
      const snapshot = reopened.snapshot(), canonical = serializeSave(snapshot);
      console.log(JSON.stringify({ gate: 'active-paid-player-order', variant, before, after: digest(canonical),
        rng: digest(JSON.stringify(snapshot.rng)), scheduler: digest(JSON.stringify(snapshot.scheduler)),
        journeys: [journey.id], arrivals, charges: charges.length, rejects, hydrated }));
      return canonical;
    };
    const warm = await verify('warm');
    let segments = 0;
    for await (const { key } of writer.storage.list('turn/')) {
      await writeFile(join(writer.storage.directory, key), '{truncated');
      segments++;
    }
    expect(segments).toBeGreaterThan(0);
    expect(await verify('corrupted')).toBe(warm);
  } finally {
    for (const instance of openSimulations) instance.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
