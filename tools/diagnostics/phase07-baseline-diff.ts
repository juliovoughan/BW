import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CheckpointStore, writeJsonStream, type PropertyLease, type ScheduledTask } from '@blackwater/core';
import { argumentsMap } from '../../apps/tools/src/arguments';
import { NodeCheckpointStorage, nodeSha256 } from '../storage/node';
import { mutableReportOutput } from '../report/mutable-output';

interface Digest { sha256: string; bytes: number }
interface Summary {
  status: 'LOADED_RAW_CHECKPOINT'; directory: string; slot: string; commitId: string;
  raw: Digest; world: Digest; worldComponents: Record<string, Digest>;
  rng: Digest; scheduler: Digest;
  schedulerView: { now: number; sequence: number; tasks: ScheduledTask[]; completed: string[] };
  elapsedMs: number; peakRssBytes: number; memory: NodeJS.MemoryUsage;
}
const args = argumentsMap();
async function digest(value: unknown): Promise<Digest> {
  const hash = createHash('sha256');
  const written = await writeJsonStream(value, { write(chunk) { hash.update(chunk); } }, { chunkBytes: 65536 });
  return { sha256: hash.digest('hex'), bytes: written.bytes };
}

async function worker(): Promise<void> {
  const directory = args.get('store'), slot = args.get('slot'), output = args.get('output');
  if (!directory || !slot || !output) throw Error('Worker requires --store, --slot and --output');
  const started = performance.now(), storage = new NodeCheckpointStorage(directory);
  const store = new CheckpointStore(storage, nodeSha256, { maxSegmentBytes: 524288, cacheBytes: 0 });
  const commitId = await storage.active(slot); assert.ok(commitId, 'Checkpoint slot is missing');
  // No Simulation constructor/install, migration command or scheduler normalisation.
  // Each worker holds exactly one independently owned raw checkpoint.
  const save = await store.load(slot, commitId); assert.ok(save);
  const worldComponents: Summary['worldComponents'] = {};
  for (const [key, value] of Object.entries(save.world)) if (value !== undefined) worldComponents[key] = await digest(value);
  const report: Summary = { status: 'LOADED_RAW_CHECKPOINT', directory, slot, commitId,
    raw: await digest(save), world: await digest(save.world), worldComponents, rng: await digest(save.rng), scheduler: await digest(save.scheduler),
    schedulerView: save.scheduler, elapsedMs: performance.now() - started, peakRssBytes: process.resourceUsage().maxRSS * 1024, memory: process.memoryUsage() };
  await writeFile(output, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
  console.log(JSON.stringify({ status: report.status, output, raw: report.raw, world: report.world, rng: report.rng, tasks: report.schedulerView.tasks.length }));
}

async function comparison(): Promise<void> {
  const oldDirectory = args.get('old-store') ?? '/workspace/blackwater-phase06-verification/endurance-final-48e4efd/population-3000-long-hot';
  const runDirectory = args.get('new-run') ?? '/workspace/blackwater07-runs/original-3000-15d';
  const progress = JSON.parse(await readFile(resolve(runDirectory, 'progress.json'), 'utf8')) as {
    status: string; boundary: { slot: string; portableSha256: string; portableBytes: number }; source: unknown;
  };
  const output = await mutableReportOutput(args.get('output') ?? 'artifacts/phases/phase-07/baseline/raw-checkpoint-diff.json');
  await mkdir(dirname(output), { recursive: true });
  const cases = [
    { name: 'historical-phase06', store: oldDirectory, slot: args.get('old-slot') ?? 'endurance' },
    { name: 'frozen-reproduction', store: resolve(runDirectory, 'checkpoints'), slot: progress.boundary.slot },
  ];
  const summaries: Summary[] = [], executions: unknown[] = [];
  for (const item of cases) {
    const destination = output.replace(/\.json$/, `.${item.name}.json`);
    const command = [process.execPath, '--import', 'tsx', fileURLToPath(import.meta.url), '--worker', 'true', '--store', item.store, '--slot', item.slot, '--output', destination];
    const started = performance.now(), at = new Date().toISOString();
    const child = spawn(command[0]!, command.slice(1), { stdio: 'inherit' });
    const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done, reject) => {
      child.once('error', reject); child.once('close', (code, signal) => done({ code, signal }));
    });
    executions.push({ command, startedAt: at, elapsedMs: performance.now() - started, ...result });
    assert.equal(result.code, 0, `Raw checkpoint worker failed: ${item.name}`);
    summaries.push(JSON.parse(await readFile(destination, 'utf8')) as Summary);
  }
  const [old, current] = summaries as [Summary, Summary];
  assert.equal(current.raw.sha256, progress.boundary.portableSha256, 'Raw reproduction checkpoint differs from its runner-confirmed portable hash');
  assert.equal(current.raw.bytes, progress.boundary.portableBytes);
  const keys = [...new Set([...Object.keys(old.worldComponents), ...Object.keys(current.worldComponents)])].sort();
  const componentDifferences = keys.filter(key => old.worldComponents[key]?.sha256 !== current.worldComponents[key]?.sha256);
  const oldTasks = new Map(old.schedulerView.tasks.map(task => [task.id, task])), newTasks = new Map(current.schedulerView.tasks.map(task => [task.id, task]));
  const removedTasks = [...oldTasks].filter(([id]) => !newTasks.has(id)).map(([, task]) => task);
  const addedTasks = [...newTasks].filter(([id]) => !oldTasks.has(id)).map(([, task]) => task);
  const changedTasks = [...oldTasks].filter(([id, task]) => newTasks.has(id) && JSON.stringify(task) !== JSON.stringify(newTasks.get(id)))
    .map(([id, task]) => ({ id, historical: task, reproduction: newTasks.get(id) }));
  const oldCompleted = new Set(old.schedulerView.completed), newCompleted = new Set(current.schedulerView.completed);
  const report = { status: 'COMPARED_RAW_CHECKPOINTS', at: new Date().toISOString(), reproductionStatus: progress.status, reproductionSource: progress.source,
    checkpoints: summaries.map(({ schedulerView, worldComponents, ...summary }) => ({ ...summary, worldComponents, taskCount: schedulerView.tasks.length, schedulerNow: schedulerView.now, schedulerSequence: schedulerView.sequence })),
    conclusions: {
      worldExactlyEqual: old.world.sha256 === current.world.sha256,
      allWorldComponentsExactlyEqual: componentDifferences.length === 0,
      rngExactlyEqual: old.rng.sha256 === current.rng.sha256,
      schedulerExactlyEqual: old.scheduler.sha256 === current.scheduler.sha256,
      schedulerClockEqual: old.schedulerView.now === current.schedulerView.now,
      schedulerSequenceEqual: old.schedulerView.sequence === current.schedulerView.sequence,
      commonTasksExactlyEqual: changedTasks.length === 0,
      removedOnlyPropertyRentTasks: removedTasks.length > 0 && removedTasks.every(task => task.kind === 'property.rent'),
    },
    componentDifferences,
    schedulerDifferences: { removedTasks, addedTasks, changedTasks,
      completedOnlyHistorical: [...oldCompleted].filter(id => !newCompleted.has(id)), completedOnlyReproduction: [...newCompleted].filter(id => !oldCompleted.has(id)),
      completedOrderEqual: JSON.stringify(old.schedulerView.completed) === JSON.stringify(current.schedulerView.completed) },
    byteDifference: old.raw.bytes - current.raw.bytes, executions,
    interpretation: ['Raw CheckpointStore.load is used without installing a Simulation or advancing logical time.',
      'World and RNG equality are checked independently of the entire scheduler snapshot. A different pending queue changes full-save bytes without necessarily changing physical or cognitive state.',
      'Each worker loads only one full checkpoint and hashes bounded JSON chunks. The comparison process retains small component digests and task DTOs, not two worlds.',
      'The historical checkpoint predates the property.end-lease task cleanup in code 7559bea. Exact task differences are retained so that this explanation can be verified rather than assumed.'] };
  await writeFile(output, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
  console.log(JSON.stringify({ output, conclusions: report.conclusions, removed: removedTasks.length, added: addedTasks.length, changed: changedTasks.length, byteDifference: report.byteDifference }));
}
async function verifyTerminalRents(path: string): Promise<void> {
  const compared = JSON.parse(await readFile(path, 'utf8')) as {
    checkpoints: { directory: string; slot: string; commitId: string; schedulerNow: number }[];
    schedulerDifferences: { removedTasks: ScheduledTask[] };
  };
  const old = compared.checkpoints[0]; assert.ok(old);
  const store = new CheckpointStore(new NodeCheckpointStorage(old.directory), nodeSha256, { maxSegmentBytes: 524288, cacheBytes: 0 });
  const selected = await store.readPath(old.slot, ['world', 'property', 'leases'], { commitId: old.commitId });
  assert.ok(selected?.value, 'Historical property lease component is missing');
  const leases = selected.value as Record<string, PropertyLease>;
  const removed = compared.schedulerDifferences.removedTasks.map(task => {
    const lease = typeof task.payload === 'string' ? leases[task.payload] : undefined;
    return { taskId: task.id, taskKind: task.kind, dueAt: task.dueAt, leaseId: task.payload,
      leaseStatus: lease?.status ?? 'MISSING', endedAt: lease?.endedAt, actorId: lease?.actorId, buildingId: lease?.buildingId };
  });
  const report = { status: 'VERIFIED_REMOVED_RENT_TASKS', at: new Date().toISOString(), comparison: path,
    historicalCommit: old.commitId, logicalAt: old.schedulerNow, removedTasks: removed,
    allRemovedTasksHaveEndedLeases: removed.length > 0 && removed.every(task => task.taskKind === 'property.rent' && task.leaseStatus === 'ended'),
    allRemovedTasksWereFuture: removed.every(task => task.dueAt > old.schedulerNow),
    note: 'Selective read is pinned to the exact historical checkpoint commit. Ended leases are canonical; their obsolete pending callbacks cannot collect rent under the ordinary property.rent handler.' };
  const output = await mutableReportOutput(args.get('output') ?? path.replace(/\.json$/, '.terminal-rents.json'));
  await writeFile(output, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
  console.log(JSON.stringify({ output, allRemovedTasksHaveEndedLeases: report.allRemovedTasksHaveEndedLeases, allRemovedTasksWereFuture: report.allRemovedTasksWereFuture, count: removed.length }));
}
if (args.get('worker') === 'true') await worker();
else if (args.get('rent-proof')) await verifyTerminalRents(args.get('rent-proof')!);
else await comparison();
