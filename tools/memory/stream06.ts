import { mutableReportOutput } from '../report/mutable-output';
import { cpus, totalmem, availableParallelism } from 'node:os';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { PerformanceObserver } from 'node:perf_hooks';
import { getHeapStatistics } from 'node:v8';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';

const args = argumentsMap(), fixture = args.get('fixture'), output = await mutableReportOutput(args.get('output') ?? 'artifacts/runs/phase-06/stream-latest.json');
if (!fixture) throw new Error('Supply a generated frozen --fixture');
const workload = args.get('workload') ?? 'save';
if (!['save', 'transactions'].includes(workload)) throw new Error('Invalid streaming workload');
const mode = args.get('mode'), reference = resolve(args.get('reference') ?? '/tmp/blackwater-phase06-reference'), current = resolve('.');
const memory = () => ({ ...process.memoryUsage(), processMaxRssBytes: process.resourceUsage().maxRSS * 1024, v8: getHeapStatistics() });
await mkdir(dirname(output), { recursive: true });
if (mode === 'worker') {
  const implementation = resolve(args.get('implementation')!);
  const { jsonChunks } = await import(pathToFileURL(resolve(implementation, 'packages/core/src/storage/stream.ts')).href) as typeof import('../../packages/core/src/storage/stream');
  let text: string | undefined = await readFile(fixture, 'utf8'); const inputSha256 = createHash('sha256').update(text).digest('hex'); let expected = inputSha256, bytesExpected = Buffer.byteLength(text);
  const value: unknown = JSON.parse(text); text = undefined;
  function* encodedChunks(): Generator<Uint8Array> {
    if (workload === 'save') { yield* jsonChunks(value); return; }
    const transactions = (value as { world: { transactions: unknown[] } }).world.transactions;
    yield new Uint8Array([91]);
    for (let i = 0; i < transactions.length; i++) { if (i) yield new Uint8Array([44]); yield* jsonChunks(transactions[i]); }
    yield new Uint8Array([93]);
  }
  if (workload === 'transactions') {
    const transactions = (value as { world: { transactions: unknown[] } }).world.transactions, nativeHash = createHash('sha256'); nativeHash.update('['); bytesExpected = 2;
    for (let i = 0; i < transactions.length; i++) {
      const encoded = JSON.stringify(transactions[i]); if (Buffer.byteLength(encoded) > 16384) throw new Error('Fixture transaction is not a bounded DTO');
      if (i) { nativeHash.update(','); bytesExpected++; } nativeHash.update(encoded); bytesExpected += Buffer.byteLength(encoded);
    }
    nativeHash.update(']'); expected = nativeHash.digest('hex');
  }
  for (const chunk of encodedChunks()) { void chunk; /* One full-size warmup; no output retained. */ }
  await new Promise<void>(done => setImmediate(done));
  const gc: number[] = [], observer = new PerformanceObserver(list => { for (const entry of list.getEntries()) gc.push(entry.duration); }); observer.observe({ entryTypes: ['gc'] });
  const before = memory(), cpuAt = process.cpuUsage(), start = performance.now(), hash = createHash('sha256'); let bytes = 0, chunks = 0, largestChunk = 0;
  for (const chunk of encodedChunks()) { hash.update(chunk); bytes += chunk.byteLength; chunks++; largestChunk = Math.max(largestChunk, chunk.byteLength); }
  const durationMs = performance.now() - start, cpu = process.cpuUsage(cpuAt), after = memory(), outputHash = hash.digest('hex');
  await new Promise<void>(done => setImmediate(done)); observer.disconnect(); assert.equal(outputHash, expected); assert.equal(bytes, bytesExpected);
  const result = { at: new Date().toISOString(), implementation, sourceSha256: createHash('sha256').update(await readFile(resolve(implementation, 'packages/core/src/storage/stream.ts'))).digest('hex'), workload, inputSha256, expectedOutputSha256: expected, outputSha256: outputHash, bytes, chunks, largestChunk, durationMs, cpu, memory: { before, after }, gc: { count: gc.length, totalMs: gc.reduce((a, b) => a + b, 0), durationsMs: gc }, node: process.version };
  await writeFile(output, JSON.stringify(result, null, 2) + '\n'); console.log(JSON.stringify({ implementation, bytes, durationMs, outputHash }));
} else {
  const repetitions = integerArgument(args, 'repetitions', 5), helper = fileURLToPath(import.meta.url), loader = resolve('node_modules/tsx/dist/loader.mjs');
  if (repetitions < 1) throw new Error('Invalid repetition count');
  const runs: Record<string, unknown>[] = [];
  const median = (numbers: number[]) => numbers.sort((a, b) => a - b)[Math.floor(numbers.length / 2)]!;
  const summaries = () => ['reference', 'optimized'].map(variant => {
    const rows = runs.filter(run => run.variant === variant && run.result).map(run => run.result as { durationMs: number; memory: { after: { processMaxRssBytes: number } }; gc: { totalMs: number } });
    return { variant, samples: rows.length, medianMs: rows.length ? median(rows.map(row => row.durationMs)) : null, minMs: Math.min(...rows.map(row => row.durationMs)), maxMs: Math.max(...rows.map(row => row.durationMs)), processMaxRssBytes: Math.max(...rows.map(row => row.memory.after.processMaxRssBytes)), gcMs: rows.map(row => row.gc.totalMs) };
  });
  const persist = async (status: string) => writeFile(output, JSON.stringify({ status, at: new Date().toISOString(), environment: { node: process.version, platform: process.platform, architecture: process.arch, cpu: cpus()[0]?.model, logicalCpuCount: cpus().length, availableParallelism: availableParallelism(), totalMemoryBytes: totalmem() }, workload: `phase06-portable-json-stream-${workload}-v1`, fixture, reference, current, repetitions, warmup: 'One full-size stream per independent worker before its timed stream/hash.', summaries: summaries(), runs, limitations: ['The fixture is identical in every worker; generation and parse are excluded from streaming timing.', 'Measured streaming includes bounded SHA256 consumption, not filesystem writes, save validation or checkpoint write/load.', 'Each sample is a fresh process; order alternates; all raw samples and unsuccessful runs are retained.', 'RSS endpoints can miss short synchronous peaks; processMaxRss also includes parse and warmup; no forced GC or heap increase.', 'This measures portable JSON streaming throughput; it is not a population-engine or checkpoint-save speedup.'] }, null, 2) + '\n');
  for (let repetition = 1; repetition <= repetitions; repetition++) for (const variant of repetition % 2 ? ['reference', 'optimized'] : ['optimized', 'reference']) {
    const destination = output.replace(/\.json$/, `.${repetition}.${variant}.json`), command = [process.execPath, '--import', loader, helper, '--mode', 'worker', '--workload', workload, '--implementation', variant === 'reference' ? reference : current, '--fixture', resolve(fixture), '--output', destination];
    const start = performance.now(), startedAt = new Date().toISOString(), child = spawn(command[0]!, command.slice(1), { stdio: ['ignore', 'pipe', 'pipe'] }); let stdout = '', stderr = '';
    child.stdout.on('data', chunk => stdout += chunk); child.stderr.on('data', chunk => stderr += chunk);
    const exitCode = await new Promise<number>((done, reject) => { child.on('error', reject); child.on('close', code => done(code ?? 1)); });
    runs.push({ variant, repetition, command, startedAt, endedAt: new Date().toISOString(), elapsedMs: performance.now() - start, exitCode, stdout, stderr, ...(exitCode ? {} : { result: JSON.parse(await readFile(destination, 'utf8')) as unknown }) });
    await persist('running'); assert.equal(exitCode, 0, stderr); console.log(stdout.trim());
  }
  const hashes = runs.map(run => (run.result as { outputSha256: string }).outputSha256); assert.equal(new Set(hashes).size, 1); await persist('complete'); console.log(JSON.stringify(summaries(), null, 2));
}
