import type { RandomSnapshot, SchedulerSnapshot } from './contracts';
import type { WorldState } from './model';
import { RandomStreams } from './rng';
import { WorldScheduler } from './scheduler';
import { assertWorldIntegrity, invariant, tick } from './validation';
import { migrateDevelopment } from './development/migration';

export const SAVE_FORMAT_VERSION = 1 as const;
export interface SaveSnapshot { formatVersion: 1; world: WorldState; rng: RandomSnapshot; scheduler: SchedulerSnapshot }

/** Detached snapshots: later simulation changes cannot mutate a save waiting for storage. */
export function createSave(world: WorldState, rng: RandomStreams, scheduler: WorldScheduler): SaveSnapshot {
  invariant(!world.coldHistory && !world.warmArchive, 'Cold history requires a hydrated snapshotAsync() for a portable JSON save');
  invariant(world.time === scheduler.now, 'Cannot save: world/scheduler clocks differ');
  const snapshot: SaveSnapshot = { formatVersion: SAVE_FORMAT_VERSION, world: structuredClone(world), rng: rng.snapshot(), scheduler: scheduler.snapshot() };
  // Validate legacy data before migration, then validate the canonical detached copy.
  validateSave(snapshot);
  const migrated = snapshot.world.life?.version === 1;
  migrateDevelopment(snapshot.world);
  if (migrated) validateSave(snapshot);
  return snapshot;
}
export function serializeSave(snapshot: SaveSnapshot): string { validateSave(snapshot); invariant(!snapshot.world.coldHistory && !snapshot.world.warmArchive, 'Cold history requires a hydrated portable snapshot'); return JSON.stringify(snapshot); }
export function parseSave(text: string): SaveSnapshot {
  invariant(typeof text === 'string' && text.length > 0, 'Save text is empty');
  let snapshot: unknown;
  try { snapshot = JSON.parse(text); } catch { throw new Error('Save is not valid JSON'); }
  validateSave(snapshot);
  const migrated = snapshot.world.life?.version === 1;
  migrateDevelopment(snapshot.world);
  if (migrated) validateSave(snapshot);
  return snapshot;
}
export function validateSave(value: unknown): asserts value is SaveSnapshot {
  invariant(value && typeof value === 'object' && !Array.isArray(value), 'Save root missing');
  const snapshot = value as SaveSnapshot;
  invariant(snapshot.formatVersion === SAVE_FORMAT_VERSION, `Unsupported save format ${String(snapshot.formatVersion)}; expected ${SAVE_FORMAT_VERSION}`);
  assertWorldIntegrity(snapshot.world);
  invariant(snapshot.rng && snapshot.rng.seed === snapshot.world.seed, 'Save RNG/world seeds differ');
  RandomStreams.fromSnapshot(snapshot.rng);
  invariant(snapshot.scheduler && typeof snapshot.scheduler === 'object', 'Save scheduler missing');
  tick(snapshot.scheduler.now, 'scheduler.now'); tick(snapshot.scheduler.sequence, 'scheduler.sequence');
  invariant(snapshot.scheduler.now === snapshot.world.time, 'Save world/scheduler clocks differ');
  invariant(Array.isArray(snapshot.scheduler.tasks) && Array.isArray(snapshot.scheduler.completed), 'Save scheduler task lists missing');
  const ids = new Set<string>();
  for (const task of snapshot.scheduler.tasks) {
    invariant(typeof task.id === 'string' && !!task.id && !ids.has(task.id), `Duplicate/invalid scheduled task ${task.id}`); ids.add(task.id);
    invariant(typeof task.kind === 'string' && !!task.kind, `Invalid task kind ${task.id}`);
    tick(task.dueAt, 'task.dueAt'); invariant(task.dueAt >= snapshot.scheduler.now, `Task ${task.id} is in the past`);
    tick(task.sequence, 'task.sequence'); invariant(task.sequence < snapshot.scheduler.sequence, `Task ${task.id} has invalid sequence`);
    invariant(Number.isFinite(task.priority) && Number.isFinite(task.estimatedCost) && task.estimatedCost >= 0, `Invalid task costs/priority ${task.id}`);
    invariant(Number.isSafeInteger(task.maxInterval) && task.maxInterval > 0, `Invalid task maximum interval ${task.id}`);
    invariant(Array.isArray(task.dependsOn) && task.dependsOn.every(id => typeof id === 'string'), `Invalid task dependencies ${task.id}`);
    if (task.scheduledAt !== undefined) { tick(task.scheduledAt, 'task.scheduledAt'); invariant(task.scheduledAt <= snapshot.scheduler.now, 'Task scheduling origin in future'); }
    if (task.lastRunAt !== undefined) { tick(task.lastRunAt, 'task.lastRunAt'); invariant(task.lastRunAt <= snapshot.scheduler.now, 'Task last execution in future'); }
    assertJsonValue(task.payload, `Task ${task.id} payload`);
  }
  for (const id of snapshot.scheduler.completed) invariant(typeof id === 'string', 'Invalid completed task ID');
  // The scheduler validates its own dependency graph and task normalization as well.
  WorldScheduler.fromSnapshot(snapshot.scheduler);
}
function assertJsonValue(value: unknown, label: string): void {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number') { invariant(Number.isFinite(value), `${label} contains a nonfinite number`); return; }
  invariant(typeof value === 'object' && value !== undefined, `${label} must be JSON`);
  for (const entry of Object.values(value)) assertJsonValue(entry, label);
}

export interface SaveStore {
  save(slot: string, snapshot: SaveSnapshot): Promise<void>;
  load(slot: string): Promise<SaveSnapshot | undefined>;
  delete(slot: string): Promise<void>;
}
export class MemorySaveStore implements SaveStore {
  private readonly slots = new Map<string, string>();
  async save(slot: string, snapshot: SaveSnapshot): Promise<void> { invariant(!!slot, 'Save slot must not be empty'); this.slots.set(slot, serializeSave(snapshot)); }
  async load(slot: string): Promise<SaveSnapshot | undefined> { const text = this.slots.get(slot); return text === undefined ? undefined : parseSave(text); }
  async delete(slot: string): Promise<void> { this.slots.delete(slot); }
}
