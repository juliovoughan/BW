import { createHash } from 'node:crypto';
import { serializeSave } from '@blackwater/core';
import { Simulation, type ActionSequenceOptions } from '@blackwater/simulation';
import { expect, it } from 'vitest';

const seed = 'phase06-endurance-v1';
const population = 30;
const day = 1440;

function run(computationalDepth: ActionSequenceOptions['computationalDepth'], cacheMode: ActionSequenceOptions['cacheMode'], clear = false) {
  const sim = Simulation.create({ seed, population, workload: 'phase13',
    actionSequence: { behavioralDepth: 3, computationalDepth, cacheMode } });
  const future = new Map<string, { type: string; createdAt: number; earliestStart: number }>();
  const unsubscribe = sim.bus.on('world.changed', event => {
    if (!event.commands.includes('action.queue')) return;
    for (const id of event.actorIds ?? []) {
      for (const intent of sim.world.citizens[id]?.actionQueue?.intents ?? []) {
        if (intent.state === 'planned' && intent.earliestStart !== undefined && intent.earliestStart > sim.world.time) {
          future.set(intent.id, { type: intent.type, createdAt: intent.createdAt, earliestStart: intent.earliestStart });
        }
      }
    }
  });
  try {
    const planner = sim.actionSequence!;
    const origin = sim.world.time;
    const boundaries = [];
    let beforeClear = 0;
    const digest = (value: string) => createHash('sha256').update(value).digest('hex');
    for (let offset = day; offset <= 3 * day; offset += day) {
      sim.advance(day, { interruptible: false });
      expect(sim.world.time).toBe(origin + offset);
      const save = sim.snapshot();
      boundaries.push({ bytes: serializeSave(save), rng: digest(JSON.stringify(save.rng)), scheduler: digest(JSON.stringify(save.scheduler)) });
      if (clear && offset === day) {
        beforeClear = planner.cacheBytes;
        planner.clearCache();
        sim.actionPlans!.clearCache();
        expect(planner.cacheBytes).toBe(0);
        expect(sim.actionPlans!.cacheBytes).toBe(0);
      }
    }
    return { boundaries, future: [...future], beforeClear, metrics: planner.metrics(), workCacheBytes: sim.actionPlans!.cacheBytes };
  } finally {
    unsubscribe();
    sim.dispose();
  }
}

it('preserves canonical bytes for autonomous future bids when only computational depth or cache availability changes', () => {
  const control = run(3, 'enabled');
  const conditionalKinds = new Set(control.future.map(([, bid]) => bid.type));
  expect(conditionalKinds).toEqual(new Set(['work', 'buy-food']));
  expect(control.metrics.conditionalBids).toBeGreaterThan(0);
  expect(control.metrics.conditionalBidReuses).toBeGreaterThan(0);
  for (const mode of [
    { depth: 1, cache: 'enabled', clear: false },
    { depth: 5, cache: 'enabled', clear: true },
    { depth: 3, cache: 'disabled', clear: false },
  ] as const) {
    const candidate = run(mode.depth, mode.cache, mode.clear);
    expect(candidate.future).toEqual(control.future);
    expect(candidate.boundaries).toEqual(control.boundaries);
    expect(candidate.metrics.conditionalBids).toBe(control.metrics.conditionalBids);
    if (mode.clear) {
      expect(candidate.beforeClear).toBeGreaterThan(0);
      expect(candidate.metrics.cacheBytes).toBeGreaterThan(0);
      expect(candidate.metrics.clears).toBeGreaterThan(0);
    }
    if (mode.cache === 'disabled') {
      expect(candidate.metrics.cacheBytes).toBe(0);
      expect(candidate.metrics.conditionalBidReuses).toBe(0);
      expect(candidate.workCacheBytes).toBe(0);
    }
  }
}, 90_000);
