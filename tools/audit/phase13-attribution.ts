import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { CheckpointStore, jsonByteLength, writePortableSave, type SaveSnapshot } from '@blackwater/core';
import { argumentsMap } from '../../apps/tools/src/arguments';
import type { EnduranceManifest } from '../benchmark/phase07-endurance';
import { getHeapStatistics } from 'node:v8';
import { mutableReportOutput } from '../report/mutable-output';
import { NodeCheckpointStorage, nodeSha256 } from '../storage/node';

type RecordValue = Record<string, unknown>;

const categories = ['actorState', 'currentExecution', 'liveIntents', 'terminalIntents', 'queueIndexes', 'preconditions',
  'dependencies', 'commitments', 'knowledgeAndMemory', 'inventory', 'economyAndHistory', 'recoveryMemory', 'other'] as const;
type Category = typeof categories[number];

const queueDependencies = new Set(['dependsOn', 'parentIntentId', 'dependencies']);
const terminal = new Set(['completed', 'failed', 'cancelled', 'superseded']);
const ageFields = new Set(['knowledge', 'beliefs', 'memories', 'contacts', 'relationships']);
const inventoryFields = new Set(['inventory', 'inventories', 'items', 'lots', 'holds']);

function object(value: unknown): RecordValue {
  assert(value && typeof value === 'object' && !Array.isArray(value), 'Expected a plain JSON record');
  return value as RecordValue;
}

/** Assign each JSON key, colon and its preceding comma to that member. Containers own their delimiters. */
function members(value: unknown, visit: (key: string, child: unknown, framingBytes: number) => void): void {
  const record = object(value);
  let seen = false;
  for (const key of Object.keys(record)) {
    const child = record[key];
    if (child === undefined) continue;
    visit(key, child, jsonByteLength(key) + 1 + Number(seen));
    seen = true;
  }
}

export function attributeSave13(snapshot: SaveSnapshot) {
  const bytes = Object.fromEntries(categories.map(category => [category, 0])) as Record<Category, number>;
  const payloadBytes: Record<string, number> = {};
  const byState: Record<string, { count: number; bytes: number }> = {};
  let queues = 0, queueContribution = 0, terminalRemovalCeiling = 0, schedulerQueueTasks = 0, schedulerQueueCompletions = 0;
  const terminalReferences = { queueInternal: 0, pendingGoalPlan: 0 };
  const pendingGoalsByActor = new Map<string, Set<string>>();
  for (const [id, actor] of Object.entries(snapshot.world.autonomy?.actors ?? {})) {
    const references = new Set<string>();
    for (const goal of Object.values(actor.goals)) {
      if (goal.status !== 'active' && goal.status !== 'suspended') continue;
      for (const action of goal.plan) if (action.status === 'running' && action.referenceId) references.add(action.referenceId);
    }
    if (references.size) pendingGoalsByActor.set(id, references);
  }
  const put = (category: Category, value: unknown, framing = 0, label?: string) => {
    const length = jsonByteLength(value) + framing;
    bytes[category] += length;
    if (label) payloadBytes[label] = (payloadBytes[label] ?? 0) + length;
  };
  function visitQueue(actorId: string, value: unknown, framing: number): void {
    queues++;
    assert.equal(typeof value, 'object');
    const queue = object(value);
    const countBefore = bytes.liveIntents + bytes.terminalIntents + bytes.currentExecution + bytes.queueIndexes + bytes.preconditions + bytes.dependencies + bytes.recoveryMemory;
    bytes.queueIndexes += framing + 2;
    members(queue, (key, field, frame) => {
      if (key !== 'intents') { put('queueIndexes', field, frame); return; }
      assert(Array.isArray(field));
      const intents = field.map(object);
      const knownRefs = new Set(intents.flatMap(intent => [intent.parentIntentId, ...(Array.isArray(intent.dependsOn) ? intent.dependsOn : [])]));
      bytes.queueIndexes += frame + 2;
      let terminalRows = 0;
      for (const [index, intent] of intents.entries()) {
        const state = String(intent.state);
        const done = terminal.has(state);
        const category = done ? 'terminalIntents' : state === 'active' ? 'currentExecution' : 'liveIntents';
        const size = jsonByteLength(intent);
        const tally = byState[state] ??= { count: 0, bytes: 0 };
        tally.count++;
        tally.bytes += size;
        if (done) {
          terminalRows++;
          terminalRemovalCeiling += size;
          if (knownRefs.has(intent.id)) terminalReferences.queueInternal++;
          if (typeof intent.id === 'string' && pendingGoalsByActor.get(actorId)?.has(intent.id)) terminalReferences.pendingGoalPlan++;
        }
        bytes[category] += 2 + Number(index > 0);
        members(intent, (name, child, memberFrame) => {
          if (queueDependencies.has(name)) put('dependencies', child, memberFrame);
          else if (name === 'preconditions') put('preconditions', child, memberFrame);
          else if (name === 'suspension') {
            bytes.recoveryMemory += memberFrame + 2;
            members(child, (fieldName, fieldChild, fieldFrame) => put(queueDependencies.has(fieldName) ? 'dependencies' : 'recoveryMemory', fieldChild, fieldFrame));
          } else put(category, child, memberFrame);
        });
      }
      terminalRemovalCeiling += terminalRows - Number(terminalRows > 0 && terminalRows === intents.length);
    });
    const attribution = bytes.liveIntents + bytes.terminalIntents + bytes.currentExecution + bytes.queueIndexes + bytes.preconditions + bytes.dependencies + bytes.recoveryMemory - countBefore;
    queueContribution += attribution;
    assert.equal(attribution, jsonByteLength(queue) + framing, 'Queue attribution differs from independent byte count');
  }

  function visitCitizen(value: unknown, actorId: string, framing: number): void {
    bytes.actorState += framing + 2;
    members(value, (key, child, frame) => {
      if (key === 'actionQueue') visitQueue(actorId, child, frame);
      else if (key === 'currentExecution' || key === 'activity' && object(child).kind !== 'idle') put('currentExecution', child, frame, `citizens.*.${key}`);
      else if (key === 'foodPurchaseRetry' || key === 'actionRecovery') put('recoveryMemory', child, frame, `citizens.*.${key}`);
      else if (key === 'goals' || key === 'commitments' || key === 'schedule') put('commitments', child, frame);
      else if (ageFields.has(key)) put('knowledgeAndMemory', child, frame);
      else if (inventoryFields.has(key)) put('inventory', child, frame);
      else put('actorState', child, frame);
    });
  }

  function visitWorld(value: unknown, framing: number): void {
    bytes.other += framing + 2;
    members(value, (key, child, frame) => {
      if (key === 'citizens') {
        bytes.actorState += frame + 2;
        members(child, (id, actor, actorFrame) => visitCitizen(actor, id, actorFrame));
      } else if (key === 'life') {
        bytes.other += frame + 2;
        members(child, (lifeKey, lifeValue, lifeFrame) => {
          const category = lifeKey === 'activeActions' ? 'currentExecution' : lifeKey === 'inventories' || lifeKey === 'foodShelfLife' ? 'inventory'
            : lifeKey === 'jobs' || lifeKey === 'expenses' ? 'commitments' : lifeKey === 'profiles' ? 'actorState' : lifeKey === 'development' || lifeKey === 'markets' ? 'economyAndHistory' : 'other';
          put(category, lifeValue, lifeFrame, `world.life.${lifeKey}`);
        });
      } else if (key === 'mobility') {
        bytes.other += frame + 2;
        members(child, (name, field, memberFrame) => {
          if (name !== 'journeys') { put('other', field, memberFrame, `world.mobility.${name}`); return; }
          bytes.other += memberFrame + 2;
          members(field, (_id, journey, journeyFrame) => {
            const status = String(object(journey).status);
            put(status === 'in-transit' ? 'currentExecution' : 'economyAndHistory', journey, journeyFrame, `world.mobility.journeys.${status}`);
          });
        });
      } else {
        const category = key === 'society' || key === 'archives' ? 'knowledgeAndMemory'
          : key === 'transactions' || key === 'log' || key === 'accounts' || key === 'economics' || key === 'industry' || key === 'property' ? 'economyAndHistory'
          : key === 'recovery' ? 'recoveryMemory' : key === 'autonomy' ? 'commitments'
          : key === 'items' ? 'inventory' : key === 'player' ? 'actorState' : 'other';
        put(category, child, frame, `world.${key}`);
      }
    });
  }

  bytes.other += 2;
  members(snapshot, (key, value, frame) => {
    if (key === 'world') visitWorld(value, frame);
    else if (key === 'scheduler') {
      bytes.other += frame + 2;
      members(value, (name, field, memberFrame) => {
        if (name !== 'tasks' && name !== 'completed') { put('other', field, memberFrame, `scheduler.${name}`); return; }
        assert(Array.isArray(field));
        bytes.other += memberFrame + 2;
        for (const [index, entry] of field.entries()) {
          const isQueueIndex = name === 'tasks' ? object(entry).kind === 'actions.cohort' : String(entry).startsWith('actions:');
          if (isQueueIndex) { if (name === 'tasks') schedulerQueueTasks++; else schedulerQueueCompletions++; }
          put(isQueueIndex ? 'queueIndexes' : 'other', entry, Number(index > 0), `scheduler.${name}.${isQueueIndex ? 'queue' : 'other'}`);
        }
      });
    } else put('other', value, frame, key);
  });

  return { bytes, payloadBytes, queue: { queues, fullSerializedContributionBytes: queueContribution, byState, terminalRemovalCeilingBytes: terminalRemovalCeiling,
    terminalReferences, schedulerQueueTasks, schedulerQueueCompletions }, totalBytes: Object.values(bytes).reduce((sum, value) => sum + value, 0) };
}

async function measure(directory: string) {
  const manifest = JSON.parse(await readFile(join(directory, 'progress.json'), 'utf8')) as EnduranceManifest;
  const storage = new NodeCheckpointStorage(join(directory, 'checkpoints'));
  const store = new CheckpointStore(storage, nodeSha256, { maxSegmentBytes: manifest.config.segmentBytes, cacheBytes: 0 });
  const boundary = manifest.boundary;
  assert.equal(await storage.active(boundary.slot), boundary.commitId, 'Checkpoint slot differs from the confirmed frontier');
  const started = performance.now(), cpu = process.cpuUsage(), initialMemory = process.memoryUsage();
  const save = await store.load(boundary.slot, boundary.commitId);
  assert(save, 'Confirmed checkpoint not available');
  assert.equal(save.world.time, boundary.time);
  assert.equal(save.world.revision, boundary.revision);
  assert(!save.world.coldHistory && !save.world.warmArchive, 'Attribution needs a hydrated snapshot when archives are configured');
  const loadMs = performance.now() - started, afterLoad = process.memoryUsage();
  const attributionStarted = performance.now(), attribution = attributeSave13(save);
  const attributionMs = performance.now() - attributionStarted;
  const exportStarted = performance.now(), sha = createHash('sha256');
  const exported = await writePortableSave(save, { write(chunk) { sha.update(chunk); } });
  const readback = { bytes: exported.bytes, sha256: sha.digest('hex') };
  assert.deepEqual(readback, { bytes: boundary.portableBytes, sha256: boundary.portableSha256 });
  assert.equal(attribution.totalBytes, readback.bytes, 'Exclusive category sum differs from the portable byte count');
  return { directory, source: manifest.source, configuration: manifest.config, boundary, readback, ...attribution,
    measurement: { loadMs, attributionMs, exportMs: performance.now() - exportStarted, totalMs: performance.now() - started, cpu: process.cpuUsage(cpu),
      memory: { initial: initialMemory, afterLoad, afterExport: process.memoryUsage(), processMaxRSSBytes: process.resourceUsage().maxRSS * 1024 } } };
}

async function environmentLimit(path: string): Promise<string | null> {
  try { return (await readFile(path, 'utf8')).trim(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}

async function main() {
  const args = argumentsMap(), directory = args.get('directory'), output = args.get('output'), reference = args.get('reference');
  assert(directory && output, 'Usage: --directory <endurance-run> --output <json> [--reference <endurance-run>]');
  // Keep both checkpoint loads sequential. The first snapshot is no longer retained by the diagnostic before the second load begins.
  const sample = await measure(resolve(directory));
  console.log(JSON.stringify({ status: 'MEASURED', workload: sample.configuration.workload, bytes: sample.totalBytes, queueBytes: sample.queue.fullSerializedContributionBytes }));
  const control = reference && await measure(resolve(reference));
  const result = { status: 'PASSED', method: 'phase13-exact-portable-bytes-v1', recordedAt: new Date().toISOString(),
    environment: { node: process.version, heapLimitBytes: getHeapStatistics().heap_size_limit, memoryMax: await environmentLimit('/sys/fs/cgroup/memory.max'), cpuMax: await environmentLimit('/sys/fs/cgroup/cpu.max') },
    sample, ...(control ? { reference: control, comparison: { totalBytesDelta: sample.totalBytes - control.totalBytes,
      categoryBytesDelta: Object.fromEntries(categories.map(category => [category, sample.bytes[category] - control.bytes[category]])) } } : {}),
    methodology: [
      'Count UTF-8 JSON bytes on one confirmed checkpoint at a time, then stream the canonical portable export into an independent hash sink. Save bytes and hash must match recorded frontier.',
      'The exclusive categories assign each member key, colon, and preceding comma with its value. Containers own their delimiters. The sum includes the whole document.',
      'Queue contribution includes the citizen actionQueue member framing and its entire value. The queue detail includes state objects before array separators. The category table attributes dependency fields and suspension separately.',
      'The terminal-removal ceiling is a serialization-only calculation. Dependent intents and running autonomy plans can still need terminal outcomes, and the ceiling does not model replacements.',
      'Runtime bucket maps and stock-wakeup indexes are rebuilt in memory. Queue index bytes here count serialized queue framing, counters and action scheduler tasks/completions.',
      'Economy and history include transactions, logs, development, businesses, property and past journey records. Knowledge includes actor belief and memory fields and the society/archives extensions, including their own framing.',
      'Process RSS includes checkpoint loading, hashing, code, and runtime. Serialized bytes do not measure allocations or retained heap by category. Sequential measurement RSS high-water is cumulative within the process.',
      'The historical checkpoints share configuration parameters but represent different workload trajectories. Their delta describes observed files, not the isolated causal effect of the action queue.',
    ] };
  const destination = await mutableReportOutput(output);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ status: result.status, destination, portableBytes: sample.totalBytes }));
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) await main();
