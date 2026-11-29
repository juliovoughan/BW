import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CheckpointStore, ColdHistoryStore, WarmArchiveStore, writePortableSave, type SaveSnapshot } from '@blackwater/core';
import { NodeCheckpointStorage, nodeSha256 } from '../storage/node';
import { confirmedPhase14Evidence } from './phase14-read';

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

interface Mismatch {
  kind: string; at: number; outputSha256: string; bytes: number;
  worldDiff: { autonomy: { actualSha256: string; officialSha256: string } };
  rngDiff: Record<string, unknown>; schedulerDiff: Record<string, unknown>;
}

const [directory, attempt] = process.argv.slice(2);
assert(directory && attempt, 'Usage: phase142-wetland-order.ts OFFICIAL_PHASE13_DIRECTORY FROZEN_REPLAY_TRACE.jsonl');
const { manifest, boundaries } = await confirmedPhase14Evidence(directory);
assert.equal(manifest.status, 'PASSED');
assert.equal(manifest.config.workload, 'phase13');
assert.equal(manifest.config.population, 3000);
assert.equal(manifest.config.seed, 'phase06-endurance-v1');
const before = boundaries.find(row => row.index === 4), after = boundaries.find(row => row.index === 5);
assert(before && after);
const trace = await readFile(attempt, 'utf8');
const mismatch = trace.trim().split('\n').map(line => JSON.parse(line) as Mismatch).filter(item => item.kind === 'boundary-mismatch').at(-1);
assert(mismatch);
assert.equal(mismatch.at, after.time);
assert.deepEqual(mismatch.rngDiff, {});
assert.deepEqual(mismatch.schedulerDiff, {});
const storage = new NodeCheckpointStorage(join(directory, 'checkpoints'));
const store = new CheckpointStore(storage, nodeSha256, { cacheBytes: 0, maxSegmentBytes: manifest.config.segmentBytes });
for (const boundary of [before, after]) assert.equal(await storage.active(boundary.slot), boundary.commitId);
const history = new ColdHistoryStore(storage, nodeSha256);
const warm = new WarmArchiveStore(storage, nodeSha256);
async function portable(save: SaveSnapshot) {
  const hash = createHash('sha256');
  const { bytes } = await writePortableSave(save, { write(chunk) { hash.update(chunk); } }, { history, warm });
  return { sha256: hash.digest('hex'), bytes };
}
const previous = await (async () => {
  const checkpoint = await store.load(before.slot);
  assert(checkpoint?.world.autonomy);
  assert.deepEqual(await portable(checkpoint), { sha256: before.portableSha256, bytes: before.portableBytes });
  return checkpoint.world.autonomy.actors;
})();
const terminal = await store.load(after.slot);
assert(terminal?.world.autonomy);
const native = await portable(terminal);
assert.deepEqual(native, { sha256: after.portableSha256, bytes: after.portableBytes });
const original = terminal.world.autonomy;
assert.equal(digest(original), mismatch.worldDiff.autonomy.officialSha256);
const projected = structuredClone(original);
const reordered = [];
for (const [actorId, actor] of Object.entries(projected.actors)) {
  for (const [goalId, goal] of Object.entries(actor.goals)) {
    const earlier = previous[actorId]?.goals[goalId];
    if (!earlier || Object.hasOwn(earlier, 'targetId') || !Object.hasOwn(goal, 'targetId')) continue;
    const originalKeys = Object.keys(goal);
    const fields = Object.entries(goal).filter(([key]) => key !== 'targetId');
    const lastPersistedKey = fields.reduce((last, [key], index) => Object.hasOwn(earlier, key) ? index : last, -1);
    fields.splice(lastPersistedKey + 1, 0, ['targetId', goal.targetId]);
    const reorderedGoal = Object.fromEntries(fields) as typeof goal;
    const projectedKeys = Object.keys(reorderedGoal);
    if (digest(originalKeys) === digest(projectedKeys)) continue;
    assert.deepEqual(reorderedGoal, goal);
    actor.goals[goalId] = reorderedGoal;
    reordered.push({ actorId, goalId, targetId: goal.targetId, originalKeys, projectedKeys });
  }
}
assert.equal(reordered.length, 11);
assert.deepEqual(projected, original);
assert.equal(digest(projected), mismatch.worldDiff.autonomy.actualSha256);
terminal.world.autonomy = projected;
const replayBytes = await portable(terminal);
assert.deepEqual(replayBytes, { sha256: mismatch.outputSha256, bytes: mismatch.bytes });

const untouched: { targetId?: string; retryAt?: number } = {};
const noKnownWorkplace = (): string | undefined => undefined;
untouched.targetId ??= noKnownWorkplace();
assert(Object.hasOwn(untouched, 'targetId'));
untouched.retryAt = before.time + 1;
const loaded = JSON.parse(JSON.stringify(untouched)) as typeof untouched;
assert(!Object.hasOwn(loaded, 'targetId'));
untouched.targetId ??= 'workplace';
loaded.targetId ??= 'workplace';
assert.deepEqual(untouched, loaded);
assert.notEqual(JSON.stringify(untouched), JSON.stringify(loaded));
const { source, config, runId } = manifest;
console.log(JSON.stringify({ status: 'CONFIRMED_KEY_ORDER_ONLY', source, config, runId, checkpointBefore: before, checkpointAfter: after,
  originalPortable: native, reconstructedReplayPortable: replayBytes, exactByteHashReconstruction: true,
  actorCountBefore: Object.keys(previous).length, actorCountAfter: Object.keys(original.actors).length,
  exactActorIdsPreserved: digest(Object.keys(previous).sort()) === digest(Object.keys(original.actors).sort()),
  comparedValuesEqual: true, reordered, traceSha256: createHash('sha256').update(trace).digest('hex'),
  minimalMechanism: { uninterrupted: JSON.stringify(untouched), restored: JSON.stringify(loaded), valuesEqual: true },
  node: process.version, command: process.argv.slice(1),
  scope: 'Read-only controlled reconstruction using confirmed checkpoints and captured replay bytes. The entire projected portable JSON digest matches the divergent replay; exactly eleven fields move position and no JSON values change. No save or runtime modified.' }, null, 2));
