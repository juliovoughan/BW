import { mutableReportOutput } from '../report/mutable-output';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpus, arch, platform, totalmem } from 'node:os';
import { mkdir, writeFile, copyFile, readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { quantile, sourceProvenance } from './phase05-common';

const args = argumentsMap(), root = resolve('.');
const populations = (args.get('populations') ?? '100,300,1000,3000,10000').split(',').map(Number);
if (populations.some(n => !Number.isSafeInteger(n) || n < 1 || n > 100000)) throw new Error('Invalid population.');
const repetitions = integerArgument(args, 'repetitions', 5), warmups = integerArgument(args, 'warmups', 1), minutes = integerArgument(args, 'minutes', 1440), step = integerArgument(args, 'step', 60);
if (!repetitions || !step) throw new Error('Repetitions and step must be positive.');
const seed = args.get('seed') ?? 'blackwater-benchmark-v1';
const output = await mutableReportOutput(args.get('output') ?? 'artifacts/runs/phase-06/benchmarks-latest.json');
if (['reference-only','legacy-only','expanded-only'].filter(flag => args.has(flag)).length > 1) throw new Error('Choose one benchmark variant filter.');
const variants = [
  ...(args.has('baseline-root') && !args.has('expanded-only') ? [{ id: 'phase05-reference', root: resolve(args.get('baseline-root')!), workload: 'phase05' }] : []),
  ...(args.has('reference-only') || args.has('expanded-only') ? [] : [{ id: 'phase05-current', root, workload: 'phase05' }]),
  ...(args.has('legacy-only') || args.has('reference-only') ? [] : [{ id: 'phase06-expanded', root, workload: 'phase06' }]),
];
if (!variants.length) throw new Error('At least one source variant is required.');
// The exact same portable measurement harness is used with both source trees.
// The reference retains its original phase05-common conservation implementation.
// Copying the expanded common module would import Phase06-only core exports and
// invalidate the supposedly frozen reference runtime. Measurement helpers in the
// retained common module are unchanged; only expanded resource accounting differs.
for (const variant of variants) if (variant.root !== root) await copyFile(resolve(root, 'tools/benchmark/phase06-worker.ts'), resolve(variant.root, 'tools/benchmark/phase06-worker.ts'));
const sources = await Promise.all(variants.map(async v => ({ variant: v.id, ...await sourceProvenance(v.root) })));
const samples: Record<string, unknown>[] = [];
let status: 'running' | 'complete' | 'failed' = 'running';
let failure: { name: string; message: string } | undefined;
const readQuota = async (file: string) => { try { return (await readFile(file, 'utf8')).trim(); } catch { return null; } };
const hardware = { at: new Date().toISOString(), node: process.version, cpu: cpus()[0]?.model, logicalCpus: cpus().length, platform: platform(), arch: arch(), visibleMemoryGiB: totalmem() / 1024 ** 3,
  cgroupCpuMax: await readQuota('/sys/fs/cgroup/cpu.max'), cgroupMemoryMax: await readQuota('/sys/fs/cgroup/memory.max') };
await mkdir(dirname(output), { recursive: true });
async function sample(variant: typeof variants[number], population: number, iteration: number, warmup: boolean) {
  const commandArgs = ['--import', resolve(root, 'node_modules/tsx/dist/loader.mjs'), resolve(variant.root, 'tools/benchmark/phase06-worker.ts'), '--population', String(population), '--minutes', String(minutes), '--step', String(step), '--workload', variant.workload, '--seed', seed];
  const startedAt = new Date().toISOString(), started = performance.now();
  const child = spawn(process.execPath, commandArgs, { cwd: variant.root, stdio: ['ignore', 'pipe', 'pipe'] }); let stdout = '', stderr = '';
  child.stdout.on('data', (data: Buffer) => stdout += data.toString()); child.stderr.on('data', (data: Buffer) => stderr += data.toString());
  const exitCode = await new Promise<number>((done, reject) => { child.on('error', reject); child.on('close', code => done(code ?? 1)); });
  const metadata = { variant: variant.id, population, iteration, warmup, command: [process.execPath, ...commandArgs], cwd: variant.root, startedAt, endedAt: new Date().toISOString(), wallMs: performance.now() - started, exitCode, stderr };
  if (exitCode !== 0) { samples.push({ ...metadata, stdout }); await persist(); throw new Error(`Benchmark failed: ${variant.id}/${population}: ${stderr}`); }
  let result: Record<string, unknown>; try { result = JSON.parse(stdout.trim()) as Record<string, unknown>; } catch { samples.push({ ...metadata, stdout }); await persist(); throw new Error(`Invalid worker JSON: ${variant.id}/${population}`); }
  const sourceStable = (result.source as {runtimeSha256:string}).runtimeSha256 === sources.find(s => s.variant === variant.id)!.runtimeSha256;
  // Preserve the complete measured row even when a source epoch invalidates it.
  // Invalid-source rows remain evidence but never enter performance summaries.
  samples.push({ ...metadata, sourceStable, result }); await persist();
  assert.ok(sourceStable, 'Runtime source changed after benchmark series started.');
  console.log(`${variant.id} ${population} ${warmup ? 'warmup' : `sample ${iteration + 1}`} ${Number(result.elapsedMs).toFixed(2)}ms`);
}
function summaries() {
  return variants.flatMap(v => populations.map(population => {
    const rows = samples.filter(s => s.variant === v.id && s.population === population && !s.warmup && s.result && s.sourceStable !== false).map(s => s.result as Record<string, unknown>);
    const elapsed = rows.map(r => Number(r.elapsedMs)).sort((a, b) => a - b), turns = rows.flatMap(r => r.turns as number[]).sort((a, b) => a - b);
    const field = (key: string) => { const values = rows.map(r => Number(r[key])).sort((a, b) => a - b); return { median: quantile(values, .5), min: values[0] ?? 0, max: values.at(-1) ?? 0 }; };
    const peaks = rows.map(r => r.memoryPeak as { processMaxRssBytes: number; sampled: Record<string, number> });
    const phased = rows.map(r => r.memoryByPhase as { simulation: Record<string, number>; portableSnapshotAndLoad: Record<string, number> });
    return { variant: v.id, population, samples: rows.length, simulationMs: field('elapsedMs'), minMs: elapsed[0] ?? 0, maxMs: elapsed.at(-1) ?? 0, q1Ms: quantile(elapsed, .25), q3Ms: quantile(elapsed, .75),
      turnP95Ms: quantile(turns, .95), turnMaxMs: turns.at(-1) ?? 0, snapshotMs: field('snapshotMs'), serializationMs: field('serializationMs'), parseValidationMs: field('parseValidationMs'), runtimeRestoreMs: field('runtimeRestoreMs'),
      saveBytes: rows[0]?.saveBytes, processMaxRssBytes: Math.max(0, ...peaks.map(p => p.processMaxRssBytes)), sampledMaxHeapBytes: Math.max(0, ...peaks.map(p => p.sampled.heapUsed ?? 0)), sampledMaxExternalBytes: Math.max(0, ...peaks.map(p => p.sampled.external ?? 0)), sampledMaxArrayBufferBytes: Math.max(0, ...peaks.map(p => p.sampled.arrayBuffers ?? 0)),
      sampledMaxSimulationHeapBytes: Math.max(0, ...phased.map(p => p.simulation.heapUsed ?? 0)), sampledMaxPortableIOHeapBytes: Math.max(0, ...phased.map(p => p.portableSnapshotAndLoad.heapUsed ?? 0)),
      gcDurationMs: rows.map(r => (r.gc as { durationMs: number }).durationMs), finalMetrics: rows[0]?.metrics };
  }));
}
async function persist() { await writeFile(output, JSON.stringify({ status, failure, at: new Date().toISOString(), command: [process.execPath, ...process.argv.slice(1)], hardware, sources, methodology: { version: 'phase06-benchmark-v1', repetitions, warmups, minutes, step, seed, independentProcesses: true, forcedGc: false,
  inProcessWarmup: { population: 100, minutes: 240 }, note: 'Each process warms a separate world, then measures fresh deterministic input. Simulation time sums synchronous advances; wall time includes yields for GC observation. Expanded phase06 is a separate workload and is never reported as an equivalent legacy optimization. Endpoint heap peaks may miss synchronous temporaries; OS maxRSS covers the process. All raw samples, warmups, failures and outliers are retained.' }, summaries: summaries(), samples }, null, 2) + '\n'); }
try {
for (const population of populations) {
  for (let iteration = 0; iteration < warmups + repetitions; iteration++) {
    const rotation = iteration % variants.length, order = [...variants.slice(rotation), ...variants.slice(0, rotation)];
    for (const variant of order) await sample(variant, population, Math.max(0, iteration - warmups), iteration < warmups);
  }
  const old = samples.filter(s => s.population === population && s.variant === 'phase05-reference').map(s => s.result as Record<string, unknown>);
  const current = samples.filter(s => s.population === population && s.variant === 'phase05-current').map(s => s.result as Record<string, unknown>);
  if (old.length) for (const row of current) { assert.equal(row.initialHash, old[0]!.initialHash, 'Legacy initial input changed.'); assert.equal(row.finalHash, old[0]!.finalHash, 'Legacy optimization changed exact final state.'); }
  for (const variant of variants) {
    const rows = samples.filter(s => s.population === population && s.variant === variant.id).map(s => s.result as Record<string, unknown>);
    for (const row of rows) { assert.equal(row.initialHash, rows[0]!.initialHash); assert.equal(row.finalHash, rows[0]!.finalHash, 'Repeated deterministic workload diverged.'); }
  }
}
status = 'complete'; await persist(); console.log(`Phase06 repeated benchmark report: ${output}`);

} catch (error) {
  status = 'failed'; failure = { name: error instanceof Error ? error.name : 'Error', message: error instanceof Error ? error.message : String(error) };
  await persist(); throw error;
}
