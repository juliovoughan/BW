import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { assertWorldIntegrity, freshFoodQuantity, serializeSave, type ActionFailure, type WorldCommand } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { argumentsMap } from '../../apps/tools/src/arguments';
import { assertConserved, conservedTotals, sourceProvenance } from '../benchmark/phase05-common';

const actorId = 'npc-00003', marketId = 'work-coast-0001';
const sim = Simulation.create({ workload: 'phase12', seed: 'personal-goal-action-levels', population: 10 });
const { world } = sim, initial = conservedTotals(world);
const buyer = world.citizens[actorId]!, market = world.buildings[marketId]!;
const funds = world.accounts[buyer.accountId]!.balanceCents;
const commit = (commands: WorldCommand[]) => {
  const id = `phase14-arp-intervention:${world.revision}`;
  assert.deepEqual(sim.resolver.resolve([{ id, source: 'phase14-arp-intervention', priority: 100, commands }]), { accepted: [id], rejected: [] });
};
const remove = (fromId: string, quantity: number): WorldCommand[] => quantity > 0
  ? [{ type: 'food.transfer', fromId, toId: 'world', goodId: 'bread', quantity }] : [];
commit([{ type: 'entity.move', actorId, to: market.position, reason: 'Prepare both arms at the counter' },
  { type: 'citizen.update', citizenId: actorId, patch: { activity: { kind: 'idle', startedAt: world.time, until: world.time }, nextDecisionAt: world.time + 720 } },
  ...remove(marketId, freshFoodQuantity(world, marketId, 'bread')), ...remove(actorId, freshFoodQuantity(world, actorId, 'bread'))]);
for (let i = 0; i < 3; i++) {
  const failure: ActionFailure = { id: `phase14-observed-stockout:${i}`, actorId, at: world.time, action: 'eat', level: 4, priority: 'HIGH',
    perceivedReason: 'ITEM_UNAVAILABLE', trueReason: 'ITEM_UNAVAILABLE', perceivedTargetId: marketId, observableByActor: true };
  assert(sim.recovery.recordFailure(failure));
}
assertWorldIntegrity(world);
assertConserved(world, initial);
const checkpoint = sim.snapshot();
const hash = (s: Simulation) => createHash('sha256').update(serializeSave(s.snapshot())).digest('hex');
const initialSha256 = hash(sim);
sim.dispose();

function isolate(coordinateRetry: boolean) {
  const branch = Simulation.fromSave(checkpoint);
  try {
    assert.equal(hash(branch), initialSha256);
    if (coordinateRetry) branch.actions!.setFailurePlanner(failure => branch.recovery.prepareFailure(failure));
    const intentResult = branch.actions!.request({ actorId, type: 'buy-food', targetId: marketId, goodId: 'bread', quantity: 1,
      priorityTier: 5, utilityScore: 120, source: 'personal-goal' });
    assert(intentResult.intentId);
    const queue = () => branch.world.citizens[actorId]!.actionQueue?.intents.find(x => x.id === intentResult.intentId);
    for (let i = 0; i < 5 && queue()?.state !== 'suspended'; i++) branch.advance(1, { interruptible: false });
    const at = branch.world.time, current = queue(), memory = branch.recovery.actor(actorId)?.failures.at(-1);
    assert(current?.suspension && memory);
    assert.equal(current.suspension.reason, 'ITEM_UNAVAILABLE');
    assert.equal(memory.reason, 'ITEM_UNAVAILABLE');
    assert.equal(memory.repetitions, 4);
    assert.equal(freshFoodQuantity(branch.world, marketId, 'bread'), 0);
    assert.equal(freshFoodQuantity(branch.world, actorId, 'bread'), 0);
    assert.equal(branch.world.accounts[buyer.accountId]!.balanceCents, funds);
    assertWorldIntegrity(branch.world);
    assertConserved(branch.world, initial);
    assert.deepEqual(branch.bus.errors, []);
    return { coordinateRetry, at, intentId: current.id, intentRetryAt: current.suspension.retryAt,
      arpRetryAt: memory.retryAt, repetitions: memory.repetitions, reason: memory.reason, condition: memory.condition,
      latestFailureId: memory.id, finalSha256: hash(branch) };
  } finally { branch.dispose(); }
}

const control = isolate(false), coordinated = isolate(true);
assert.equal(control.at, coordinated.at);
assert.equal(control.intentId, coordinated.intentId);
assert.equal(control.latestFailureId, coordinated.latestFailureId);
assert.equal(control.arpRetryAt, coordinated.arpRetryAt);
assert(control.intentRetryAt < control.arpRetryAt);
assert.equal(coordinated.intentRetryAt, coordinated.arpRetryAt);
const data = { status: 'PASSED', source: await sourceProvenance(), command: process.argv,
  scope: 'Same Phase12 hash at origin; only existing staged ARP failure planner is enabled in diagnostic treatment. No physical change to stock or payment.',
  actorId, marketId, initialSha256, control, coordinated };
const output = argumentsMap().get('output');
if (output) await writeFile(output, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify(data));
