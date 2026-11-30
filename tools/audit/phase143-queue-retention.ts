import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { actionTerminal, assertWorldIntegrity, CheckpointStore, freshFoodQuantity, MAX_ACTION_QUEUE, serializeSave,
  type WorldCommand } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { argumentsMap } from '../../apps/tools/src/arguments';
import { NodeCheckpointStorage, nodeSha256 } from '../storage/node';

const actorId = 'npc-00003', marketId = 'work-coast-0001', goalId = 'queue-retention-provision';
const seed = 'personal-goal-action-levels';
type Boundary = 'before-ack' | 'after-ack';
const citizen = (sim: Simulation) => sim.world.citizens[actorId]!;
const goal = (sim: Simulation) => sim.world.autonomy!.actors[actorId]!.goals[goalId]!;
const intents = (sim: Simulation) => citizen(sim).actionQueue?.intents ?? [];
const marketAccount = (sim: Simulation) => sim.world.buildings[marketId]!.accountId;
const bread = (sim: Simulation, owner: string) => freshFoodQuantity(sim.world, owner, 'bread');
const cash = (sim: Simulation, account: string) => sim.world.accounts[account]!.balanceCents;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

function stopAt(sim: Simulation, reason: string, reached: () => boolean): void {
  // Stop after a complete scheduler callback and its resolver/event effects.
  // The persistence operation itself takes place outside task dispatch.
  const result = sim.scheduler.advanceTo(sim.world.time + 10, {
    onTime: at => { sim.world.time = at; },
    shouldInterrupt: () => reached() ? reason : undefined,
  });
  assert.equal(result.reason, reason);
  assert.equal(sim.bus.isDispatching, false);
}

function park(sim: Simulation, index: number, utilityScore = 1) {
  return sim.actions!.request({
    actorId, type: 'rest', source: 'system', priorityTier: 4, utilityScore,
    purpose: `retention-fill:${index}`, earliestStart: sim.world.time + 180,
  });
}

function capture(sim: Simulation, resultId: string) {
  assertWorldIntegrity(sim.world);
  assert.deepEqual(sim.bus.errors, []);
  const snapshot = sim.snapshot(), portable = serializeSave(snapshot), buyerAccount = citizen(sim).accountId;
  const retained = intents(sim).some(intent => intent.id === resultId && intent.state === 'completed');
  let withoutResult = portable;
  if (retained) {
    const detachedQueue = snapshot.world.citizens[actorId]!.actionQueue!;
    detachedQueue.intents = detachedQueue.intents.filter(intent => intent.id !== resultId);
    withoutResult = serializeSave(snapshot);
  }
  return {
    at: sim.world.time, goalStatus: goal(sim).status, goalStep: goal(sim).step,
    goalReference: goal(sim).plan[0]!.referenceId ?? null, stepStatus: goal(sim).plan[0]!.status,
    liveIntents: intents(sim).filter(intent => !actionTerminal(intent)).map(intent => intent.id),
    terminalIntents: intents(sim).filter(actionTerminal).map(intent => intent.id),
    retained,
    owned: bread(sim, actorId), stock: bread(sim, marketId),
    balance: cash(sim, buyerAccount), marketBalance: cash(sim, marketAccount(sim)),
    purchases: sim.world.transactions.filter(tx => tx.from === buyerAccount
      && tx.to === marketAccount(sim) && tx.reason.startsWith('Purchase: bread ')),
    portableVersion: snapshot.formatVersion, bytes: Buffer.byteLength(portable), sha256: digest(portable),
    bytesWithoutResult: Buffer.byteLength(withoutResult), sha256WithoutResult: digest(withoutResult),
    rngSha256: digest(JSON.stringify(snapshot.rng)), schedulerSha256: digest(JSON.stringify(snapshot.scheduler)),
  };
}

function acknowledge(sim: Simulation): void {
  stopAt(sim, 'goal acknowledged before terminal pruning', () => goal(sim).status === 'completed');
}

function pruneAfterAck(sim: Simulation, resultId: string) {
  sim.advance(1, { interruptible: false });
  const first = intents(sim).find(intent => intent.purpose === 'retention-fill:0');
  assert(first);
  assert.deepEqual(park(sim, 0, 2), { outcome: 'deduplicated', intentId: first.id });
  const final = capture(sim, resultId);
  assert.equal(final.retained, false, 'acknowledged result is eligible for later pruning');
  assert.equal(final.goalStatus, 'completed');
  assert.equal(final.goalReference, resultId);
  assert.equal(final.liveIntents.length, MAX_ACTION_QUEUE);
  return final;
}

type State = ReturnType<typeof capture>;
type Evidence = {
  resultId: string;
  pressure: { admitted: string; rejectedAtLiveCapacity: boolean; physicalEntries: number };
  boundaries: Record<Boundary, State>;
  final: State;
};

function assertSinglePurchase(state: State, initial: State): void {
  assert.deepEqual(state.purchases, initial.purchases, 'checkout must never be repeated after payment');
  for (const field of ['owned', 'stock', 'balance'] as const) {
    assert.equal(state[field], initial[field], `checkout effect changed on ${field}`);
  }
  // At a later minute ordinary scheduled activity can also debit the shop.
  if (state.at === initial.at) assert.equal(state.marketBalance, initial.marketBalance);
}

async function prepare(directory: string, store: CheckpointStore, legacyEviction: boolean): Promise<Evidence> {
  const sim = Simulation.create({ workload: 'phase13', population: 10, seed });
  try {
    const startingBread = bread(sim, actorId);
    const commands: WorldCommand[] = [
      { type: 'entity.move', actorId, to: { ...sim.world.buildings[marketId]!.position }, reason: 'Phase 14.3 checkout audit at counter' },
      { type: 'citizen.update', citizenId: actorId, patch: { nextDecisionAt: 540 } },
      ...(startingBread ? [{ type: 'food.transfer' as const, fromId: actorId, toId: 'world', goodId: 'bread', quantity: startingBread }] : []),
    ];
    assert.deepEqual(sim.resolver.resolve([{ id: 'phase143-retention:setup', source: 'audit', priority: 100, commands }]).rejected, []);
    assert(sim.autonomy!.assignGoal(actorId, 'provision', { id: goalId, targetId: marketId, priority: 100 }).ok);
    const initialBalance = cash(sim, citizen(sim).accountId), initialMarketBalance = cash(sim, marketAccount(sim)), initialStock = bread(sim, marketId);
    stopAt(sim, 'checkout committed before goal acknowledgement',
      () => intents(sim).some(intent => intent.type === 'buy-food' && intent.state === 'completed'));
    const result = intents(sim).find(intent => intent.type === 'buy-food' && intent.state === 'completed')!;
    const initial = capture(sim, result.id);
    assert.equal(result.source, 'personal-goal');
    assert.equal(initial.goalReference, result.id);
    assert.equal(initial.goalStatus, 'active');
    assert.equal(initial.stepStatus, 'running');
    assert.equal(initial.purchases.length, 1);
    assert.equal(initial.owned, 3);
    assert.equal(initialStock - initial.stock, 3);
    assert.equal(initialBalance - initial.balance, initial.purchases[0]!.amountCents);
    assert.equal(initial.marketBalance - initialMarketBalance, initial.purchases[0]!.amountCents);

    for (let index = 0; index < MAX_ACTION_QUEUE - 1; index++) assert.equal(park(sim, index).outcome, 'created');
    assert.equal(intents(sim).length, MAX_ACTION_QUEUE);
    const admitted = park(sim, MAX_ACTION_QUEUE - 1);
    assert.equal(admitted.outcome, 'created', 'a terminal result must not occupy a live admission slot');
    assert(admitted.intentId);
    const pressure = { admitted: admitted.intentId, physicalEntries: intents(sim).length,
      rejectedAtLiveCapacity: park(sim, MAX_ACTION_QUEUE).outcome === 'full' };
    assert(pressure.rejectedAtLiveCapacity);
    const beforeAck = capture(sim, result.id);
    assert.equal(beforeAck.liveIntents.length, MAX_ACTION_QUEUE);
    assert.equal(beforeAck.retained, !legacyEviction, 'capacity pressure removed a terminal result still referenced by an unacknowledged goal');
    assert.equal(beforeAck.goalReference, result.id);
    assert.equal(beforeAck.goalStatus, 'active');
    assert.equal(beforeAck.stepStatus, 'running');
    assertSinglePurchase(beforeAck, initial);
    await sim.checkpoint(store, 'before-ack', { expectedCommit: null });

    acknowledge(sim);
    const afterAck = capture(sim, result.id);
    assert.equal(afterAck.goalReference, result.id);
    assert.equal(afterAck.stepStatus, 'completed');
    assert.equal(afterAck.goalStep, 1);
    assert.equal(afterAck.retained, !legacyEviction);
    assert.equal(afterAck.at, beforeAck.at, 'both checkpoints are separate task boundaries of the same logical minute');
    assertSinglePurchase(afterAck, initial);
    await sim.checkpoint(store, 'after-ack', { expectedCommit: null });

    const final = pruneAfterAck(sim, result.id);
    assertSinglePurchase(final, initial);
    const evidence = { resultId: result.id, pressure, boundaries: { 'before-ack': beforeAck, 'after-ack': afterAck }, final };
    await writeFile(join(directory, 'expected.json'), JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx' });
    return evidence;
  } finally { sim.dispose(); }
}

async function replay(directory: string, store: CheckpointStore, boundary: Boundary) {
  const expected: Evidence = JSON.parse(await readFile(join(directory, 'expected.json'), 'utf8'));
  const sim = await Simulation.fromCheckpoint(store, boundary);
  assert(sim, `checkpoint ${boundary} exists`);
  try {
    const initial = capture(sim, expected.resultId);
    assert.deepEqual(initial, expected.boundaries[boundary], 'hydration preserves exact portable bytes, RNG, scheduler and receipt');
    if (boundary === 'before-ack') {
      acknowledge(sim);
      assert.deepEqual(capture(sim, expected.resultId), expected.boundaries['after-ack'], 'acknowledgement is deterministic after process restart');
    }
    const final = pruneAfterAck(sim, expected.resultId);
    assert.deepEqual(final, expected.final, 'effect and final canonical state agree with uninterrupted execution');
    return { restored: initial, final };
  } finally { sim.dispose(); }
}

const args = argumentsMap();
const output = args.get('directory');
assert(output, 'Use --directory PATH --action prepare|replay [--boundary before-ack|after-ack] [--legacy-eviction true]');
const directory = resolve(output);
const store = new CheckpointStore(new NodeCheckpointStorage(join(directory, 'checkpoints')), nodeSha256, { cacheBytes: 0 });
const action = args.get('action');
if (action === 'prepare') {
  const legacyEviction = args.get('legacy-eviction') === 'true';
  const evidence = await prepare(directory, store, legacyEviction);
  console.log(JSON.stringify({ status: 'PASSED', action, processId: process.pid, seed, legacyEviction, ...evidence }, null, 2));
} else {
  const boundary = args.get('boundary');
  assert(action === 'replay' && (boundary === 'before-ack' || boundary === 'after-ack'), 'Invalid action or checkpoint boundary');
  const evidence = await replay(directory, store, boundary);
  console.log(JSON.stringify({ status: 'PASSED', action, boundary, processId: process.pid, ...evidence }, null, 2));
}
