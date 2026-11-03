import { mutableReportOutput } from '../report/mutable-output';
import { cpus, totalmem, availableParallelism } from 'node:os';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PerformanceObserver } from 'node:perf_hooks';
import { CheckpointStore, parseSave, MemoryCheckpointStorage, type CheckpointStorage } from '@blackwater/core';
import { createSimulation } from '@blackwater/simulation';
import { nodeSha256, NodeCheckpointStorage } from '../storage/node';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
const args = argumentsMap(), mode = args.get('mode'), output = await mutableReportOutput(args.get('output') ?? 'artifacts/runs/phase-06/selective-checkpoint-latest.json');
const memory = () => ({ ...process.memoryUsage(), processMaxRssBytes: process.resourceUsage().maxRSS * 1024 });
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
await mkdir(dirname(output), { recursive: true });
if (mode) {
  if (!['selective', 'full'].includes(mode)) throw new Error('Invalid mode');
  const warmup = createSimulation({ population: 8, workload: 'phase04' }), warmStore = new CheckpointStore(new MemoryCheckpointStorage(), nodeSha256);
  await warmup.checkpoint(warmStore, 'warm'); warmup.dispose();
  const disk = new NodeCheckpointStorage(args.get('directory')!), id = args.get('id')!; let bytesRead = 0, blobsRead = 0;
  const storage: CheckpointStorage = { active: (...a) => disk.active(...a), put: (...a) => disk.put(...a), commit: (...a) => disk.commit(...a), async read(...a) { const result = await disk.read(...a); bytesRead += result?.byteLength ?? 0; blobsRead++; return result; } };
  const store = new CheckpointStore(storage, nodeSha256, { maxSegmentBytes: 524288, cacheBytes: 0 });
  const gc: number[] = [], observer = new PerformanceObserver(list => { for (const entry of list.getEntries()) gc.push(entry.duration); }); observer.observe({ entryTypes: ['gc'] });
  const before = memory(), cpuAt = process.cpuUsage(), start = performance.now();
  const value = mode === 'selective' ? (await store.readPath('main', ['world', 'citizens', id]))!.value : (await store.load('main'))!.world.citizens[id];
  const durationMs = performance.now() - start, cpu = process.cpuUsage(cpuAt), after = memory(), selectedSha256 = hash(value); assert.equal(selectedSha256, args.get('expected'));
  await new Promise<void>(done => setImmediate(done)); observer.disconnect();
  const result = { at: new Date().toISOString(), mode, durationMs, cpu, bytesRead, blobsRead, selectedSha256, memory: { before, after }, gc: { count: gc.length, totalMs: gc.reduce((a, b) => a + b, 0), durationsMs: gc }, node: process.version };
  await writeFile(output, JSON.stringify(result, null, 2) + '\n'); console.log(JSON.stringify({ mode, durationMs, bytesRead, blobsRead }));
} else {
  const fixture = args.get('fixture'); if (!fixture) throw new Error('Supply --fixture');
  const repetitions = integerArgument(args, 'repetitions', 5), directory = await mkdtemp(join(tmpdir(), 'blackwater-selective06-')), runs: Record<string, unknown>[] = [];
  let text: string | undefined = await readFile(fixture, 'utf8'); const inputSha256 = createHash('sha256').update(text).digest('hex'); let snapshot: ReturnType<typeof parseSave> | undefined = parseSave(text); text = undefined;
  const id = Object.keys(snapshot.world.citizens)[Math.floor(Object.keys(snapshot.world.citizens).length / 2)]!, expected = hash(snapshot.world.citizens[id]);
  const disk = new NodeCheckpointStorage(directory), writer = new CheckpointStore(disk, nodeSha256, { maxSegmentBytes: 524288, cacheBytes: 0 });
  const written = await writer.save('main', snapshot); snapshot = undefined;
  const helper = fileURLToPath(import.meta.url), loader = resolve('node_modules/tsx/dist/loader.mjs');
  const median = (numbers: number[]) => numbers.sort((a, b) => a - b)[Math.floor(numbers.length / 2)]!;
  const summaries = () => ['selective', 'full'].map(variant => {
    const rows = runs.filter(run => run.mode === variant && run.result).map(run => run.result as { durationMs: number; bytesRead: number; memory: { after: { processMaxRssBytes: number } } });
    return { variant, samples: rows.length, medianMs: rows.length ? median(rows.map(row => row.durationMs)) : null, minMs: rows.length ? Math.min(...rows.map(row => row.durationMs)) : null, maxMs: rows.length ? Math.max(...rows.map(row => row.durationMs)) : null, bytesRead: rows.map(row => row.bytesRead), processMaxRssBytes: rows.length ? Math.max(...rows.map(row => row.memory.after.processMaxRssBytes)) : null };
  });
  const persist = async (status: string) => writeFile(output, JSON.stringify({ status, at: new Date().toISOString(), environment: { node: process.version, platform: process.platform, architecture: process.arch, cpu: cpus()[0]?.model, logicalCpuCount: cpus().length, availableParallelism: availableParallelism(), totalMemoryBytes: totalmem() }, workload: 'phase06-selective-checkpoint-citizen-v1', fixture, inputSha256, id, expectedSelectedSha256: expected, repetitions, written, summaries: summaries(), runs, limitations: ['Both operations return the same selected citizen; full load also validates every world dependency whereas selective read validates the manifest and selected page dependencies only.', 'Each measurement uses a fresh process/store with zero checkpoint cache. The OS page cache is shared and already warm from checkpoint creation.', 'One small checkpoint warmup precedes each measurement; no forced GC or heap increase.', 'Selection may read earlier bounded record pages to find a key; unrelated field subtrees are not hydrated.', 'RSS endpoints can miss synchronous peaks; processMaxRss includes module startup and warmup.', 'This is an inspection benchmark. Active simulation still owns its complete canonical live state.'] }, null, 2) + '\n');
  try {
    for (let repetition = 1; repetition <= repetitions; repetition++) for (const strategy of repetition % 2 ? ['selective', 'full'] : ['full', 'selective']) {
      const destination = output.replace(/\.json$/, `.${repetition}.${strategy}.json`), command = [process.execPath, '--import', loader, helper, '--mode', strategy, '--directory', directory, '--id', id, '--expected', expected, '--output', destination];
      const startedAt = new Date().toISOString(), start = performance.now(), child = spawn(command[0]!, command.slice(1), { stdio: ['ignore', 'pipe', 'pipe'] }); let stdout = '', stderr = '';
      child.stdout.on('data', chunk => stdout += chunk); child.stderr.on('data', chunk => stderr += chunk);
      const exitCode = await new Promise<number>((done, reject) => { child.on('error', reject); child.on('close', code => done(code ?? 1)); });
      runs.push({ mode: strategy, repetition, command, startedAt, endedAt: new Date().toISOString(), elapsedMs: performance.now() - start, exitCode, stdout, stderr, ...(exitCode ? {} : { result: JSON.parse(await readFile(destination, 'utf8')) as unknown }) });
      await persist('running'); assert.equal(exitCode, 0, stderr); console.log(stdout.trim());
    }
    await persist('complete'); console.log(JSON.stringify(summaries(), null, 2));
  } finally { await rm(directory, { recursive: true, force: true }); }
}
