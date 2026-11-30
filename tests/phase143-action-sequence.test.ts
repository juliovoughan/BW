import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ActionRequest, serializeSave } from '@blackwater/core';
import { Simulation, type ActionSequenceOptions } from '@blackwater/simulation';
import { expect, it } from 'vitest';

const policy: ActionSequenceOptions = { behavioralDepth: 3, computationalDepth: 3, cacheMode: 'enabled' };
const source = 'tools/audit/phase143-sequence-trace.ts';
const observe = (action: string, ...args: string[]) => JSON.parse(execFileSync(process.execPath,
  ['--import', 'tsx', source, '--action', action, ...args], { encoding: 'utf8', timeout: 60_000 }));

it('revalidates one changed offer while preserving the independent shift decision and canonical RNG', () => {
  const sim = Simulation.create({ workload: 'phase13', population: 10, seed: 'phase06-endurance-v1', actionSequence: policy });
  try {
    const planner = sim.actionSequence!, [job] = Object.values(sim.world.life!.jobs);
    expect(job).toBeDefined();
    const actor = sim.world.citizens[job!.actorId]!;
    const marketAtWork = Object.keys(sim.world.life!.markets).find(id => id === job!.workplaceId);
    const offerMarket = marketAtWork ?? Object.keys(sim.world.life!.markets)[0]!;
    const actorAtMarket = { ...actor, position: sim.world.buildings[offerMarket]!.position };
    const shift: ActionRequest = { actorId: actor.id, type: 'work', source: 'routine', targetId: job!.workplaceId,
      earliestStart: sim.world.time + 60, priorityTier: 4, utilityScore: 100 };
    const offer: ActionRequest = { actorId: actor.id, type: 'buy-food', source: 'pns', targetId: offerMarket,
      earliestStart: sim.world.time + 20, priorityTier: 4, utilityScore: 90 };
    const rng = sim.rng.snapshot(), snapshot = serializeSave(sim.snapshot());
    expect(planner.prepare(sim.world, actorAtMarket, [], [shift, offer])).toEqual([shift, offer]);
    const before = planner.inspect(actor.id)!;
    const shiftRows = before.steps.filter(step => step.dependencies.includes(`shift:${actor.id}`));
    const offerRow = before.steps.find(step => step.dependencies.includes(`offer:${offerMarket}`))!;
    expect(shiftRows.length).toBeGreaterThan(0);
    expect(offerRow.dependencies).toEqual([`offer:${offerMarket}`]);
    expect(shiftRows.every(step => !step.dependencies.includes(`offer:${offerMarket}`))).toBe(true);

    const laterOffer = { ...offer, earliestStart: offer.earliestStart! + 5 };
    expect(planner.prepare(sim.world, actorAtMarket, [], [shift, laterOffer])).toEqual([shift, laterOffer]);
    const after = planner.inspect(actor.id)!;
    expect(after.steps.map(step => step.id)).toEqual(before.steps.map(step => step.id));
    expect(after.changedStepIds).toEqual([offerRow.id]);
    expect(after.reusedStepIds).toEqual(shiftRows.map(step => step.id));
    expect(after.steps.filter(step => after.reusedStepIds.includes(step.id))).toEqual(shiftRows);
    expect(after.steps.find(step => step.id === offerRow.id)!.request).toEqual(laterOffer);
    expect(planner.metrics()).toMatchObject({ stepsRevalidated: 1, dependencyChanges: 1, stepsInChangedSequences: before.steps.length });
    expect(sim.rng.snapshot()).toEqual(rng);
    expect(serializeSave(sim.snapshot())).toBe(snapshot);
  } finally { sim.dispose(); }
});

it('traces an autonomous prepared chain with three actual action kinds and records non-work reuse', () => {
  const trace = observe('trace');
  expect(trace.status).toBe('PASSED');
  const chain = trace.autonomousChains[0];
  expect(chain.verifiedTypes).toHaveLength(3);
  expect(chain.steps).toHaveLength(3);
  expect(chain.laterDecisions.length).toBeGreaterThan(0);
  expect(trace.reuse.nonWorkNumerator).toBeGreaterThan(0);
  expect(trace.reuse.denominator).toBe(trace.metrics.decisions);
}, 65_000);

it('resumes an autonomous paid journey and its future actions in a fresh process without repeating a fee', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'blackwater-143-sequence-'));
  try {
    const prepare = observe('prepare', '--directory', directory, '--population', '30');
    const replay = observe('replay', '--directory', directory, '--population', '30');
    expect(replay.processId).not.toBe(prepare.processId);
    expect(replay.boundary.active).toMatchObject({ type: 'travel', state: 'active' });
    expect(prepare.boundary.journey.progressMeters).toBeGreaterThan(0);
    expect(prepare.boundary.planned).toContainEqual(expect.objectContaining({ id: replay.boundary.active.parentIntentId, state: 'planned' }));
    expect(prepare.boundary.derived).toContainEqual(expect.objectContaining({ kind: 'work' }));
    expect(replay.restored).toEqual(prepare.restored);
    expect(replay.result).toEqual(prepare.result);
    expect(replay.result.final.fees).toHaveLength(1);
    expect(replay.result.outcomes).toHaveLength(1);
  } finally { await rm(directory, { force: true, recursive: true }); }
}, 125_000);
