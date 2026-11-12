import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { CheckpointStore, MemoryCheckpointStorage, encodeJsonBounded, jsonChunks, serializeSave, type SegmentTree } from '@blackwater/core';
import { createSimulation } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { mutableReportOutput } from '../report/mutable-output';
import { NodeCheckpointStorage, nodeSha256 } from '../storage/node';
import { memorySample, observeGc, quantile, sourceProvenance } from './phase05-common';

// No generated receipt history: page mode reads bounded real checkpoint pages.
// World mode runs the unchanged runtime once, then measures persistence only.
const args = argumentsMap(), mode = args.get('mode') ?? 'pages';
const repeats = integerArgument(args, 'repeats', 5), loops = integerArgument(args, 'loops', 30);
const streamPages = args.get('stream-pages') === 'true';
const pageLimit = integerArgument(args, 'page-limit', 64), maxSegmentBytes = integerArgument(args, 'segment-bytes', 524288);
if (!['pages', 'world'].includes(mode) || !repeats || !loops || !pageLimit) throw new Error('Invalid benchmark configuration');
const output = await mutableReportOutput(args.get('output') ?? 'artifacts/phases/phase-09/persistence-latest.json');
await mkdir(dirname(output), { recursive: true });
const source = await sourceProvenance(), gc = observeGc();
const config = { version: 'phase09-persistence-v2', mode, repeats, loops, pageLimit, maxSegmentBytes, streamPages,
  checkpointDirectory: args.get('checkpoint-dir'), checkpointCommit: args.get('commit'),
  path: args.get('path') ?? 'world.life.development.receipts', population: integerArgument(args, 'population', 100), minutes: integerArgument(args, 'minutes', 1440), seed: args.get('seed') ?? 'phase09-persistence-v1' };
const codeHashes: Record<string, string> = {};
for (const file of ['packages/core/src/storage/stream.ts', 'packages/core/src/storage/checkpoint.ts', 'tools/benchmark/phase09-persistence.ts']) codeHashes[file] = createHash('sha256').update(await readFile(file)).digest('hex');
const samples: { operation: string; wallMs: number; cpuUserMs: number; cpuSystemMs: number; bytes: number; hash: string; memoryBefore: ReturnType<typeof memorySample>; memoryAfter: ReturnType<typeof memorySample>; extra?: unknown }[] = [];
async function measure(operation: string, work: () => Promise<{ bytes: number; hash: string; extra?: unknown }>): Promise<void> {
  const memoryBefore = memorySample(), cpu = process.cpuUsage(), start = performance.now();
  const result = await work(), elapsed = process.cpuUsage(cpu);
  samples.push({ operation, wallMs: performance.now() - start, cpuUserMs: elapsed.user / 1000, cpuSystemMs: elapsed.system / 1000, memoryBefore, memoryAfter: memorySample(), ...result }); await yieldTurn();
}
let input: unknown;
if (mode === 'pages') {
  if (!config.checkpointDirectory || !config.checkpointCommit) throw new Error('Page mode requires --checkpoint-dir and --commit');
  const store = new CheckpointStore(new NodeCheckpointStorage(config.checkpointDirectory), nodeSha256, { maxSegmentBytes, cacheBytes: 0 });
  let tree: SegmentTree = (await store.manifest(config.checkpointCommit)).root;
  for (const key of config.path.split('.')) {
    if (tree.kind !== 'record') throw new Error(`Non-record at ${key}`);
    const field = tree.parts.find(part => part.kind === 'field' && part.key === key);
    if (!field || field.kind !== 'field') throw new Error(`Expected a segmented field at ${key}`); tree = field.node;
  }
  if (tree.kind !== 'record' && tree.kind !== 'array') throw new Error('Selected subtree is not paged');
  const references = tree.parts.filter(part => part.kind === 'page').slice(0, pageLimit).map(part => part.ref);
  const pages: unknown[] = [];
  for (const ref of references) pages.push(await store.readSegment(ref));
  input = { references, pages };
  const encode = async () => {
    let bytes = 0; const hash = createHash('sha256');
    for (let round = 0; round < loops; round++) for (const page of pages) { const encoded = encodeJsonBounded(page, maxSegmentBytes); bytes += encoded.byteLength; hash.update(encoded); }
    return { bytes, hash: hash.digest('hex') };
  };
  const stream = async () => {
    let bytes = 0; const hash = createHash('sha256');
    for (let round = 0; round < loops; round++) for (const page of pages) for (const encoded of jsonChunks(page)) { bytes += encoded.byteLength; hash.update(encoded); }
    return { bytes, hash: hash.digest('hex') };
  };
  await encode(); if (streamPages) await stream(); // warm-up excluded from repetitions
  for (let repeat = 0; repeat < repeats; repeat++) { await measure('encode-real-pages', encode); if (streamPages) await measure('stream-real-pages', stream); }
} else {
  const simulation = createSimulation({ population: config.population, seed: config.seed, workload: 'phase06' });
  simulation.advance(config.minutes, { interruptible: false }); const snapshot = simulation.snapshot(); simulation.dispose();
  input = { at: snapshot.world.time, citizens: Object.keys(snapshot.world.citizens).length };
  const portable = Buffer.from(serializeSave(snapshot)), canonicalHash = createHash('sha256').update(portable).digest('hex');
  const checkpoint = async () => {
    const storage = new MemoryCheckpointStorage(), store = new CheckpointStore(storage, nodeSha256, { maxSegmentBytes, cacheBytes: 0 });
    const saved = await store.save('persist', snapshot);
    return { bytes: saved.segmentBytes + saved.manifestBytes, hash: saved.commitId, extra: { canonicalHash, canonicalBytes: portable.byteLength, writtenSegments: saved.writtenSegments, reusedSegments: saved.reusedSegments } };
  };
  const stream = async () => { const hash = createHash('sha256'); let bytes = 0; for (const chunk of jsonChunks(snapshot)) { hash.update(chunk); bytes += chunk.byteLength; } return { bytes, hash: hash.digest('hex') }; };
  await checkpoint(); await stream();
  for (let repeat = 0; repeat < repeats; repeat++) { await measure('checkpoint-memory', checkpoint); await measure('portable-stream', stream); }
}
const summary = Object.fromEntries([...new Set(samples.map(s => s.operation))].map(operation => {
  const rows = samples.filter(s => s.operation === operation), wall = rows.map(s => s.wallMs).sort((a,b) => a-b), cpu = rows.map(s => s.cpuUserMs + s.cpuSystemMs).sort((a,b) => a-b);
  if (new Set(rows.map(s => `${s.hash}:${s.bytes}`)).size !== 1) throw new Error(`Nondeterministic bytes for ${operation}`);
  return [operation, { wallMedianMs: quantile(wall,.5), wallMinMs: wall[0], wallMaxMs: wall.at(-1), cpuMedianMs: quantile(cpu,.5), cpuMinMs: cpu[0], cpuMaxMs: cpu.at(-1), bytes: rows[0]!.bytes, hash: rows[0]!.hash }];
}));
await yieldTurn(); gc.stop();
await writeFile(output, JSON.stringify({ status: 'PASSED', createdAt: new Date().toISOString(), command: [process.execPath, ...process.argv.slice(1)], config, source, codeHashes, input: mode === 'pages' ? (input as { references: unknown }).references : input, summary, samples, process: { resourceUsage: process.resourceUsage(), memory: memorySample(), gc: gc.summary() },
  limitations: ['Sequential repeated operations in one process; fresh-process measurements are separate reports.', 'Page mode isolates real checkpoint-page encoding, not total checkpoint CPU.', 'Memory store excludes durable filesystem costs. Process maxRSS includes workload setup and warm-up; endpoint samples may miss short synchronous peaks.', 'No forced GC. Existing public mutable-state validation remains enabled. No history or receipt is removed.'] }, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ output, summary }));
