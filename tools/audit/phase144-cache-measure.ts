/**
 * Phase 14.4 — per-cache sizes and costs at one boundary, same policy, warm versus cold restore.
 * Usage: --directory PATH [--population 300] [--minutes 1440] [--after 360]
 * One process, arms in sequence; RSS is sampled at the end of each arm and is indicative only.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { ComputationalCacheSystem, serializeSave } from '@blackwater/core';
import { ActionCacheStore, ActionPlanCache, Simulation, type ActionSequenceOptions } from '@blackwater/simulation';
import { argumentsMap } from '../../apps/tools/src/arguments';
import { NodeComputationalCacheStorage, nodeCacheSha256 } from '../storage/cache-node';

const seed = 'phase06-endurance-v1';
const reference: ActionSequenceOptions = { behavioralDepth: 1, computationalDepth: 3, cacheMode: 'enabled' };
const identity = { worldId: `phase144-measure:${seed}`, branchId: 'main', schemaVersion: 1, rulesVersion: 'action-cache-v1', configurationHash: 'phase13-b1-c3' };
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

async function diskUsage(path: string): Promise<{ files: number; bytes: number }> {
  let files = 0, bytes = 0;
  const walk = async (dir: string): Promise<void> => {
    let entries; try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) { const child = join(dir, entry.name); if (entry.isDirectory()) await walk(child); else { files++; bytes += (await stat(child)).size; } }
  };
  await walk(path);
  return { files, bytes };
}

function timed<T>(work: () => T) {
  const cpu = process.cpuUsage(), wall = performance.now();
  const value = work();
  const used = process.cpuUsage(cpu);
  return { value, wallMs: Math.round(performance.now() - wall), cpuMs: Math.round((used.user + used.system) / 1000) };
}
async function timedAsync<T>(work: () => Promise<T>) {
  const cpu = process.cpuUsage(), wall = performance.now();
  const value = await work();
  const used = process.cpuUsage(cpu);
  return { value, wallMs: Math.round(performance.now() - wall), cpuMs: Math.round((used.user + used.system) / 1000) };
}

const args = argumentsMap();
const root = resolve(args.get('directory') ?? assert.fail('--directory PATH'));
const population = Number(args.get('population') ?? 300), minutes = Number(args.get('minutes') ?? 1440), after = Number(args.get('after') ?? 360);
assert([population, minutes, after].every(value => Number.isSafeInteger(value) && value > 0));
await rm(root, { recursive: true, force: true });
const open = () => {
  const backend = new ComputationalCacheSystem(new NodeComputationalCacheStorage(root), identity, {}, nodeCacheSha256);
  return { backend, store: new ActionCacheStore(backend), plans: new ActionPlanCache({ turnCache: backend }) };
};

const writer = open();
const live = Simulation.create({ workload: 'phase13', population, seed, actionSequence: reference, actionPlanCache: writer.plans });
const runFirst = timed(() => live.advance(minutes, { interruptible: false }));
const save = live.snapshot(), portable = serializeSave(save), boundary = digest(portable);
const residentAtBoundary = { plans: live.actionPlans!.metrics(), sequence: live.actionSequence!.metrics(), memory: live.memory.inspect().cacheBytes };
const persisted = await timedAsync(() => writer.store.persist(live, boundary));
const disk = await diskUsage(root);
const control = timed(() => live.advance(after, { interruptible: false }));
const expected = serializeSave(live.snapshot());
const liveMetrics = { plans: live.actionPlans!.metrics(), sequence: live.actionSequence!.metrics() };
live.dispose();

const arms = [];
for (const arm of ['warm', 'cold'] as const) {
  const caches = open();
  const sim = Simulation.fromSave(save, { actionSequence: reference, actionPlanCache: caches.plans });
  const hydrated = arm === 'warm' ? await timedAsync(() => caches.store.hydrate(sim, boundary)) : undefined;
  const run = timed(() => sim.advance(after, { interruptible: false }));
  const final = serializeSave(sim.snapshot());
  arms.push({ arm, hydrated: hydrated && { ...hydrated.value, wallMs: hydrated.wallMs, cpuMs: hydrated.cpuMs },
    advance: { wallMs: run.wallMs, cpuMs: run.cpuMs }, equalToContinuous: final === expected, sha256: digest(final),
    plans: sim.actionPlans!.metrics(), sequence: sim.actionSequence!.metrics(), rssBytes: process.memoryUsage().rss });
  sim.dispose();
}
assert(arms.every(arm => arm.equalToContinuous), 'Warm and cold restores reproduce the continuous run');
await rm(root, { recursive: true, force: true });
console.log(JSON.stringify({ status: 'PASSED', processId: process.pid, node: process.version, seed, population, policy: reference,
  boundaryAt: save.world.time, boundarySha256: boundary, saveBytes: Buffer.byteLength(portable), firstRun: { wallMs: runFirst.wallMs, cpuMs: runFirst.cpuMs },
  residentAtBoundary, persisted: { ...persisted.value, wallMs: persisted.wallMs, cpuMs: persisted.cpuMs, storage: writer.backend.getCacheStats() }, disk,
  continuousAfter: { minutes: after, wallMs: control.wallMs, cpuMs: control.cpuMs, sha256: digest(expected), ...liveMetrics }, arms }, null, 2));
