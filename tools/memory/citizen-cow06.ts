import { mutableReportOutput } from '../report/mutable-output';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { createWorld } from '../../packages/simulation/src/world';
import { cloneCitizenForWrite } from '../../packages/core/src/memory/citizen-draft';
const args = argumentsMap(), mode = args.get('mode'), population = integerArgument(args, 'population', 3000), iterations = integerArgument(args, 'iterations', 10000), repetitions = integerArgument(args, 'repetitions', 5), output = await mutableReportOutput(args.get('output') ?? 'artifacts/runs/phase-06/citizen-cow-latest.json');
const memory = () => ({ ...process.memoryUsage(), maxRssBytes: process.resourceUsage().maxRSS * 1024 });
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function freeze(value: unknown): void { if (value && typeof value === 'object' && !Object.isFrozen(value)) { for (const child of Object.values(value)) freeze(child); Object.freeze(value); } }
if (mode) {
  if (!['deep', 'conservative', 'frozen'].includes(mode)) throw new Error('Invalid mode');
  const world = createWorld('phase06-citizen-copy-v1', population), ids = Object.keys(world.citizens);
  // Deliberately disclosed synthetic history stress, not fabricated city history or whole-runtime evidence.
  for (const id of ids) for (let n = 0; n < 32; n++) world.citizens[id]!.memories.push({ id: `${id}:copy-stress:${n}`, at: n, kind: 'benchmark', importance: .25, summary: 'Synthetic bounded history payload used only by this copy microbenchmark.' });
  const initialHash = hash(world), samples = [{ stage: 'after-equal-fixture', memory: memory() }];
  let start = performance.now(); if (mode === 'frozen') for (const citizen of Object.values(world.citizens)) for (const value of Object.values(citizen)) freeze(value);
  const immutablePreparationMs = performance.now() - start; samples.push({ stage: 'after-immutable-preparation', memory: memory() });
  function apply(i: number): void {
    const id = ids[i % ids.length]!, citizen = world.citizens[id]!, patch = { needs: { ...citizen.needs, hunger: (citizen.needs.hunger + .1) % 100 }, lastUpdateAt: citizen.lastUpdateAt + 1, nextDecisionAt: citizen.nextDecisionAt + 1 };
    world.citizens[id] = mode === 'deep' ? Object.assign(structuredClone(citizen), structuredClone(patch)) : cloneCitizenForWrite(citizen, patch);
  }
  for (let i = 0; i < 1000; i++) apply(i);
  start = performance.now(); for (let i = 0; i < iterations; i++) apply(i + 1000); const updateMs = performance.now() - start;
  samples.push({ stage: 'after-copy-measurement', memory: memory() }); const finalHash = hash(world); samples.push({ stage: 'after-detached-hash', memory: memory() });
  const result = { mode, population, iterations, initialHash, finalHash, immutablePreparationMs, updateMs, samples };
  await mkdir(dirname(output), { recursive: true }); await writeFile(output, JSON.stringify(result, null, 2) + '\n'); console.log(JSON.stringify({ mode, immutablePreparationMs, updateMs, finalHash }));
} else {
  await mkdir(dirname(output), { recursive: true });
  const runs: { mode: string; repetition: number; command: string[]; report: string; startedAt: string; exitCode: number; result: { initialHash: string; finalHash: string; immutablePreparationMs: number; updateMs: number; samples: { memory: ReturnType<typeof memory> }[] } }[] = [];
  for (let repetition = 1; repetition <= repetitions; repetition++) for (const strategy of repetition % 2 ? ['deep', 'conservative', 'frozen'] : ['frozen', 'conservative', 'deep']) {
    const report = output.replace(/\.json$/, `.${repetition}.${strategy}.json`), startedAt = new Date().toISOString(), command = [process.execPath, '--import', fileURLToPath(new URL('../../node_modules/tsx/dist/loader.mjs', import.meta.url)), fileURLToPath(import.meta.url), '--mode', strategy, '--population', String(population), '--iterations', String(iterations), '--output', report];
    const child = spawn(command[0]!, command.slice(1), { stdio: 'inherit' }), exitCode = await new Promise<number>((resolve, reject) => { child.on('error', reject); child.on('close', code => resolve(code ?? 1)); });
    if (exitCode) throw new Error(`Copy worker failed ${exitCode}; raw evidence retained`);
    runs.push({ mode: strategy, repetition, command, report, startedAt, exitCode, result: JSON.parse(await readFile(report, 'utf8')) }); await writeFile(output, JSON.stringify({ status: 'running', runs }, null, 2) + '\n');
  }
  assert.equal(new Set(runs.map(run => run.result.initialHash)).size, 1); assert.equal(new Set(runs.map(run => run.result.finalHash)).size, 1);
  const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
  const summaries = ['deep', 'conservative', 'frozen'].map(strategy => { const selected = runs.filter(run => run.mode === strategy).map(run => run.result); return { mode: strategy, samples: selected.length, medianUpdateMs: median(selected.map(run => run.updateMs)), minMs: Math.min(...selected.map(run => run.updateMs)), maxMs: Math.max(...selected.map(run => run.updateMs)), medianImmutablePreparationMs: median(selected.map(run => run.immutablePreparationMs)), maxHeapUsedBytes: Math.max(...selected.flatMap(run => run.samples.map(sample => sample.memory.heapUsed))), maxRssBytes: Math.max(...selected.flatMap(run => run.samples.map(sample => sample.memory.rss))) }; });
  await writeFile(output, JSON.stringify({ at: new Date().toISOString(), workload: 'phase06-citizen-copy-stress-v1', population, iterations, warmup: 1000, repetitions, node: process.version, summaries, initialHash: runs[0]!.result.initialHash, finalHash: runs[0]!.result.finalHash, runs, integration: 'NOT INTEGRATED: conservative mutable-path overhead and immutable preparation policy require runtime justification.', limitations: ['Transaction-copy microbenchmark, not full resolver/runtime speedup.', 'All modes have identical actual generated citizens plus 32 synthetic memories each, disclosed as copy stress.', 'Frozen mode explicitly measures preparation separately; current runtime does not promise immutable nested branches.', 'No raw mutable branch sharing is allowed; rollback input remains mutable unless already frozen by its owner.', 'Whole-world fixture and final JSON hash overhead is outside timed copy updates and inside observed process memory; no forced GC.'] }, null, 2) + '\n'); console.log(JSON.stringify(summaries, null, 2));
}
