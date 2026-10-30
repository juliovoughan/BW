import { describe, expect, it } from 'vitest';
import { assertWorldIntegrity, parseSave, serializeSave, type WorldCommand } from '@blackwater/core';
import { createSimulation, Simulation, findWalkingRoute, isSegmentWalkable, routeLength } from '@blackwater/simulation';

function commit(simulation: Simulation, commands: WorldCommand[], id = 'test-command') {
  return simulation.resolver.resolve([{ id, source: 'integration-test', priority: 100, commands }]);
}

describe('Blackwater deterministic world integration', () => {
  it('generates coherent adult housing, jobs, manual citizens and independent brains', () => {
    const sim = createSimulation({ seed: 'coherent', population: 300 });
    assertWorldIntegrity(sim.world);
    expect(Object.keys(sim.world.citizens)).toHaveLength(300);
    expect(Object.values(sim.world.citizens).every(c => c.age >= 18)).toBe(true);
    const manual = Object.values(sim.world.citizens).filter(c => c.origin === 'manual');
    expect(manual.length).toBeGreaterThan(0);
    expect(manual.every(c => c.brain === 'individual')).toBe(true);
    sim.advance(1, { interruptible: false });
    const brains = sim.population.brainCounts();
    expect(brains.individual + brains.batch + brains.simple).toBe(300);
    expect(brains.simple).toBeGreaterThan(0);
    expect(brains.batch).toBeGreaterThan(0);
    sim.dispose();
  });

  it('same seed and command sequence reproduce the whole save', () => {
    const a = createSimulation({ seed: 'replay-commands', population: 100 });
    const b = createSimulation({ seed: 'replay-commands', population: 100 });
    for (const sim of [a, b]) {
      sim.advance(75, { interruptible: false });
      sim.environment.startStorm('coast', 90);
      sim.advance(300, { interruptible: false });
      commit(sim, [{ type: 'flag.set', flag: 'player.discovered-marina', value: true }]);
      sim.advance(1000, { interruptible: false });
      assertWorldIntegrity(sim.world);
      expect(sim.bus.errors).toEqual([]);
    }
    expect(serializeSave(a.snapshot())).toBe(serializeSave(b.snapshot()));
    a.dispose(); b.dispose();
  });

  it('save/load resumes pending decisions and RNG without duplicate entities or diverging results', () => {
    const uninterrupted = createSimulation({ seed: 'resume', population: 100 });
    uninterrupted.advance(137, { interruptible: false });
    const serialized = serializeSave(uninterrupted.snapshot());
    const restored = Simulation.fromSave(parseSave(serialized));
    expect(serializeSave(restored.snapshot())).toBe(serialized);
    uninterrupted.advance(1440, { interruptible: false });
    restored.advance(1440, { interruptible: false });
    expect(serializeSave(restored.snapshot())).toBe(serializeSave(uninterrupted.snapshot()));
    expect(new Set(Object.keys(restored.world.citizens)).size).toBe(100);
    expect(restored.bus.errors).toEqual([]);
    assertWorldIntegrity(restored.world);
    uninterrupted.dispose(); restored.dispose();
  });

  it('chunking a time advance does not change results', () => {
    const a = createSimulation({ seed: 'chunked-time', population: 100 });
    const b = createSimulation({ seed: 'chunked-time', population: 100 });
    a.advance(720, { interruptible: false });
    for (let i = 0; i < 12; i++) b.advance(60, { interruptible: false });
    expect(serializeSave(a.snapshot())).toBe(serializeSave(b.snapshot()));
    a.dispose(); b.dispose();
  });

  it('does not pay or run a dead citizen and retains biography and pending consequences', () => {
    const sim = createSimulation({ seed: 'mortality', population: 30 });
    sim.advance(120, { interruptible: false });
    const id = Object.values(sim.world.citizens).find(c => c.workplaceId)!.id;
    expect(commit(sim, [{ type: 'citizen.die', citizenId: id, cause: 'test mortality', pendingConsequences: ['inheritance:pending'] }]).accepted).toEqual(['test-command']);
    const dead = structuredClone(sim.world.citizens[id]!);
    const balance = sim.world.accounts[dead.accountId]!.balanceCents;
    sim.advance(1440 * 2, { interruptible: false });
    expect(sim.world.citizens[id]).toEqual(dead);
    expect(sim.world.accounts[dead.accountId]!.balanceCents).toBe(balance);
    expect(sim.world.archives[id]!.pendingConsequences).toEqual(['inheritance:pending']);
    expect(sim.world.archives[id]!.name).toBe(dead.name);
    assertWorldIntegrity(sim.world);
    sim.dispose();
  });

  it('conserves all money while citizens perform paid work', () => {
    const sim = createSimulation({ seed: 'wages', population: 100 });
    const total = () => Object.values(sim.world.accounts).reduce((sum, account) => sum + account.balanceCents, 0);
    const initial = total();
    sim.advance(1440 * 3, { interruptible: false });
    expect(total()).toBe(initial);
    expect(sim.world.transactions.some(t => t.reason.toLowerCase().includes('wag') || t.reason.toLowerCase().includes('salary') || t.reason.toLowerCase().includes('work') || t.reason.toLowerCase().includes('sal'))).toBe(true);
    assertWorldIntegrity(sim.world);
    sim.dispose();
  });

  it('fast forward stops at an interruption and does not skip the rest of the queue', () => {
    const sim = createSimulation({ seed: 'interruption', population: 20 });
    const start = sim.world.time;
    sim.scheduler.register('test.alarm', () => { sim.bus.emit('simulation.interrupt', { at: sim.world.time, reason: 'alarm' }); });
    sim.scheduler.schedule({ id: 'alarm', kind: 'test.alarm', dueAt: start + 37, priority: 100 });
    const outcome = sim.advance(1000);
    expect(outcome.interrupted).toBe(true);
    expect(outcome.to).toBe(start + 37);
    expect(sim.world.time).toBe(start + 37);
    sim.advance(963, { interruptible: false });
    expect(sim.world.time).toBe(start + 1000);
    expect(sim.bus.errors).toEqual([]);
    sim.dispose();
  });

  it('rejects movement into solid buildings and ocean without advancing time', () => {
    const sim = createSimulation({ seed: 'movement', population: 30 });
    const start = sim.world.time;
    const building = Object.values(sim.world.buildings)[0]!;
    expect(sim.movePlayer(building.position).ok).toBe(false);
    expect(sim.movePlayer({ x: 500, y: 900, regionId: 'coast' }).ok).toBe(false);
    expect(sim.world.time).toBe(start);
    sim.dispose();
  });

  it('routes around building footprints with collision-free segments', () => {
    const sim = createSimulation({ seed: 'routes', population: 20 });
    const building = Object.values(sim.world.buildings).find(b => b.position.regionId === 'coast')!;
    const from = { x: building.position.x - building.width / 2 - 40, y: building.position.y, regionId: 'coast' };
    const to = { x: building.position.x + building.width / 2 + 40, y: building.position.y, regionId: 'coast' };
    const route = findWalkingRoute(sim.world, from, to);
    expect(route).toBeDefined();
    expect(route!.length).toBeGreaterThan(2);
    expect(routeLength(route!)).toBeGreaterThan(to.x - from.x);
    for (let i = 1; i < route!.length; i++) expect(isSegmentWalkable(sim.world, route![i - 1]!, route![i]!)).toBe(true);
    sim.dispose();
  });

  it('terminates navigation on the final partial shoreline row and rejects pathological grids', () => {
    const sim = createSimulation({ seed: 'shoreline-route', population: 300 });
    const destination = { x: 100, y: 845, regionId: 'coast' };
    const route = findWalkingRoute(sim.world, sim.world.player.position, destination);
    if (route) {
      expect(route.at(-1)).toEqual(destination);
      for (let i = 1; i < route.length; i++) expect(isSegmentWalkable(sim.world, route[i - 1]!, route[i]!)).toBe(true);
    }
    expect(() => findWalkingRoute(sim.world, sim.world.player.position, destination, 0)).toThrow(/cell/);
    expect(() => findWalkingRoute(sim.world, sim.world.player.position, destination, NaN)).toThrow(/cell/);
    sim.dispose();
  });

  it('rejects direct public loads of incompatible or mismatched snapshots', () => {
    const sim = createSimulation({ population: 20 });
    const snapshot = sim.snapshot();
    expect(() => Simulation.fromSave({ ...snapshot, formatVersion: 2 } as unknown as typeof snapshot)).toThrow(/format/);
    snapshot.rng.seed = 'wrong-world';
    expect(() => Simulation.fromSave(snapshot)).toThrow(/seed/);
    sim.dispose();
  });

  it('a player interaction promotes a distant procedural brain while retaining identity and goals', () => {
    const sim = createSimulation({ seed: 'interaction-promotion', population: 100 });
    const npc = Object.values(sim.world.citizens).find(c => c.origin === 'procedural' && c.brain === 'simple')!;
    const goals = structuredClone(npc.goals);
    const memories = structuredClone(npc.memories);
    const start = { ...sim.world.player.position };
    expect(commit(sim, [{ type: 'entity.move', actorId: sim.world.player.id, to: npc.position, reason: 'test arrival' }]).rejected).toEqual([]);
    const interaction = sim.interact(npc.id);
    expect(interaction.ok).toBe(true);
    expect(sim.world.citizens[npc.id]!.brain).toBe('individual');
    expect(sim.world.citizens[npc.id]!.promotedUntil).toBe(sim.world.time + 60);
    expect(sim.world.citizens[npc.id]!.goals).toEqual(goals);
    for (const memory of memories) expect(sim.world.citizens[npc.id]!.memories).toContainEqual(memory);
    expect(sim.choose(interaction.occurrenceId!, 'introduce').ok).toBe(true);
    expect(commit(sim, [{ type: 'entity.move', actorId: sim.world.player.id, to: start, reason: 'test departure' }]).rejected).toEqual([]);
    sim.advance(61, { interruptible: false });
    expect(sim.world.citizens[npc.id]!.brain).toBe('simple');
    expect(sim.world.citizens[npc.id]!.goals).toEqual(goals);
    assertWorldIntegrity(sim.world);
    sim.dispose();
  });
});
