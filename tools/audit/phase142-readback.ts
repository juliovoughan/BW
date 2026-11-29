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
assert(path, 'Use --directory RUN [--day N] [--through-day N]');
const directory = resolve(path);
const { manifest, boundaries } = await confirmedPhase14Evidence(directory);
const day = args.has('day') ? integerArgument(args, 'day', 0) : manifest.boundary.index;
const boundary = boundaries.find(entry => entry.index === day);
assert(boundary, 'Requested boundary was not confirmed');
const throughDay = args.has('through-day') ? integerArgument(args, 'through-day', day) : day;
const through = boundaries.find(entry => entry.index === throughDay);
assert(through && throughDay >= day, 'Advance target must be a confirmed boundary at or after the restored checkpoint');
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
  const verified = [];
  for (const expected of boundaries.filter(entry => entry.index >= day && entry.index <= throughDay)) {
    while (restored.world.time < expected.time) {
      const advanced = Math.min(manifest.config.turnMinutes, expected.time - restored.world.time);
      const { to, from } = restored.advance(advanced, { interruptible: false });
      assert.equal(to - from, advanced);
    }
    assert.equal(restored.world.time, expected.time);
    assert.equal(restored.world.revision, expected.revision);
    assertWorldIntegrity(restored.world);
    assertConserved(restored.world, manifest.initialTotals);
    assert.deepEqual(restored.bus.errors, []);
    const hash = createHash('sha256');
    const written = await restored.exportSave({ write(chunk) { hash.update(chunk); } });
    const sha256 = hash.digest('hex');
    assert.equal(sha256, expected.portableSha256);
    assert.equal(written.bytes, expected.portableBytes);
    verified.push({ day: expected.index, at: expected.time, checkpointCommit: expected.commitId, sha256, bytes: written.bytes });
  }
  console.log(JSON.stringify({ status: 'PASSED', runId: manifest.runId, directory, source, day, at: boundary.time,
    throughDay, verified, elapsedMs: performance.now() - started }));
} finally {
  restored.dispose();
}
