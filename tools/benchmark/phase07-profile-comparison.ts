import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpus } from 'node:os';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { mutableReportOutput } from '../report/mutable-output';
import { quantile } from './phase05-common';

const args = argumentsMap();
const output = await mutableReportOutput(args.get('output') ?? 'artifacts/runs/phase-07/optimization-comparison.json');
const directory = resolve(args.get('directory') ?? `${output}.workers`);
const populations = (args.get('populations') ?? '100,300,1000').split(',').map(Number);
const repetitions = integerArgument(args, 'repetitions', 5), warmups = integerArgument(args, 'warmups', 1);
const minutes = integerArgument(args, 'minutes', 1440), step = integerArgument(args, 'step', 60);
if (!populations.length || populations.some(value => !Number.isSafeInteger(value) || value < 1) || repetitions < 1 || !step || !minutes) throw Error('Invalid comparison configuration');
const availableVariants = {
  reference:
  { id: 'phase06-reference', path: resolve(args.get('reference') ?? '/workspace/blackwater-phase07-reference') },
  context:
  { id: 'deferred-context-only', path: resolve(args.get('context') ?? '/workspace/blackwater-phase07-context-experiment') },
  property:
  { id: 'deferred-context-and-lazy-property', path: resolve(args.get('property') ?? '/workspace/blackwater-phase07-property-experiment') },
  validation:
  { id: 'deferred-context-lazy-property-singlepass-validation', path: resolve(args.get('validation') ?? '/workspace/blackwater-phase07-validation-experiment') },
};
const variants = (args.get('variants') ?? 'reference,context,property').split(',').map(key => {
  if (!Object.hasOwn(availableVariants, key)) throw Error(`Unknown source variant: ${key}`);
  return availableVariants[key as keyof typeof availableVariants];
});
if (!variants.length) throw Error('At least one source variant is required');
await mkdir(directory, { recursive: true }); await mkdir(dirname(output), { recursive: true });
const environment = { at: new Date().toISOString(), node: process.version, cpu: cpus()[0]?.model,
  cpuQuota: await readFile('/sys/fs/cgroup/cpu.max', 'utf8').catch(() => 'unavailable'),
  memoryLimit: await readFile('/sys/fs/cgroup/memory.max', 'utf8').catch(() => 'unavailable'),
  note: args.get('environment-note') ?? 'Concurrent engine diagnostics may share the host quota. Process CPU, wall time and RSS are all reported; no isolated-hardware claim.' };
const executions: unknown[] = [], reports: Record<string, unknown>[] = [];
await writeFile(`${output}.started.json`, `${JSON.stringify({ status: 'INCOMPLETE', environment, variants, populations, repetitions, warmups, minutes, step }, null, 2)}\n`, { flag: 'wx' });

for (const [populationIndex, population] of populations.entries()) for (let repeat = -warmups; repeat < repetitions; repeat++) {
  const rotated = [...variants.slice((repeat + warmups + populationIndex) % variants.length), ...variants.slice(0, (repeat + warmups + populationIndex) % variants.length)];
  const batch: Record<string, unknown>[] = [];
  for (const variant of rotated) {
    const label = `${population}-${repeat < 0 ? `warmup${-repeat}` : `repeat${repeat + 1}`}-${variant.id}`;
    const destination = join(directory, `${label}.json`);
    const command = ['--import', 'tsx', 'tools/benchmark/phase07-profile.ts', '--population', String(population), '--minutes', String(minutes), '--step', String(step),
      '--workload', 'phase06', '--seed', 'blackwater-phase07-profile-v1', '--instrument', 'false', '--sample-cpu', 'false', '--warmup-minutes', '240',
      '--environment-note', environment.note, '--output', destination];
    const startedAt = new Date().toISOString(), started = performance.now();
    const child = spawn(process.execPath, command, { cwd: variant.path, stdio: ['ignore', 'inherit', 'inherit'] });
    const outcome = await new Promise<{ exitCode: number | null; signal: string | null }>((done, reject) => { child.on('error', reject); child.on('close', (exitCode, signal) => done({ exitCode, signal })); });
    executions.push({ population, repeat, variant: variant.id, cwd: variant.path, argv: [process.execPath, ...command], startedAt,
      endedAt: new Date().toISOString(), durationMs: performance.now() - started, ...outcome });
    if (outcome.exitCode !== 0) {
      await writeFile(`${output}.progress.json`, `${JSON.stringify({ status: 'INCOMPLETE', environment, executions, reports }, null, 2)}\n`);
      throw Error(`Profile comparison worker failed: ${label}. Prior attempts and reports retained.`);
    }
    const report = JSON.parse(await readFile(destination, 'utf8')) as Record<string, unknown>;
    report.variant = variant.id; report.repetition = repeat; report.warmup = repeat < 0;
    batch.push(report); reports.push(report);
    await writeFile(`${output}.progress.json`, `${JSON.stringify({ status: 'INCOMPLETE', environment, executions, reports }, null, 2)}\n`);
  }
  for (const report of batch) {
    assert.equal(report.initialHash, batch[0]!.initialHash, 'Optimisation changed the initial canonical save');
    assert.equal(report.finalHash, batch[0]!.finalHash, 'Optimisation changed complete world/RNG/scheduler state');
    assert.equal(report.saveBytes, batch[0]!.saveBytes);
  }
}
const summaries = [];
for (const population of populations) for (const variant of variants) {
  const rows = reports.filter(row => row.config && (row.config as { population: number }).population === population && row.variant === variant.id && !row.warmup);
  const summary = (values: number[]) => { values.sort((a, b) => a - b); return { median: quantile(values, .5), min: values[0], max: values.at(-1), p95: quantile(values, .95) }; };
  summaries.push({ population, variant: variant.id, n: rows.length,
    engineCpuMs: summary(rows.map(row => (row.engine as { cpuMs: number }).cpuMs)),
    engineWallMs: summary(rows.map(row => (row.engine as { wallMs: number }).wallMs)),
    turnP95Ms: summary(rows.map(row => (row.engine as { turnP95Ms: number }).turnP95Ms)),
    turnMaxMs: summary(rows.map(row => (row.engine as { turnMaxMs: number }).turnMaxMs)),
    osMaxRssBytes: summary(rows.map(row => (row.memory as { processMaxRssBytes: number }).processMaxRssBytes)),
    gcMs: summary(rows.map(row => (row.gc as { durationMs: number }).durationMs)),
    completeHash: rows[0]?.finalHash, completeSaveBytes: rows[0]?.saveBytes });
}
await writeFile(output, `${JSON.stringify({ status: 'PASSED', environment, variants, populations, repetitions, warmups, minutes, step,
  methodology: ['Each sample is a fresh process with an independent 100-NPC/240-minute JIT warmup, then the same seed, population, phase06 workload, duration and 60-minute command sequence.',
    'Variant execution order rotates across repetitions and populations. Warmup repetitions are retained and marked, excluded only from declared measured medians.',
    'Full portable initial/final SHA256 and byte count are compared, including all canonical world data, RNG and scheduler. No normalisation or erased receipts.',
    'Reference is unchanged phase06 runtime; context adds only deferred regional context; property additionally changes only property dictionary allocation; validation additionally consolidates full-validator totals into the same mandatory full traversal. The requested variants are listed explicitly; no food-rule changes are included.',
    'Engine advance timings exclude source fingerprinting, initial/final hash, validation and save/load. OS maxRSS includes the whole worker. No result/outlier is discarded.'],
  limitations: ['No general CPU or RSS improvement should be claimed solely from a microbenchmark; this comparison advances a complete headless day.',
    'Environment contention is recorded. Different hardware epochs and earlier sampled profiles are not pooled into these medians.',
    'The property validator remains a full scan before each property commit; its quadratic repeated cost is an identified remaining limitation.'],
  summaries, executions, reports }, null, 2)}\n`, { flag: 'wx' });
console.log(JSON.stringify({ status: 'PASSED', output, measuredWorkers: reports.filter(row => !row.warmup).length, equivalent: true }));
