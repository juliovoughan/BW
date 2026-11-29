import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { assertWorldIntegrity, CheckpointStore } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { assertConserved, sourceProvenance } from '../benchmark/phase05-common';
import { GzipCheckpointStorage } from '../storage/gzip-checkpoint';
import { NodeCheckpointStorage, nodeSha256 } from '../storage/node';
import { confirmedPhase14Evidence } from './phase14-read';

const args = argumentsMap();
const path = args.get('directory');
assert(path, 'Use --directory RUN [--day N]');
const directory = resolve(path);
const { manifest, boundaries } = await confirmedPhase14Evidence(directory);
const day = args.has('day') ? integerArgument(args, 'day', 0) : manifest.boundary.index;
const boundary = boundaries.find(entry => entry.index === day);
assert(boundary, 'Requested boundary was not confirmed');
const source = await sourceProvenance();
assert.equal(source.runtimeSha256, manifest.source.runtimeSha256);
const Storage = manifest.config.checkpointEncoding === 'gzip-v1' ? GzipCheckpointStorage : NodeCheckpointStorage;
const adapter = new Storage(join(directory, 'checkpoints'));
const store = new CheckpointStore(adapter, nodeSha256, { cacheBytes: 0, maxSegmentBytes: manifest.config.segmentBytes });
const started = performance.now();
assert.equal(await adapter.active(boundary.slot), boundary.commitId);
const restored = await Simulation.fromCheckpoint(store, boundary.slot);
assert(restored);
try {
  assert.equal(restored.world.time, boundary.time);
  assert.equal(restored.world.revision, boundary.revision);
  assertWorldIntegrity(restored.world);
  assertConserved(restored.world, manifest.initialTotals);
  assert.deepEqual(restored.bus.errors, []);
  const hash = createHash('sha256');
  const written = await restored.exportSave({ write(chunk) { hash.update(chunk); } });
  const sha256 = hash.digest('hex');
  assert.equal(sha256, boundary.portableSha256);
  assert.equal(written.bytes, boundary.portableBytes);
  console.log(JSON.stringify({ status: 'PASSED', runId: manifest.runId, directory, source, day, at: boundary.time,
    commitId: boundary.commitId, sha256, bytes: written.bytes, elapsedMs: performance.now() - started }));
} finally {
  restored.dispose();
}
