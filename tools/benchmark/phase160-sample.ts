/** One fresh worker. See phase160.ts for the matched-process protocol. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { CheckpointStore } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { inspect, seed, start, step, type Scenario } from '../audit/phase159-scenario';
import { GzipCheckpointStorage } from '../storage/gzip-checkpoint';
import { nodeSha256 } from '../storage/node';
import evidence from '../../artifacts/phases/phase-15/15.9-integration/smoke-evidence.json' with { type: 'json' };
import controls from '../../artifacts/phases/phase-16/16.0-baseline/controls.json' with { type: 'json' };

const check = process.argv[2] === 'check';
const hours = check ? 3 : 72;
const points = controls.filter(p => p.hour <= hours);
const windows = evidence.restoreWindows.filter(w => w.to <= hours);
assert.equal(seed, evidence.seed);
assert.equal(evidence.population, 300);
assert.equal(evidence.hours, 72);
assert.equal(controls.length, 12);
assert.equal(controls.at(-1)!.sha256, evidence.finalStateSha256);
assert.equal(windows.length, check ? 3 : 7);
for (const w of windows) {
  assert.equal(points.find(p => p.hour === w.from)?.sha256, w.loadSha256);
  assert.equal(points.find(p => p.hour === w.to)?.sha256, w.restoredSha256);
}

async function verify(s: Simulation, ctx: Scenario, hour: number) {
  const report = inspect(s, ctx, hour, hour === 72);
  if (hour === 72) assert.deepEqual(report, evidence.observed);
  const hash = createHash('sha256');
  const { bytes } = await s.exportSave({ write(chunk) { hash.update(chunk); } }, { chunkBytes: 65536 });
  const digest = { hour, sha256: hash.digest('hex'), bytes };
  assert.deepEqual(digest, points.find(p => p.hour === hour), 'Save diverged at h' + hour);
  return { ...digest, reportSha256: createHash('sha256').update(JSON.stringify(report)).digest('hex') };
}

function warmup() {
  const { s, ctx } = start(300);
  try { step(s, ctx, 1); } finally { s.dispose(); }
}

async function measure(directory: string) {
  const store = new CheckpointStore(new GzipCheckpointStorage(directory), nodeSha256,
    { cacheBytes: 0, maxSegmentBytes: 524288 });
  const checkpoints: { slot: string; commitId: string; ctx: Scenario; proof: Awaited<ReturnType<typeof verify>> }[] = [];
  const latency: { hour: number; saveMs: number; restoreMs: number }[] = [];
  warmup();
  global.gc!();

  let stepWallMs = 0, stepCpuUs = 0;
  async function forward() {
    const { s, ctx } = start(300);
    try {
      for (let hour = 0; hour <= hours; hour++) {
        if (hour) {
          const cpu = process.cpuUsage(), t = performance.now();
          step(s, ctx, hour);
          stepWallMs += performance.now() - t;
          const delta = process.cpuUsage(cpu);
          stepCpuUs += delta.user + delta.system;
        }
        if (!points.some(p => p.hour === hour)) continue;
        const proof = await verify(s, ctx, hour), slot = 'h' + hour;
        const t = performance.now();
        const { commitId } = await s.checkpoint(store, slot, { expectedCommit: null });
        latency.push({ hour, saveMs: performance.now() - t, restoreMs: 0 });
        checkpoints.push({ slot, commitId, ctx: structuredClone(ctx), proof });
      }
    } finally { s.dispose(); }
  }
  await forward();

  assert.equal(checkpoints.length, points.length);
  for (const [i, point] of checkpoints.entries()) {
    global.gc!();
    assert.equal(await store.storage.active(point.slot), point.commitId);
    const ctx = point.ctx, from = point.proof.hour;
    const t = performance.now();
    const restored = await Simulation.fromCheckpoint(store, point.slot);
    latency[i]!.restoreMs = performance.now() - t;
    assert.ok(restored);
    try {
      assert.deepEqual(await verify(restored, ctx, from), point.proof);
      const window = windows.find(w => w.from === from);
      if (!window) continue;
      for (let h = from + 1; h <= window.to; h++) step(restored, ctx, h);
      const replay = await verify(restored, ctx, window.to);
      assert.deepEqual(replay, checkpoints.find(p => p.proof.hour === window.to)!.proof);
    } finally { restored.dispose(); }
  }
  return {
    hours, proofs: checkpoints.map(p => p.proof), replays: windows.map(({ from, to }) => ({ from, to })),
    stepWallMsPerDay: stepWallMs * 24 / hours, stepCpuMsPerDay: stepCpuUs * 24 / hours / 1000,
    peakRssMiB: process.resourceUsage().maxRSS / 1024, latency,
  };
}
export type Sample = Awaited<ReturnType<typeof measure>>;

assert.ok(global.gc && (check || process.argv[2] === 'measure'), 'Use npm run benchmark:phase160');
await mkdir('artifacts/runs', { recursive: true });
const directory = await mkdtemp('artifacts/runs/phase160-private-');
try { console.log(JSON.stringify(await measure(directory))); }
finally { await rm(directory, { recursive: true, force: true }); }
