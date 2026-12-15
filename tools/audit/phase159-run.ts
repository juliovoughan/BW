/**
 * Run: node --expose-gc --max-old-space-size=6400 --import tsx tools/audit/phase159-run.ts [--full] [--resume]
 * No option = 300x3 smoke. --full = 3000x60 and requires a passing smoke on these exact inputs.
 * One forward timeline; after disposal replay selected intervals from immutable on-disk checkpoints.
 * --resume continues after interruption from the last verified checkpoint, not from an estimated hour.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statfsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CheckpointStore } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { sourceProvenance } from '../benchmark/phase05-common';
import { GzipCheckpointStorage } from '../storage/gzip-checkpoint';
import { nodeSha256 } from '../storage/node';
import { inspect, seed, start, step, type Scenario } from './phase159-scenario';

const full = process.argv.includes('--full'), resume = process.argv.includes('--resume');
assert.ok(process.argv.slice(2).every(a => a === '--full' || a === '--resume'));
const population = full ? 3000 : 300, hours = full ? 1440 : 72;
const source = await sourceProvenance();
assert.equal(source.runtimeDirty, false, 'Requires clean tracked runtime');
const hash = createHash('sha256').update(source.runtimeSha256).update(process.version);
for (const file of ['audit/phase159-run', 'audit/phase159-scenario', 'benchmark/phase05-common', 'storage/node', 'storage/gzip-checkpoint'])
  hash.update(readFileSync('tools/' + file + '.ts'));
const identity = hash.digest('hex');
const root = join('artifacts/runs', 'phase159-' + identity.slice(0, 16));
const dir = join(root, full ? 'full' : 'smoke'), journal = join(dir, 'progress.json'), result = join(dir, 'result.json');
if (full) {
  const proof = JSON.parse(readFileSync(join(root, 'smoke/result.json'), 'utf8'));
  assert.ok(proof.identity === identity && proof.status === 'PASSED' && proof.hours === 72 && proof.population === 300);
}
assert.equal(existsSync(journal), resume, 'Use --resume only if the profile has a progress file');
assert.ok(!existsSync(result), 'Already complete; do not overwrite evidence');
mkdirSync(dir, { recursive: true });
const store = new CheckpointStore(new GzipCheckpointStorage(join(dir, 'store')), nodeSha256, { cacheBytes: 0, maxSegmentBytes: 524288 });
const started = performance.now();
function save(path: string, data: unknown) {
  const temp = path + '.' + randomUUID();
  writeFileSync(temp, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', flush: true });
  renameSync(temp, path);
}
function limits() {
  const disk = statfsSync(dir);
  const freeMiB = Math.floor(disk.bavail * disk.bsize / 1048576);
  const peakMiB = Math.ceil(process.resourceUsage().maxRSS / 1024);
  assert.ok(freeMiB > 768 && process.memoryUsage.rss() < 7 * 1024 ** 3 && performance.now() - started < 8 * 3600000,
    'Session resource limit; incomplete. Inspect progress.json and budget before --resume');
  return { freeMiB, peakMiB };
}
async function digest(s: Simulation) {
  const h = createHash('sha256');
  const { bytes } = await s.exportSave({ write(chunk) { h.update(chunk); } }, { chunkBytes: 65536 });
  return { sha256: h.digest('hex'), bytes };
}
async function disabled() {
  const plain = Simulation.create({ workload: 'phase13', seed, population: 30 });
  const w = plain.world, who = Object.keys(w.citizens)[0]!;
  for (const field of [w.spaces, w.households, w.organizations, w.lifeCycle, w.services, w.care,
    w.society!.beliefRevision, w.industry!.water, w.industry!.facilities['industry:forestry']!.machineWear])
    assert.equal(field, undefined);
  const before = await digest(plain);
  assert.equal(plain.injure(who, 1).ok, false);
  assert.equal(plain.industry!.command({ type: 'industry.water-switch', online: false, sequence: 1 }).ok, false);
  assert.deepEqual(await digest(plain), before);
  const copy = Simulation.fromSave(plain.snapshot()); plain.dispose();
  assert.deepEqual(await digest(copy), before); copy.dispose();
  return before;
}
type Digest = Awaited<ReturnType<typeof digest>>;
type Point = { hour: number; slot: string; commitId: string; state: Scenario; digest: Digest };
type Target = { hour: number; digest: Digest; report: ReturnType<typeof inspect> };
type Report = Target & { freeMiB: number; peakMiB: number; elapsedSeconds: number };
type Interval = { from: Point; to: number; checked?: Digest };
interface Progress {
  identity: string; population: number; hours: number; resumes: number[]; last?: Point;
  snapshots: Report[]; windows: Interval[]; disabled: Digest;
}
const p: Progress = resume ? JSON.parse(readFileSync(journal, 'utf8')) :
  { identity, population, hours, resumes: [], snapshots: [], windows: [], disabled: await disabled() };
assert.ok(p.identity === identity && p.population === population && p.hours === hours);
const offset = p.snapshots.at(-1)?.elapsedSeconds ?? 0;
const elapsed = () => Math.round(offset + (performance.now() - started) / 1000);
async function restore(pt: Point) {
  limits();
  assert.equal(await store.storage.active(pt.slot), pt.commitId);
  const s = await Simulation.fromCheckpoint(store, pt.slot);
  assert.ok(s);
  assert.deepEqual(await digest(s), pt.digest, 'Load mismatch at hour ' + pt.hour);
  const ctx = structuredClone(pt.state);
  assert.deepEqual(inspect(s, ctx, pt.hour, pt.hour === hours), p.snapshots.find(r => r.hour === pt.hour)!.report);
  return { s, ctx };
}
// Never truncate the baseline to fit the replay. Cover birth, majority, care, repair,
// restoration, first simulated night, week/month boundaries and final state.
function length(h: number, c: Scenario) {
  if (h === 0) return 1;
  if (h === 1) return 2;
  if (h === c.dry || h === c.cut) return 1;
  if (c.cut && h === c.cut + 23) return 4;
  if ([23, 167, 359, 719, 1079].includes(h)) return 2;
  if (h === hours - (full ? 2 : 24)) return hours - h;
  return 0;
}
async function baseline() {
  if (p.last?.hour === hours) return;
  if (resume) { assert.ok(p.last); p.resumes.push(p.last.hour); }
  const { s, ctx } = p.last ? await restore(p.last) : start(population);
  try {
    for (let h = p.last ? p.last.hour + 1 : 0; h <= hours; h++) {
      limits();
      if (h) step(s, ctx, h);
      const n = length(h, ctx);
      const checkpoint = n || h % (full ? 48 : 24) === 0 || h === hours;
      if (checkpoint || h % 24 === 0 || p.windows.some(w => w.to === h)) {
        const report = inspect(s, ctx, h, h === hours), proof = await digest(s);
        if (checkpoint) {
          const slot = 'h' + h + '-' + randomUUID();
          const { commitId } = await s.checkpoint(store, slot, { expectedCommit: null });
          assert.equal(await store.storage.active(slot), commitId);
          p.last = { hour: h, slot, commitId, state: structuredClone(ctx), digest: proof };
          if (n) p.windows.push({ from: p.last, to: h + n });
        }
        p.snapshots.push({ hour: h, digest: proof, report, elapsedSeconds: elapsed(), ...limits() });
        if (checkpoint) save(journal, p);
        console.log(JSON.stringify({ hour: h, durableHour: p.last?.hour, ...proof, ...limits(), seconds: elapsed() }));
      } else if (!(h % 6)) console.log(JSON.stringify({ hour: h, durableHour: p.last?.hour, seconds: elapsed() }));
    }
  } finally { s.dispose(); }
}
async function replay(interval: Interval) {
  const { s, ctx } = await restore(interval.from);
  try {
    for (let h = interval.from.hour + 1; h <= interval.to; h++) {
      limits(); step(s, ctx, h);
    }
    const target = p.snapshots.find(r => r.hour === interval.to)!;
    const actual = await digest(s);
    assert.deepEqual(actual, target.digest, 'Replay mismatch ending at hour ' + interval.to);
    assert.deepEqual(inspect(s, ctx, interval.to, interval.to === hours), target.report);
    interval.checked = actual; save(journal, p);
    console.log(JSON.stringify({ from: interval.from.hour, to: interval.to, ...actual, ...limits(), seconds: elapsed() }));
  } finally { s.dispose(); }
}
await baseline();
assert.ok(p.windows.some(w => w.to === hours) && p.windows.length >= 7);
for (const window of p.windows) if (!window.checked) { global.gc?.(); await replay(window); }
const windows = p.windows.map(w => ({ from: w.from.hour, to: w.to, load: w.from.digest, resumed: w.checked }));
save(result, { status: 'PASSED', identity, ...source, node: process.version, seed, population, hours,
  resumes: p.resumes, disabled: p.disabled, windows, snapshots: p.snapshots, ...limits(), seconds: elapsed() });
console.log(JSON.stringify({ status: 'PASSED', identity, windows: windows.length, ...p.snapshots.at(-1), seconds: elapsed() }));
