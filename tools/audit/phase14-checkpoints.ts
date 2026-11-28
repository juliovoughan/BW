import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CheckpointStore, assertWorldIntegrity } from '@blackwater/core';
import { Simulation, type SimulationWorkload } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { assertConserved, conservedTotals, memorySample, sourceProvenance } from '../benchmark/phase05-common';
import type { EnduranceBoundary, EnduranceManifest } from '../benchmark/phase07-endurance';
import { mutableReportOutput } from '../report/mutable-output';
import { NodeCheckpointStorage, nodeSha256 } from '../storage/node';

const VERSION = 'phase14-checkpoint-validation-v1';
const REFERENCE_RUNTIME = '2509b76eed12a2fa2b18dc12119d5301bd6cf979b7a5c1284f6e40b190ffc6af';
interface CheckpointCase { id: string; directory: string; day: number; workload: 'phase11' | 'phase12' | 'phase13'; expectedSha256: string; expectedBytes: number }
const cases: CheckpointCase[] = [
  { id: 'phase12-day2-native', directory: '/workspace/phase12-runs/3000-30d', day: 2, workload: 'phase12', expectedSha256: 'ca043d458de69d74262185975ace05bd7553022dc081f14a752a6433def8687a', expectedBytes: 42930694 },
  { id: 'phase12-day2-to-phase13', directory: '/workspace/phase12-runs/3000-30d', day: 2, workload: 'phase13', expectedSha256: 'ca043d458de69d74262185975ace05bd7553022dc081f14a752a6433def8687a', expectedBytes: 42930694 },
  { id: 'phase12-day4-native', directory: '/workspace/phase12-runs/3000-30d', day: 4, workload: 'phase12', expectedSha256: 'feba244dfa6c33f00e49f402de43cbab5f38793f848c54a08c762169afbc4b30', expectedBytes: 103358165 },
  { id: 'phase12-day4-to-phase13', directory: '/workspace/phase12-runs/3000-30d', day: 4, workload: 'phase13', expectedSha256: 'feba244dfa6c33f00e49f402de43cbab5f38793f848c54a08c762169afbc4b30', expectedBytes: 103358165 },
  { id: 'phase11-lots-day2-native', directory: '/workspace/blackwater11-lots-runs/candidate-3000-30d', day: 2, workload: 'phase11', expectedSha256: 'db0441d2cd0bbacc1dac88e38229918b0b5adf7fb1abf0f392d22b813cbaff93', expectedBytes: 35801861 },
];
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
async function optional<T>(path: string): Promise<T | undefined> {
  try { return JSON.parse(await readFile(path, 'utf8')) as T; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; return undefined; }
}
async function assertOffline(directory: string) {
  const lock = await optional<{ pid: number }>(join(directory, 'run.lock'));
  if (!lock) return;
  assert(Number.isSafeInteger(lock.pid) && lock.pid > 0, 'Cannot verify source lock ownership');
  try { process.kill(lock.pid, 0); throw Error('Source endurance worker is alive; checkpoint probe refuses a second operational world'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
}
/** Admit only predecessors of the manifest-selected boundary; orphan snapshots are never selected. */
async function confirmed(directory: string, manifest: EnduranceManifest): Promise<Map<number, EnduranceBoundary>> {
  const records: { owner: string; boundary: EnduranceBoundary }[] = [];
  for (const owner of await readdir(join(directory, 'attempts'))) {
    for (const name of await readdir(join(directory, 'attempts', owner))) {
      if (!/^block-\d+\.json$/.test(name)) continue;
      const row = await optional<{ boundary: EnduranceBoundary }>(join(directory, 'attempts', owner, name));
      if (row?.boundary) records.push({ owner, boundary: row.boundary });
    }
  }
  const result = new Map<number, EnduranceBoundary>(), visited = new Set<string>();
  let cursor: EnduranceBoundary | undefined = manifest.boundary;
  while (cursor) {
    assert(!visited.has(cursor.slot), 'Predecessor checkpoint cycle'); visited.add(cursor.slot);
    const selected = records.filter(row => row.boundary.slot === cursor!.slot && row.boundary.commitId === cursor!.commitId && row.boundary.portableSha256 === cursor!.portableSha256);
    assert.equal(selected.length, 1, 'Manifest-selected checkpoint must have one metadata owner');
    const owner = selected[0]!.owner;
    const load = await optional<{ boundary: EnduranceBoundary }>(join(directory, 'attempts', owner, 'load.json'));
    const from = load?.boundary.time ?? manifest.startTime;
    for (const row of records) {
      if (row.owner !== owner || row.boundary.time < from || row.boundary.time > cursor.time || row.boundary.index > cursor.index) continue;
      const previous = result.get(row.boundary.time);
      assert(!previous || previous.portableSha256 === row.boundary.portableSha256, 'Conflicting confirmed checkpoint hash');
      result.set(row.boundary.time, row.boundary);
    }
    cursor = load?.boundary;
  }
  return result;
}
async function portable(sim: Simulation) {
  const hash = createHash('sha256'), started = performance.now();
  const { bytes } = await sim.exportSave({ write(chunk) { hash.update(chunk); } });
  return { sha256: hash.digest('hex'), bytes, wallMs: performance.now() - started };
}
function essentialState(sim: Simulation) {
  const world = sim.world, pending = createHash('sha256');
  const actors = Object.keys(world.citizens).sort();
  const pendingCounts: Record<string, number> = {};
  for (const id of actors) {
    const intents = world.citizens[id]!.actionQueue?.intents.filter(intent => intent.state === 'planned' || intent.state === 'active' || intent.state === 'suspended') ?? [];
    for (const intent of intents) pendingCounts[intent.state] = (pendingCounts[intent.state] ?? 0) + 1;
    pending.update(id); pending.update('\0'); pending.update(JSON.stringify(intents)); pending.update('\0');
  }
  return { time: world.time, citizenIdsSha256: digest(actors), citizenCount: actors.length, conserved: conservedTotals(world),
    rngSha256: digest(sim.rng.snapshot()), accountsSha256: digest(world.accounts), jobsSha256: digest(world.life?.jobs),
    pendingIntentsSha256: pending.digest('hex'), pendingCounts, schedulerClock: sim.scheduler.now };
}
async function worker(spec: CheckpointCase, minutes: number) {
  const startedAt = new Date().toISOString(), source = await sourceProvenance();
  assert.equal(source.runtimeSha256, REFERENCE_RUNTIME, 'Probe requires the pinned Phase13 runtime');
  await assertOffline(spec.directory);
  const manifest = JSON.parse(await readFile(join(spec.directory, 'progress.json'), 'utf8')) as EnduranceManifest;
  assert.equal(manifest.config.seed, 'phase06-endurance-v1'); assert.equal(manifest.config.population, 3000);
  assert.equal(manifest.config.segmentBytes, 524288); assert.equal(manifest.config.turnMinutes, 60); assert.equal(manifest.status, 'PASSED');
  const time = manifest.startTime + spec.day * 1440, boundary = (await confirmed(spec.directory, manifest)).get(time);
  assert(boundary, 'Pinned source checkpoint is not part of the selected chain');
  assert.equal(boundary.portableSha256, spec.expectedSha256); assert.equal(boundary.portableBytes, spec.expectedBytes);
  assert.equal(manifest.config.workload, spec.directory.includes('phase12-runs') ? 'phase12' : 'phase11');
  const storage = new NodeCheckpointStorage(join(spec.directory, 'checkpoints'));
  assert.equal(await storage.active(boundary.slot), boundary.commitId);
  const store = new CheckpointStore(storage, nodeSha256, { maxSegmentBytes: 524288, cacheBytes: 0 });
  const memoryBefore = memorySample(), loadAt = performance.now();
  let sim: Simulation | undefined = await Simulation.fromCheckpoint(store, boundary.slot, { workload: spec.workload as SimulationWorkload });
  const loadMs = performance.now() - loadAt;
  assert(sim, 'Source checkpoint could not be hydrated');
  try {
    assert.equal(sim.world.time, time); assert.equal(sim.world.simulationConfig?.workload, spec.workload);
    assertWorldIntegrity(sim.world); assertConserved(sim.world, manifest.initialTotals); assert.deepEqual(sim.bus.errors, []);
    const initial = await portable(sim), essentialBefore = essentialState(sim), migrated = spec.workload !== manifest.config.workload;
    if (!migrated) { assert.equal(initial.sha256, spec.expectedSha256); assert.equal(initial.bytes, spec.expectedBytes); }
    const cpuAt = process.cpuUsage(), advanceAt = performance.now();
    const advance = sim.advance(minutes, { interruptible: false });
    const cpu = process.cpuUsage(cpuAt), advanceMs = performance.now() - advanceAt;
    assert.equal(advance.to - advance.from, minutes); assert.equal(sim.world.time, time + minutes);
    assertWorldIntegrity(sim.world); assertConserved(sim.world, manifest.initialTotals); assert.deepEqual(sim.bus.errors, []);
    const final = await portable(sim), memoryAfter = memorySample();
    assert.equal((await sourceProvenance()).runtimeSha256, source.runtimeSha256, 'Runtime changed during probe');
    return { status: 'PASSED', id: spec.id, source, startedAt, endedAt: new Date().toISOString(), sourceRun: { directory: spec.directory, config: manifest.config, runtime: manifest.source, runId: manifest.runId },
      sourceBoundary: boundary, migrated, requestedWorkload: spec.workload, restoredConfiguration: sim.world.simulationConfig,
      expectedNativePortable: { sha256: spec.expectedSha256, bytes: spec.expectedBytes }, initial, nativeHashMatches: migrated ? null : initial.sha256 === spec.expectedSha256 && initial.bytes === spec.expectedBytes,
      essentialBefore, final, advance: { from: advance.from, to: advance.to, executed: advance.executed, minutes, wallMs: advanceMs, cpuUserMs: cpu.user / 1000, cpuSystemMs: cpu.system / 1000 },
      integrity: 'PASSED_BEFORE_AND_AFTER', conservation: 'PASSED_AGAINST_ORIGINAL_MANIFEST', eventBusErrors: sim.bus.errors.length,
      memory: { before: memoryBefore, after: memoryAfter, processMaxRssBytes: process.resourceUsage().maxRSS * 1024 }, loadMs,
      limitations: ['The minimal advance is an infrastructure/usability probe, not a behavioral replay of days2–5.', 'Native restoration requires the complete portable hash and byte count, including RNG and scheduler. Migration intentionally changes workload and prunes permitted terminal action history.', 'Migration checks compare selected canonical components with the separately loaded native case; final hashes across different workloads are not required to match.', 'No source checkpoint, source progress manifest, or canonical engine file is written.'] };
  } finally { sim.dispose(); sim = undefined; }
}

const args = argumentsMap(), chosen = args.get('worker'), minutes = integerArgument(args, 'minutes', 1);
assert(minutes >= 1 && minutes <= 5, 'Checkpoint usability probe advances only1–5logical minutes');
if (chosen) {
  const spec = cases.find(row => row.id === chosen); assert(spec, 'Unknown pinned checkpoint case');
  console.log(JSON.stringify(await worker(spec, minutes)));
} else {
  const outputArg = args.get('output'); assert(outputArg, 'Use --output NEW_PATH [--minutes1]');
  const output = await mutableReportOutput(outputArg); await mkdir(dirname(output), { recursive: true });
  const startedAt = new Date().toISOString(), source = await sourceProvenance(), driverSha256 = createHash('sha256').update(await readFile(fileURLToPath(import.meta.url))).digest('hex');
  const rows: Awaited<ReturnType<typeof worker>>[] = [], executions: object[] = [];
  await writeFile(output, JSON.stringify({ status: 'INCOMPLETE', version: VERSION, startedAt, source, driverSha256, cases: [], executions: [] }, null, 2) + '\n', { flag: 'wx' });
  for (const spec of cases) {
    const command = [process.execPath, '--max-old-space-size=5120', '--import', 'tsx', fileURLToPath(import.meta.url), '--worker', spec.id, '--minutes', String(minutes)];
    const wallAt = performance.now(), child = spawnSync(command[0]!, command.slice(1), { cwd: process.cwd(), encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
    executions.push({ id: spec.id, command, exitCode: child.status, signal: child.signal, elapsedMs: performance.now() - wallAt, stderr: child.stderr, spawnError: child.error?.message });
    if (child.status !== 0) {
      await writeFile(output, JSON.stringify({ status: 'FAILED_CHECKPOINT_VALIDATION', version: VERSION, startedAt, endedAt: new Date().toISOString(), source, driverSha256, minutes, cases: rows, executions }, null, 2) + '\n');
      throw Error(`Checkpoint probe failed: ${spec.id}. Source is preserved; inspect ${output}`);
    }
    rows.push(JSON.parse(child.stdout.trim()));
    await writeFile(output, JSON.stringify({ status: 'INCOMPLETE', version: VERSION, startedAt, source, driverSha256, minutes, cases: rows, executions }, null, 2) + '\n');
  }
  const migrations = [2, 4].map(day => {
    const native = rows.find(row => row.id === `phase12-day${day}-native`)!, migrated = rows.find(row => row.id === `phase12-day${day}-to-phase13`)!;
    assert.deepEqual(migrated.essentialBefore, native.essentialBefore, `Phase12→13 migration changed protected component at day${day}`);
    return { day, status: 'PASSED', comparison: 'Same logical time, identity set, RNG, accounts, jobs, economic conservation and pending action intents before minimal advance. Full migrated hash differs by design.', nativeSha256: native.initial.sha256, migratedSha256: migrated.initial.sha256 };
  });
  await writeFile(output, JSON.stringify({ status: 'PASSED', version: VERSION, startedAt, endedAt: new Date().toISOString(), source, driverSha256, command: [process.execPath, ...process.argv.slice(1)], minutes,
    node: process.version, cwd: process.cwd(), nodeOptions: process.env.NODE_OPTIONS ?? '', cases: rows, migrations, executions,
    scope: 'Three pinned source checkpoints; five sequential child processes; native complete hash verification, Phase12→13 migration checks, conservation/integrity and minimal offline advance only. No full14.1replay.' }, null, 2) + '\n');
  console.log(JSON.stringify({ status: 'PASSED', cases: rows.length, sourceCheckpoints: 3, output: resolve(output) }));
}
