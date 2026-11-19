/** Read confirmed checkpoint components, then reproduce the completion collision
 * in a separate one-NPC simulation. Run from the frozen Phase 10 repository root.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [directory, day = '6'] = process.argv.slice(2);
assert(directory, 'Provide the endurance directory and checkpoint day');
const { CheckpointStore } = await fromRoot('packages/core/src/storage/index.ts');
const { NodeCheckpointStorage, nodeSha256 } = await fromRoot('tools/storage/node.ts');
const { Simulation } = await fromRoot('packages/simulation/src/runtime.ts');
const { assertWorldIntegrity } = await fromRoot('packages/core/src/validation.ts');
const { assertConserved, conservedTotals, sourceProvenance } = await fromRoot('tools/benchmark/phase05-common.ts');

function fromRoot(path) {
  return import(pathToFileURL(resolve(path)).href);
}

async function diagnoseCheckpoint() {
  const manifest = JSON.parse(readFileSync(join(directory, 'progress.json'), 'utf8'));
  assert(manifest.completedDays >= Number(day), 'Requested day has not been confirmed');
  const block = 'block-' + String(Number(day)).padStart(7, '0') + '.json';
  const matches = readdirSync(join(directory, 'attempts')).flatMap(name => {
    try {
      return [JSON.parse(readFileSync(join(directory, 'attempts', name, block), 'utf8')).boundary];
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  });
  assert.equal(matches.length, 1, 'Day must identify one unambiguous checkpoint');
  const boundary = matches[0];
  assert.equal(boundary.time, manifest.startTime + Number(day) * 1440);
  const storage = new NodeCheckpointStorage(join(directory, 'checkpoints'));
  assert.equal(await storage.active(boundary.slot), boundary.commitId);
  const store = new CheckpointStore(storage, nodeSha256, {
    cacheBytes: 0, maxSegmentBytes: manifest.config.segmentBytes,
  });
  async function readComponent(path) {
    const component = await store.readPath(boundary.slot, ['world', ...path], { commitId: boundary.commitId });
    assert.equal(component.epoch.time, boundary.time);
    return component.value;
  }
  const [citizens, inventories, goods, actors] = await Promise.all([
    readComponent(['citizens']), readComponent(['life', 'inventories']),
    readComponent(['life', 'goods']), readComponent(['recovery', 'actors']),
  ]);
  let eating = 0, eatingWithFood = 0;
  const matched = [];
  for (const citizen of Object.values(citizens)) {
    const activity = citizen.activity;
    if (activity.kind !== 'eating') continue;
    eating++;
    const held = Object.entries(inventories[citizen.id] ?? {})
      .filter(([id, amount]) => amount > 0 && (goods[id]?.nutrition ?? 0) >= 10);
    if (!held.length) continue;
    eatingWithFood++;
    const recovery = actors[citizen.id];
    const goal = recovery?.subgoals.find(goal => goal.status === 'waiting' && goal.purpose === 'food'
      && ['consume-owned', 'buy-known'].includes(goal.route?.kind));
    if (!goal || recovery.nextAt !== activity.until || citizen.nextDecisionAt !== activity.until
      || recovery.updatedAt !== activity.startedAt) continue;
    matched.push({
      id: citizen.id, hunger: citizen.needs.hunger, region: citizen.position.regionId,
      minutesSincePopulationUpdate: boundary.time - citizen.lastUpdateAt, held, activity,
      lastUpdateAt: citizen.lastUpdateAt, recoveryNextAt: recovery.nextAt,
      route: goal.route.kind, lastRecoveryDecision: recovery.lastDecision,
    });
  }
  matched.sort((a, b) => b.minutesSincePopulationUpdate - a.minutesSincePopulationUpdate);
  return {
    boundary, source: manifest.source, eating, eatingWithFood, sharedDueTickWithHeldFood: matched.length,
    matchedStoredHungerAtLeast90: matched.filter(c => c.hunger >= 90).length,
    matchedUnupdatedForAtLeast480Minutes: matched.filter(c => c.minutesSincePopulationUpdate >= 480).length,
    examples: matched.slice(0, 6),
    method: 'Detached, content-verified components from one confirmed commit. Match an eating actor with carried edible food and a waiting food recovery route when both decision timestamps equal the ordinary meal end and the ARP update equals its start. This is a snapshot of a scheduling signature. The separate controlled run traces the actual replacement.',
  };
}

function reproduce() {
  const simulation = Simulation.create({ workload: 'phase10', population: 1, seed: 'food10-recovery-completion' });
  const { world } = simulation;
  const actorId = 'npc-00001', now = world.time;
  const initial = conservedTotals(world);
  try {
    const result = simulation.resolver.resolve([{
      id: 'meal-repro-setup', source: 'diagnostic', priority: 100, commands: [{
        type: 'citizen.update', citizenId: actorId, patch: {
          needs: { ...world.citizens[actorId].needs, hunger: 96 },
          activity: { kind: 'idle', startedAt: now, until: now + 1 }, nextDecisionAt: now + 1,
        },
      }],
    }]);
    assert.deepEqual(result.rejected, []);
    assert.equal(simulation.recovery.recordFailure({
      id: 'meal-repro-stockout-history', actorId, at: now, action: 'eat', level: 5, priority: 'CRITICAL',
      trueReason: 'ITEM_UNAVAILABLE', perceivedReason: 'ITEM_UNAVAILABLE', observableByActor: true,
    }), true);
    const trace = [];
    for (const minutes of [0, 1, 19, 1, 19, 1, 20, 20]) {
      if (minutes) simulation.advance(minutes, { interruptible: false });
      const citizen = world.citizens[actorId], recovery = world.recovery.actors[actorId];
      const counts = simulation.recovery.metrics();
      trace.push({
        at: world.time, activity: { ...citizen.activity }, nextDecisionAt: citizen.nextDecisionAt,
        recoveryNextAt: recovery?.nextAt, hunger: citizen.needs.hunger,
        carriedBread: world.life.inventories[actorId]?.bread ?? 0, consumedUnits: world.life.stats.consumed,
        selectedRoute: recovery?.subgoals[0]?.route?.kind, mealRecoveriesCompleted: counts.completed,
        recoveryExecutions: counts.executions,
      });
    }
    assertWorldIntegrity(world);
    assertConserved(world, initial);
    return {
      setup: 'One resident in a new Phase 10 world. Fixture sets hunger to 96 and records a prior edible-stock failure with the documented ARP API. Existing owned bread satisfies the later recovery route.',
      trace, conserved: true, integrity: true,
    };
  } finally {
    simulation.dispose();
  }
}

const checkpoint = await diagnoseCheckpoint();
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const runtime = await sourceProvenance();
const reproduction = reproduce();
console.log(JSON.stringify({ at: new Date().toISOString(), fixtureRevision: revision, fixtureRuntime: runtime, checkpoint, reproduction }, null, 2));
