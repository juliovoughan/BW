import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { cpus, arch, platform, totalmem } from 'node:os';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';

const args = argumentsMap(), root = resolve('.');
const populations = (args.get('populations') ?? '100,300,1000,3000,10000').split(',').map(Number);
if (populations.some(n => !Number.isSafeInteger(n) || n < 1 || n > 100000)) throw new Error('Invalid population.');
const repetitions = integerArgument(args, 'repetitions', 5), warmups = integerArgument(args, 'warmups', 1), minutes = integerArgument(args, 'minutes', 1440), step = integerArgument(args, 'step', 60);
if (!repetitions || !step) throw new Error('Repetitions and step must be positive.');
const output = resolve(args.get('output') ?? 'artifacts/phases/phase-04/repeated-benchmarks.json');
const variants = [
  ...(args.has('baseline-root') ? [{ id: 'phase03-original', root: resolve(args.get('baseline-root')!), workload: 'phase03' }] : []),
  { id: 'phase03-optimized', root, workload: 'phase03' },
  ...(args.has('legacy-only') ? [] : [{ id: 'phase04-expanded', root, workload: 'phase04' }]),
];
const sources = variants.map(v => {
  let commit: string | null = null;
  try { commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: v.root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); } catch { /* Source archives can run benchmarks without Git metadata. */ }
  return { variant: v.id, commit };
});
const samples: Record<string, unknown>[] = [];
const hardware = { at: new Date().toISOString(), node: process.version, cpu: cpus()[0]?.model, logicalCpus: cpus().length, platform: platform(), arch: arch(), visibleMemoryGiB: totalmem() / 1024 ** 3 };
await mkdir(resolve(output, '..'), { recursive: true });
async function sample(variant: typeof variants[number], population: number, iteration: number, warmup: boolean) {
  const commandArgs = ['--import', resolve(root, 'node_modules/tsx/dist/loader.mjs'), resolve(variant.root, 'tools/benchmark/phase04-worker.ts'), '--population', String(population), '--minutes', String(minutes), '--step', String(step), '--workload', variant.workload];
  const startedAt = new Date().toISOString(), started = performance.now();
  const child = spawn(process.execPath, commandArgs, { cwd: variant.root, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  child.stdout.on('data', (data: Buffer) => { stdout += data.toString(); }); child.stderr.on('data', (data: Buffer) => { stderr += data.toString(); });
  const exitCode = await new Promise<number>((done, reject) => { child.on('error', reject); child.on('close', code => done(code ?? 1)); });
  const metadata = { variant: variant.id, population, iteration, warmup, command: [process.execPath, ...commandArgs], cwd: variant.root, startedAt, endedAt: new Date().toISOString(), wallMs: performance.now() - started, exitCode, stderr };
  if (exitCode !== 0) { samples.push({ ...metadata, stdout }); await persist(); throw new Error(`Benchmark failed: ${variant.id}/${population}: ${stderr}`); }
  const result = JSON.parse(stdout.trim()) as Record<string, unknown>;
  samples.push({ ...metadata, result }); await persist();
  console.log(`${variant.id} ${population} ${warmup ? 'warmup' : `sample ${iteration + 1}`} ${Number(result.elapsedMs).toFixed(2)}ms`);
}
const quantile = (sorted: number[], q: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0;
function summaries() {
  return variants.flatMap(v => populations.map(population => {
    const rows = samples.filter(s => s.variant === v.id && s.population === population && !s.warmup && s.result).map(s => s.result as Record<string, unknown>);
    const elapsed = rows.map(r => Number(r.elapsedMs)).sort((a, b) => a - b), turns = rows.flatMap(r => r.turns as number[]).sort((a, b) => a - b);
    return { variant: v.id, population, samples: rows.length, medianMs: quantile(elapsed, .5), minMs: elapsed[0] ?? 0, maxMs: elapsed.at(-1) ?? 0, q1Ms: quantile(elapsed, .25), q3Ms: quantile(elapsed, .75), turnP95Ms: quantile(turns, .95), turnMaxMs: turns.at(-1) ?? 0, saveBytes: rows[0]?.saveBytes, maxRssMiB: Math.max(0, ...rows.map(r => Number(r.maxRssMiB))) };
  }));
}
async function persist() { await writeFile(output, JSON.stringify({ hardware, sources, methodology: { workloadVersion: 'phase04-benchmark-v1', repetitions, warmups, inProcessWarmup: { population: 100, minutes: 240 }, minutes, step, seed: 'blackwater-benchmark-v1', independentProcesses: true, forcedGc: false, note: 'Each process first warms the engine using a separate 100-citizen world for 240 logical minutes. Separate warmup samples are also retained and labeled. Timing excludes warmup, startup, initialization, snapshot and serialization. Expanded workload is not directly comparable to phase03. Visible resources may exceed container quota; memory includes uncollected warmup allocations.' }, summaries: summaries(), samples }, null, 2) + '\n'); }
for (const population of populations) {
  for (let iteration = 0; iteration < warmups + repetitions; iteration++) for (const variant of variants) await sample(variant, population, Math.max(0, iteration - warmups), iteration < warmups);
  const old = samples.filter(s => s.population === population && s.variant === 'phase03-original').map(s => (s.result as Record<string, unknown>).finalHash);
  const optimized = samples.filter(s => s.population === population && s.variant === 'phase03-optimized').map(s => (s.result as Record<string, unknown>).finalHash);
  if (old.length) for (const hash of optimized) assert.equal(hash, old[0], 'Optimization changed the legacy world.');
  for (const variant of variants) {
    const hashes = samples.filter(s => s.population === population && s.variant === variant.id).map(s => (s.result as Record<string, unknown>).finalHash);
    for (const hash of hashes) assert.equal(hash, hashes[0], 'Repeated deterministic workload diverged.');
  }
}
await persist(); console.log(`Repeated benchmark reports: ${output}`);
