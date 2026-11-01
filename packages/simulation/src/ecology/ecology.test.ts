import { describe, expect, it } from 'vitest';
import { EventBus, RandomStreams, StateResolver, WorldScheduler, assertWorldIntegrity, createSave, migrateDevelopment, parseSave, serializeSave, type SaveSnapshot, type WorldCommand } from '@blackwater/core';
import { createWorld } from '../world';
import { initializeLife } from '../life';
import { EcologicalEngine, initializeEcology } from './index';

function harness(save?: SaveSnapshot) {
  const rng = save ? RandomStreams.fromSnapshot(save.rng) : new RandomStreams('ecology-functional');
  const world = save ? structuredClone(save.world) : createWorld('ecology-functional', 6, rng);
  if (!save) { initializeLife(world); migrateDevelopment(world); initializeEcology(world); }
  const scheduler = save ? WorldScheduler.fromSnapshot(save.scheduler) : new WorldScheduler(world.time);
  const bus = new EventBus(), resolver = new StateResolver(world, bus), context = { world, rng, scheduler, bus, resolver };
  const engine = new EcologicalEngine(context); engine.install();
  const advance = (minutes: number) => scheduler.advanceTo(world.time + minutes, { onTime: at => { world.time = at; } });
  const commit = (commands: WorldCommand[]) => resolver.resolve([{ id: `test:${world.revision}`, source: 'test', priority: 100, commands }]);
  const snapshot = () => createSave(world, rng, scheduler);
  return { ...context, engine, advance, commit, snapshot };
}
const total = (h: ReturnType<typeof harness>) => Object.values(h.world.ecology!.populations).reduce((n, populations) => n + Object.values(populations).reduce((sum, p) => sum + p.count, 0), 0);

describe('functional regional animal ecology', () => {
  it('simulates two species with births, deaths and shared near/far modes without double-counted legacy animals', () => {
    const h = harness(), initial = total(h);
    expect(Object.keys(h.world.ecology!.species)).toEqual(['deer', 'fox']);
    expect(new Set(Object.values(h.world.ecology!.tiers))).toEqual(new Set(['collective-full', 'collective-simple']));
    h.advance(1440 * 30);
    const state = h.world.ecology!;
    expect(state.stats.births).toBeGreaterThan(0); expect(state.stats.deaths).toBeGreaterThan(0);
    expect(total(h)).toBe(initial + state.stats.births - state.stats.deaths);
    for (const [id, populations] of Object.entries(state.populations)) {
      expect(h.world.regions[id]!.wildlife.herbivores).toBe(populations.deer!.count);
      expect(h.world.regions[id]!.wildlife.predators).toBe(populations.fox!.count);
    }
    expect(h.bus.errors).toEqual([]); assertWorldIntegrity(h.world);
  });
  it('moves counted animals toward viable habitats after fire/resource loss and preserves all animals in the accounting', () => {
    const h = harness(), initial = total(h);
    expect(h.commit([
      { type: 'region.update', regionId: 'forest', patch: { vegetation: 0, fire: 0.4, soilMoisture: 0.05 } },
      { type: 'region.update', regionId: 'wetland', patch: { vegetation: 0.95, fire: 0, flood: 0, soilMoisture: 0.9 } },
    ]).rejected).toEqual([]);
    h.advance(1440 * 3);
    expect(h.world.ecology!.stats.migrated).toBeGreaterThan(0);
    expect(total(h)).toBe(initial + h.world.ecology!.stats.births - h.world.ecology!.stats.deaths);
    expect(Object.values(h.world.ecology!.populations).every(p => Object.values(p).every(s => Number.isSafeInteger(s.count) && s.count >= 0))).toBe(true);
    assertWorldIntegrity(h.world);
  });
  it('resumes exact ecology tasks and populations across JSON save/load and inspection is pure', () => {
    const direct = harness(); direct.advance(1440 * 2 + 37);
    const checkpoint = serializeSave(direct.snapshot()), resumed = harness(parseSave(checkpoint));
    const before = serializeSave(resumed.snapshot()); resumed.engine.inspect('forest'); resumed.engine.inspect();
    expect(serializeSave(resumed.snapshot())).toBe(before);
    direct.advance(1440 * 3); resumed.advance(1440 * 3);
    expect(serializeSave(resumed.snapshot())).toBe(serializeSave(direct.snapshot()));
    expect(resumed.scheduler.pending.filter(task => task.kind === 'ecology.update')).toHaveLength(1);
    expect(resumed.bus.errors).toEqual([]);
  });
});
