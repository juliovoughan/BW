import { mutableReportOutput } from '../report/mutable-output';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PerformanceObserver } from 'node:perf_hooks';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { NumericCitizenStore, advanceNumericObjects, type NumericCitizenRecord } from '../../packages/core/src/memory/numeric-store';

const args = argumentsMap(), output = await mutableReportOutput(args.get('output') ?? 'artifacts/runs/phase-06/soa-latest.json');
const mode = args.get('mode'), iterations = integerArgument(args, 'iterations', 1000), repetitions = integerArgument(args, 'repetitions', 5);
const population = integerArgument(args, 'population', 3000), populationList = (args.get('populations') ?? '100,300,1000,3000,10000').split(',').map(Number);
if (!iterations || !repetitions || !population || populationList.some(n => !Number.isSafeInteger(n) || n <= 0)) throw new Error('Invalid benchmark configuration');
const hash = (rows: NumericCitizenRecord[]) => createHash('sha256').update(JSON.stringify(rows.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0))).digest('hex');
const memory = () => ({ ...process.memoryUsage(), processMaxRssBytes: process.resourceUsage().maxRSS * 1024 });
function record(n: number): NumericCitizenRecord {
  return { id: `npc:${n}`, regionId: ['coast', 'town', 'forest'][n % 3]!, alive: n % 29 !== 0, resident: n % 29 !== 0 && n % 13 !== 0, hunger: 10 + n % 70 + n / 17e3, energy: 90 - n % 70 - n / 19e3, social: 70, safety: 50, health: 100, x: n * 15.5, y: -n * 1.3, nextDecisionAt: 100 + n, lastUpdateAt: n };
}
type Memory = ReturnType<typeof memory>;
interface WorkerReport { mode: string; population: number; initialHash: string; finalHash: string; buildMs: number; updateMs: number; lifecycleMs: number; materializeMs: number; bufferBytes: number; samples: { stage: string; memory: Memory }[]; gc: { count: number; durationMs: number }; }
if (mode) {
  if (!['object', 'soa'].includes(mode)) throw new Error('Mode must be object or soa');
  const samples = [{ stage: 'before-representation', memory: memory() }], object: Record<string, NumericCitizenRecord> = {}, store = mode === 'soa' ? new NumericCitizenStore() : undefined;
  let start = performance.now();
  for (let n = 0; n < population; n++) { const row = record(n); if (store) store.add(row); else object[row.id] = row; }
  const buildMs = performance.now() - start; let objectRows = Object.values(object);
  // Object references are reused; there is never an object + SoA mirror of the same data.
  const rows = () => store ? store.records() : Object.values(object).map(row => ({ ...row }));
  const initialHash = hash(rows()); samples.push({ stage: 'after-representation', memory: memory() });
  for (let i = 0; i < 40; i++) { if (store) store.advanceActive(.125); else advanceNumericObjects(objectRows, .125); }
  const gc: number[] = [], observer = new PerformanceObserver(list => { for (const entry of list.getEntries()) gc.push(entry.duration); }); observer.observe({ entryTypes: ['gc'] });
  start = performance.now();
  for (let i = 0; i < iterations; i++) { if (store) store.advanceActive(.125); else advanceNumericObjects(objectRows, .125); }
  const updateMs = performance.now() - start; samples.push({ stage: 'after-dense-update', memory: memory() });
  objectRows = [];
  start = performance.now();
  for (let n = 0; n < population; n += 17) {
    const id = `npc:${n}`;
    if (store) store.remove(id); else delete object[id];
    const next = record(n + population); if (store) store.add(next); else object[next.id] = next;
  }
  for (let n = 1; n < population; n += 31) {
    const id = `npc:${n}`; if (store?.has(id)) store.die(id); else if (object[id]) { object[id]!.alive = false; object[id]!.resident = false; }
  }
  const returning: string[] = [];
  for (let n = 4; n < population; n += 37) {
    const id = `npc:${n}`, current = store?.has(id) ? store.get(id) : object[id];
    if (!current?.alive) continue;
    returning.push(id); if (store) store.setResident(id, false); else object[id]!.resident = false;
  }
  if (store) store.advanceActive(.5); else advanceNumericObjects(Object.values(object), .5);
  for (const id of returning) { if (store) store.setResident(id, true); else object[id]!.resident = true; }
  if (store) store.compact();
  const lifecycleMs = performance.now() - start; samples.push({ stage: 'after-growth-death-migration-and-compact', memory: memory() });
  start = performance.now(); const finalHash = hash(rows()); const materializeMs = performance.now() - start; samples.push({ stage: 'after-detached-materialization-and-hash', memory: memory() });
  await new Promise<void>(resolve => setImmediate(resolve)); observer.disconnect();
  const report: WorkerReport = { mode, population, initialHash, finalHash, buildMs, updateMs, lifecycleMs, materializeMs, bufferBytes: store?.bufferBytes ?? 0, samples, gc: { count: gc.length, durationMs: gc.reduce((a, b) => a + b, 0) } };
  await mkdir(dirname(output), { recursive: true }); await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ mode, population, buildMs, updateMs, lifecycleMs, materializeMs, finalHash }));
} else {
  await mkdir(dirname(output), { recursive: true });
  const runs: { population: number; mode: string; repetition: number; command: string[]; startedAt: string; durationMs: number; exitCode: number; report: string; result?: WorkerReport }[] = [];
  for (const count of populationList) for (let repetition = 1; repetition <= repetitions; repetition++) for (const strategy of repetition % 2 ? ['object', 'soa'] : ['soa', 'object']) {
    const report = output.replace(/\.json$/, `.${count}.${repetition}.${strategy}.json`), startedAt = new Date().toISOString(), start = performance.now();
    const command = [process.execPath, '--import', fileURLToPath(new URL('../../node_modules/tsx/dist/loader.mjs', import.meta.url)), fileURLToPath(import.meta.url), '--mode', strategy, '--population', String(count), '--iterations', String(iterations), '--output', report];
    const child = spawn(command[0]!, command.slice(1), { stdio: 'inherit' });
    const exitCode = await new Promise<number>((resolve, reject) => { child.on('error', reject); child.on('close', code => resolve(code ?? 1)); });
    runs.push({ population: count, mode: strategy, repetition, command, startedAt, durationMs: performance.now() - start, exitCode, report, ...(exitCode ? {} : { result: JSON.parse(await readFile(report, 'utf8')) as WorkerReport }) });
    await writeFile(output, JSON.stringify({ status: 'running', runs }, null, 2) + '\n'); if (exitCode) throw new Error(`SoA worker failed ${exitCode}; evidence retained`);
  }
  const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
  const summaries = populationList.map(count => {
    const group = runs.filter(run => run.population === count).map(run => run.result!);
    assert.equal(new Set(group.map(run => run.initialHash)).size, 1); assert.equal(new Set(group.map(run => run.finalHash)).size, 1);
    return { population: count, finalHash: group[0]!.finalHash, modes: ['object', 'soa'].map(strategy => {
      const selected = group.filter(run => run.mode === strategy);
      return { mode: strategy, samples: selected.length, buildMedianMs: median(selected.map(run => run.buildMs)), updateMedianMs: median(selected.map(run => run.updateMs)), updateMinMs: Math.min(...selected.map(run => run.updateMs)), updateMaxMs: Math.max(...selected.map(run => run.updateMs)), lifecycleMedianMs: median(selected.map(run => run.lifecycleMs)), materializeMedianMs: median(selected.map(run => run.materializeMs)), maxHeapUsedBytes: Math.max(...selected.flatMap(run => run.samples.map(sample => sample.memory.heapUsed))), maxRssBytes: Math.max(...selected.flatMap(run => run.samples.map(sample => sample.memory.rss))), maxArrayBufferBytes: Math.max(...selected.flatMap(run => run.samples.map(sample => sample.memory.arrayBuffers))), denseBufferBytes: selected[0]!.bufferBytes, gcDurationsMs: selected.map(run => run.gc.durationMs) };
    }) };
  });
  const report = { at: new Date().toISOString(), workload: 'phase06-isolated-dense-float64-v1', iterations, warmupIterations: 40, repetitions, node: process.version, platform: process.platform, architecture: process.arch, summaries, runs, integration: 'NOT INTEGRATED: isolated numeric representation; full citizens, social histories and runtime overhead are excluded.', limitations: ['Synthetic equal-value numeric workload; not a whole-city runtime benchmark or claimed engine speedup.', 'Float64 only; values and canonical final hashes must match in every mode/repetition.', 'Isolated worker RSS/heap samples include V8, TS loader, construction and detached hash adapters; no forced GC.', 'Typed bufferBytes excludes ID maps, strings, free slots and JS containers; it is not total SoA memory.', 'Object reference array is prepared once, avoiding an artificial Object.values allocation on every update.', 'Migration/death/return identity correctness is tested separately; the lifecycle measurement includes removal, ID creation, death and SoA compaction.'] };
  await writeFile(output, JSON.stringify(report, null, 2) + '\n'); console.log(JSON.stringify(summaries, null, 2));
}
