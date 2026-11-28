import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, open, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { Simulation } from '@blackwater/simulation';
import { assertWorldIntegrity } from '@blackwater/core';
import { argumentsMap } from '../../apps/tools/src/arguments';
import { assertConserved, conservedTotals, sourceProvenance } from '../benchmark/phase05-common';
import { attachPhase12Observer } from './phase12-observer';
import { attachPhase14FoodTravel } from './phase14-food-travel';

interface ReferenceRow {
  seed: string; variant: 'phase12' | 'depth1' | 'depth3' | 'depth5'; population: number; days: number;
  save: { sha256: string; bytes: number }; totals: { physicalStarts: number }; turns: { at: number; physicalStarts: number }[];
}
const args = argumentsMap(), output = args.get('output'), official = args.get('official-directory');
assert(output && official, 'Use --output NEW_JSON --official-directory PATH [--resume true]');
for (const mode of ['phase12', 'phase13']) {
  const progress = JSON.parse(await readFile(join(official, mode, 'progress.json'), 'utf8'));
  assert(progress.status === 'PASSED' && progress.boundary.time === 7620 && progress.config.population === 3000,
    'The official Phase 14.1 pair must be complete before this retrospective comparison');
}
const referencePath = 'artifacts/phases/phase-13/planning-depth-comparison.json';
const bytes = await readFile(referencePath), reference = JSON.parse(bytes.toString('utf8')) as { source: { runtimeSha256: string }; rows: ReferenceRow[] };
const source = await sourceProvenance();
assert.equal(source.runtimeSha256, reference.source.runtimeSha256);
const cases = reference.rows.filter(row => row.variant === 'phase12' || row.variant === 'depth3');
assert.equal(cases.length, 10);
const instrumentedFiles = [
  'tools/audit/phase14-historical-travel.ts', 'tools/audit/phase14-food-travel.ts', 'tools/audit/phase12-observer.ts', 'tools/audit/phase11-observer.ts',
];
const instrumentation = Object.fromEntries(await Promise.all(instrumentedFiles.map(async path =>
  ([path, createHash('sha256').update(await readFile(path)).digest('hex')]))));
const identity = { runtimeSha256: source.runtimeSha256, referenceSha256: createHash('sha256').update(bytes).digest('hex'),
  instrumentation, node: process.version };
const journal = output + '.cases.jsonl';
await mkdir(dirname(resolve(output)), { recursive: true });

const increase = (map: Record<string, number>, key: string) => (map[key] = (map[key] ?? 0) + 1);
async function caseRun(historical: ReferenceRow) {
  const sim = Simulation.create({ seed: historical.seed, population: historical.population,
    workload: historical.variant === 'phase12' ? 'phase12' : 'phase13', actionPlanningLimit: 3 });
  const baseline = attachPhase12Observer(sim), initial = conservedTotals(sim.world);
  const startByPurpose: Record<string, number> = {}, startByPurposeAndSource: Record<string, number> = {}, terminalByPurpose: Record<string, number> = {};
  const accepted = new Set<string>(), moved = new Set<string>();
  const times: { at: number; physicalStarts: number }[] = [];
  const foodTravel = attachPhase14FoodTravel(sim, (channel, raw) => {
    if (channel !== 'travel') return;
    const row = raw as { stage: string; journeyId: string; purpose: string; parentSource?: string; intentSource?: string };
    if (row.stage === 'accepted-leg') {
      assert(!accepted.has(row.journeyId));
      accepted.add(row.journeyId);
    } else if (row.stage === 'first-positive-progress') {
      assert(accepted.has(row.journeyId) && !moved.has(row.journeyId));
      moved.add(row.journeyId);
      increase(startByPurpose, row.purpose);
      increase(startByPurposeAndSource, `${row.purpose}|${row.parentSource ?? row.intentSource ?? 'unattributed'}`);
    } else if (row.stage === 'arrived' || row.stage === 'cancelled') increase(terminalByPurpose, `${row.purpose}|${row.stage}`);
  }, new Set());
  try {
    for (const hour of historical.turns) {
      const result = sim.advance(60, { interruptible: false });
      assert.equal(result.to, hour.at);
      const observer = foodTravel.interval(), original = baseline.interval().movement.startedMovement;
      assert.equal(observer.observerFaults.length, 0);
      assert.equal(observer.counters.legsFirstPositiveProgress ?? 0, original);
      assert.equal(original, hour.physicalStarts);
      times.push({ at: hour.at, physicalStarts: original });
      await setImmediate();
    }
    assertWorldIntegrity(sim.world);
    assertConserved(sim.world, initial);
    assert.equal(sim.bus.errors.length, 0);
    const hash = createHash('sha256');
    const saved = await sim.exportSave({ write(chunk) { hash.update(chunk); } });
    const sha256 = hash.digest('hex');
    assert.equal(sha256, historical.save.sha256);
    assert.equal(saved.bytes, historical.save.bytes);
    assert.equal(moved.size, historical.totals.physicalStarts);
    return { seed: historical.seed, variant: historical.variant, sha256, portableBytes: saved.bytes,
      exactHistoricalHash: true, exactHistoricalHourlyStarts: true, times, moved: moved.size,
      accepted: accepted.size, startByPurpose, startByPurposeAndSource, terminalByPurpose };
  } finally { foodTravel.dispose(); baseline.dispose(); sim.dispose(); }
}

type Case = Awaited<ReturnType<typeof caseRun>>;
const results: Case[] = [];
if (args.get('resume') === 'true') {
  const [header, ...records] = (await readFile(journal, 'utf8')).trim().split('\n');
  assert.deepEqual(JSON.parse(header!), identity);
  results.push(...records.map(line => JSON.parse(line) as Case));
  assert.equal(new Set(results.map(row => `${row.seed}:${row.variant}`)).size, results.length);
  assert(results.every(row => cases.some(ref => ref.seed === row.seed && ref.variant === row.variant && ref.save.sha256 === row.sha256)));
} else await writeFile(journal, JSON.stringify(identity) + '\n', { flag: 'wx' });
for (const historical of cases) {
  if (results.some(row => row.seed === historical.seed && row.variant === historical.variant)) continue;
  const row = await caseRun(historical);
  const handle = await open(journal, 'a');
  try { await handle.writeFile(JSON.stringify(row) + '\n'); await handle.sync(); } finally { await handle.close(); }
  results.push(row);
  console.log(JSON.stringify({ seed: row.seed, variant: row.variant, moved: row.moved, sha256: row.sha256 }));
}
const summarize = (variant: Case['variant']) => {
  const rows = results.filter(row => row.variant === variant), purpose: Record<string, number> = {}, source: Record<string, number> = {};
  for (const row of rows) {
    for (const [key, n] of Object.entries(row.startByPurpose)) purpose[key] = (purpose[key] ?? 0) + n;
    for (const [key, n] of Object.entries(row.startByPurposeAndSource)) source[key] = (source[key] ?? 0) + n;
  }
  return { moved: rows.reduce((n, row) => n + row.moved, 0), purpose, source };
};
const phase12 = summarize('phase12'), phase13 = summarize('depth3');
const delta = (base: Record<string, number>, treated: Record<string, number>) =>
  Object.fromEntries([...new Set([...Object.keys(base), ...Object.keys(treated)])].sort().map(key => [key, (treated[key] ?? 0) - (base[key] ?? 0)]));
await writeFile(output, JSON.stringify({ status: 'PASSED', referencePath, identity, source, phase12, phase13, results,
  delta: { moved: phase13.moved - phase12.moved, purpose: delta(phase12.purpose, phase13.purpose), source: delta(phase12.source, phase13.source) } }, null, 2) + '\n', { flag: 'wx' });
