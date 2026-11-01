import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createSimulation, createWorld, Simulation, type SimulationWorkload } from '../../packages/simulation/src/index';
import { assertWorldIntegrity, compactSave, parseSave, serializeSave, type SaveSnapshot } from '../../packages/core/src/index';
import { jsonByteLength } from '../../packages/core/src/memory';
import { writeJsonStream } from '../../packages/core/src/storage/stream';
import type { CheckpointWriteResult } from '../../packages/core/src/storage/types';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { MemorySampler } from './sampler';

const args = argumentsMap(), population = integerArgument(args, 'population', 300), days = integerArgument(args, 'days', 8);
const workload = args.get('workload') ?? 'phase04', operation = args.get('operation') ?? 'full', mode = args.get('mode') ?? 'legacy';
if (!['phase03', 'phase04', 'phase05'].includes(workload) || !['full', 'generation', 'compaction'].includes(operation) || !['legacy', 'stream', 'segmented'].includes(mode)) throw new Error('Unsupported profiling configuration.');
if (operation === 'compaction' && mode !== 'legacy') throw new Error('Compaction comparison uses the detached legacy path; mode must be legacy.');
const output = args.get('output') ?? 'artifacts/memory-profile.json', seed = args.get('seed') ?? 'phase05-memory-v1';
await mkdir(dirname(resolve(output)), { recursive: true });
const temporary = `${output}.save.tmp`, sampler = new MemorySampler(integerArgument(args, 'interval-ms', 20));
let simulation: Simulation | undefined, snapshot: SaveSnapshot | undefined, text: string | undefined, parsed: SaveSnapshot | undefined;
let saveBytes: number | undefined, saveSha256: string | undefined, compaction: unknown, subsystemBytes: Record<string, number> = {};
let checkpoint: CheckpointWriteResult | undefined, unchangedCheckpoint: CheckpointWriteResult | undefined;
const forceGc = args.has('force-gc');
function releasePoint(label: string) { if (forceGc) { if (!global.gc) throw new Error('--force-gc requires Node --expose-gc.'); global.gc(); } sampler.sample(label); }
async function hashDocument(value: unknown): Promise<string> {
  const hash = createHash('sha256'); await writeJsonStream(value, { write(chunk) { hash.update(chunk); } }, { chunkBytes: 16384 }); return hash.digest('hex');
}
const view = (): SaveSnapshot => ({ formatVersion: 1, world: simulation!.world, rng: simulation!.rng.snapshot(), scheduler: simulation!.scheduler.snapshot() });
if (args.has('warmup')) {
  let warmup: Simulation | undefined = createSimulation({ seed: `${seed}:warmup`, population: 100, workload: 'phase04' });
  warmup.advance(240, { interruptible: false }); warmup.dispose(); warmup = undefined;
  await new Promise<void>(resolve => setImmediate(resolve));
}
sampler.start(); sampler.sample('before-world');
try {
  if (operation === 'generation') {
    let world = await sampler.stage('population-generation-only', () => createWorld(seed, population));
    subsystemBytes = Object.fromEntries(Object.entries(world).map(([key, value]) => [key, jsonByteLength(value)]));
    world = undefined as unknown as typeof world; releasePoint('after-generation-reference-release');
  } else {
    simulation = await sampler.stage('world-and-engine-initialization', () => createSimulation({ seed, population, workload: workload as SimulationWorkload }));
    for (let day = 0; day < days; day++) {
      await sampler.stage(`simulate-day-${day + 1}`, () => {
        for (let hour = 0; hour < 24; hour++) { simulation!.advance(60, { interruptible: false }); sampler.sample(`simulation:${day + 1}:${hour + 1}`); }
      });
    }
    await sampler.stage('world-integrity-validation', () => assertWorldIntegrity(simulation!.world));
    if (simulation.bus.errors.length) throw new AggregateError(simulation.bus.errors);
    snapshot = mode === 'legacy' ? await sampler.stage('detached-snapshot-and-migration-validation', () => simulation!.snapshot()) : view();
    subsystemBytes = await sampler.stage('tool-only-subsystem-byte-audit', () => {
      const world = snapshot!.world;
      const bytes = Object.fromEntries(Object.entries(world).map(([key, value]) => [key, jsonByteLength(value)]));
      if (world.life) for (const [key, value] of Object.entries(world.life)) bytes[`life.${key}`] = jsonByteLength(value);
      if (world.life?.development) for (const [key, value] of Object.entries(world.life.development)) bytes[`development.${key}`] = jsonByteLength(value);
      return bytes;
    });
    if (operation === 'compaction') {
      const packed = await sampler.stage('compaction', () => compactSave(snapshot!));
      compaction = packed.stats; snapshot = packed.save;
    }
    if (mode === 'segmented') {
      const { CheckpointStore } = await import('../../packages/core/src/storage/checkpoint');
      const { NodeCheckpointStorage, nodeSha256 } = await import('../storage/node');
      const store = new CheckpointStore(new NodeCheckpointStorage(`${temporary}.segments`), nodeSha256, { cacheBytes: 0 });
      saveBytes = jsonByteLength(snapshot); saveSha256 = await sampler.stage('tool-only-save-hash', () => hashDocument(snapshot));
      snapshot = undefined;
      checkpoint = await sampler.stage('segmented-checkpoint-no-world-clone', () => simulation!.checkpoint(store, 'memory'));
      unchangedCheckpoint = await sampler.stage('unchanged-checkpoint-segment-reuse', () => simulation!.checkpoint(store, 'memory'));
      simulation.dispose(); simulation = undefined; releasePoint('after-save-temporary-reference-release');
      simulation = await sampler.stage('segmented-load-owned-runtime-no-world-clone', () => Simulation.fromCheckpoint(store, 'memory'));
      if (!simulation) throw new Error('Written checkpoint was not recoverable.');
      store.clearCache();
    } else {
      if (mode === 'legacy') {
        text = await sampler.stage('serialization-and-validation', () => serializeSave(snapshot!));
        saveBytes = Buffer.byteLength(text); saveSha256 = createHash('sha256').update(text).digest('hex');
        await sampler.stage('file-write', () => writeFile(temporary, text!, 'utf8'));
      } else {
        const { writeSaveFile } = await import('../storage/node');
        saveSha256 = await sampler.stage('tool-only-save-hash', () => hashDocument(snapshot));
        const written = await sampler.stage('streamed-legacy-json-save-no-world-clone', () => writeSaveFile(temporary, snapshot!, { chunkBytes: 16384 }));
        saveBytes = written.bytes;
      }
      simulation.dispose(); simulation = undefined; snapshot = undefined; text = undefined;
      releasePoint('after-save-temporary-reference-release');
      text = await sampler.stage('file-read', () => readFile(temporary, 'utf8'));
      if (createHash('sha256').update(text).digest('hex') !== saveSha256) throw new Error('Stored save hash differs.');
      parsed = await sampler.stage('json-parse-migration-validation', () => parseSave(text!));
      text = undefined; releasePoint('after-read-string-release');
      simulation = await sampler.stage('runtime-restore-clone-migration-validation', () => Simulation.fromSave(parsed!));
      parsed = undefined; releasePoint('after-load-input-reference-release');
    }
    const restoredHash = await sampler.stage('tool-only-restored-hash-verification', () => hashDocument(view()));
    if (restoredHash !== saveSha256) throw new Error('Restored full state differs.');
    simulation.dispose(); simulation = undefined;
  }
  releasePoint('after-final-reference-release');
  const memory = await sampler.stop();
  let commit: string | null = null; try { commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* Portable archives have no .git. */ }
  const dependencyVersions = Object.fromEntries(await Promise.all(['vite','vitest','typescript','tsx'].map(async id => [id, (JSON.parse(await readFile(resolve('node_modules',id,'package.json'),'utf8')) as {version:string}).version])));
  const report = { profilerVersion: 2, at: new Date().toISOString(), command: ['tsx tools/memory/worker.ts', ...process.argv.slice(2)].join(' '), commit, seed, population, days, workload, operation, mode,
    node: process.version, versions: process.versions, dependencyVersions, execArgv: process.execArgv, forceGc, warmedSeparateWorld: args.has('warmup'), saveBytes, saveSha256, compaction, checkpoint, unchangedCheckpoint, subsystemBytes, ...memory,
    retention: [mode === 'legacy' ? 'Snapshot operation intentionally retains the live world plus its detached snapshot, matching normal save behavior.' : 'Streaming/segmented save reads a quiescent runtime view, without a detached complete world clone.',
      'The previous simulation is released before file read/load; no previous world is retained during replay.', mode === 'segmented' ? 'Segmented load transfers private ownership of decoded records into the runtime, without another world clone.' : 'The loaded input and runtime clone coexist during restore; explicit release follows the operation.'],
    assertions: operation === 'generation' ? ['Population generation measured in a separate process without initializing the simulation engines.'] : ['Existing runtime and scheduler used without reducing precision or disabling engines.', 'World integrity and event-bus errors checked.', 'Entire serialized, parsed and restored save hashes match exactly.'] };
  await writeFile(output, JSON.stringify(report, null, 2) + '\n'); console.log(JSON.stringify({ output, operation, population, days, saveBytes, saveSha256, observedPeak: report.observedPeak, stages: report.stages }, null, 2));
} catch (error) {
  const memory = await sampler.stop(); await writeFile(output, JSON.stringify({ status: 'failed', at: new Date().toISOString(), population, days, workload, operation, mode, error: String(error), ...memory }, null, 2) + '\n'); throw error;
} finally { simulation?.dispose(); await rm(temporary, { force: true }); await rm(`${temporary}.segments`, { recursive: true, force: true }); }
