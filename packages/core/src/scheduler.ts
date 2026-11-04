import type {
  AdvanceOptions, AdvanceResult, JsonValue, ScheduledTask, ScheduleRequest,
  SchedulerMetrics, SchedulerSnapshot, TaskHandler,
} from './contracts';

/** An explicit failure rather than an indefinitely blocked clock. */
export class SchedulerDependencyError extends Error {
  override name = 'SchedulerDependencyError';
}

export class SchedulerLoopError extends Error {
  override name = 'SchedulerLoopError';
}

interface QueueEntry { task: ScheduledTask; state: 'heap' | 'batch' | 'running' | 'done' | 'cancelled'; ready: boolean }

/** Small binary heap. Stale entries are removed lazily after replacement/cancellation. */
class Heap<T> {
  private values: T[] = [];
  constructor(private readonly compare: (a: T, b: T) => number) {}
  get size(): number { return this.values.length; }
  peek(): T | undefined { return this.values[0]; }
  push(value: T): void {
    this.values.push(value);
    let index = this.values.length - 1;
    while (index > 0) {
      const parent = (index - 1) >>> 1;
      if (this.compare(this.values[parent]!, value) <= 0) break;
      this.values[index] = this.values[parent]!;
      index = parent;
    }
    this.values[index] = value;
  }
  pop(): T | undefined {
    const first = this.values[0];
    const tail = this.values.pop();
    if (this.values.length && tail !== undefined) {
      let index = 0;
      while (true) {
        const left = index * 2 + 1;
        if (left >= this.values.length) break;
        const right = left + 1;
        const child = right < this.values.length && this.compare(this.values[right]!, this.values[left]!) < 0 ? right : left;
        if (this.compare(tail, this.values[child]!) <= 0) break;
        this.values[index] = this.values[child]!;
        index = child;
      }
      this.values[index] = tail;
    }
    return first;
  }
}

const lexical = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
const taskOrder = (a: ScheduledTask, b: ScheduledTask): number =>
  a.dueAt - b.dueAt || b.priority - a.priority || a.sequence - b.sequence || lexical(a.id, b.id);

function integer(value: number, name: string, minimum = 0): void {
  if (!Number.isSafeInteger(value) || value < minimum) throw new RangeError(`${name} must be a safe integer >= ${minimum}`);
}
function nonempty(value: string, name: string): void {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${name} must be a non-empty string`);
}
function json(value: unknown, seen = new Set<object>()): asserts value is JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number' && Number.isFinite(value)) return;
  if (typeof value !== 'object' || seen.has(value)) throw new TypeError('Task payload must be finite, acyclic JSON');
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
    throw new TypeError('Task payload must contain only JSON objects');
  }
  seen.add(value);
  for (const item of Array.isArray(value) ? value : Object.values(value)) json(item, seen);
  seen.delete(value);
}

/**
 * A single logical clock and deterministic, serializable task queue.
 *
 * Dependencies mean "this task ID has completed successfully at least once".
 * They do not create a fresh barrier for each recurrence. Within one instant,
 * ready tasks run by descending priority, insertion sequence, then ID. A blocked
 * task waits for its prerequisites; a prerequisite in the future moves its due
 * time forward (or fails if doing so violates an explicit maximum interval).
 * Missing dependencies fail at execution, allowing dependent-first registration.
 * Callbacks are deliberately absent from snapshots and must be registered again.
 */
export class WorldScheduler {
  private clock: number;
  private sequence = 0;
  private readonly active = new Map<string, QueueEntry>();
  private readonly completed = new Set<string>();
  private readonly handlers = new Map<string, TaskHandler>();
  private queue = new Heap<QueueEntry>((a, b) => taskOrder(a.task, b.task));
  private advancing = false;

  readonly metrics: SchedulerMetrics = {
    scheduled: 0, executed: 0, cancelled: 0, rescheduled: 0, maxQueue: 0, byKind: Object.create(null) as SchedulerMetrics['byKind'],
  };

  constructor(now = 0) { integer(now, 'now'); this.clock = now; }
  get now(): number { return this.clock; }
  /** Operational queue size without materializing a persistence snapshot. */
  get pendingCount(): number { return this.active.size; }
  /** Unique logical event boundaries; many tasks may share the same instant. */
  peekUpcomingTimes(limit = 3): number[] {
    integer(limit, 'upcoming time limit');
    if (!limit) return [];
    const selected: number[] = [];
    for (const entry of this.active.values()) {
      const at = entry.task.dueAt;
      let index = selected.length;
      while (index > 0 && at < selected[index - 1]!) index--;
      if (selected[index - 1] === at || index >= limit) continue;
      selected.splice(index, 0, at);
      if (selected.length > limit) selected.pop();
    }
    return selected;
  }
  /** A detached, bounded chronological view for speculative preparation. */
  peekUpcoming(limit = 3): ScheduledTask[] {
    integer(limit, 'upcoming limit');
    if (!limit) return [];
    const selected: ScheduledTask[] = [];
    for (const entry of this.active.values()) {
      const task = entry.task;
      let index = selected.length;
      while (index > 0 && taskOrder(task, selected[index - 1]!) < 0) index--;
      if (index >= limit) continue;
      selected.splice(index, 0, task);
      if (selected.length > limit) selected.pop();
    }
    return selected.map(task => structuredClone(task));
  }
  get pending(): ScheduledTask[] {
    return [...this.active.values()].map(entry => structuredClone(entry.task)).sort(taskOrder);
  }
  /** O(1) pending-task membership for engine hot paths, matching the pending snapshot. */
  hasTask(id: string): boolean { return this.active.has(id); }
  /** Detached view of one task without cloning/sorting the entire queue. */
  getTask(id: string): ScheduledTask | undefined {
    const task = this.active.get(id)?.task;
    return task ? structuredClone(task) : undefined;
  }

  register(kind: string, handler: TaskHandler): void {
    nonempty(kind, 'kind');
    if (typeof handler !== 'function') throw new TypeError('Task handler must be a function');
    this.handlers.set(kind, handler);
  }

  schedule(request: ScheduleRequest): ScheduledTask {
    return structuredClone(this.insert(request).task);
  }

  cancel(id: string): boolean {
    const entry = this.active.get(id);
    if (!entry) return false;
    entry.state = 'cancelled';
    this.active.delete(id);
    this.metrics.cancelled++;
    this.compact();
    return true;
  }

  reschedule(id: string, dueAt: number): boolean {
    const entry = this.active.get(id);
    if (!entry) return false;
    this.insert({ ...entry.task, dueAt }, entry.task.lastRunAt, entry.task.scheduledAt);
    this.metrics.rescheduled++;
    return true;
  }

  /** Bring tasks of a kind forward after a dependency event; never delays them. */
  wake(kind: string, at = this.now): number {
    integer(at, 'wake time');
    if (at < this.now) throw new RangeError('Cannot wake tasks in the past');
    let count = 0;
    for (const task of this.pending) {
      if (task.kind === kind && task.dueAt > at && this.reschedule(task.id, at)) count++;
    }
    return count;
  }

  advanceTo(target: number, options: AdvanceOptions = {}): AdvanceResult {
    integer(target, 'target');
    if (target < this.now) throw new RangeError('The logical clock cannot move backwards');
    if (this.advancing) throw new Error('Scheduler advancement is not reentrant');
    const maxTasks = options.maxTasks ?? 1_000_000;
    const maxSameTimeTasks = options.maxSameTimeTasks ?? 10_000;
    integer(maxTasks, 'maxTasks', 1);
    integer(maxSameTimeTasks, 'maxSameTimeTasks', 1);
    const from = this.now;
    let executed = 0;
    const cohort = new Set<QueueEntry>();
    const result = (reason?: string): AdvanceResult => ({ from, to: this.now, executed, interrupted: reason !== undefined, ...(reason !== undefined ? { reason } : {}) });
    this.advancing = true;
    try {
      const initialInterrupt = options.shouldInterrupt?.();
      if (initialInterrupt !== undefined) return result(initialInterrupt);
      while (true) {
        const first = this.peekLive();
        if (!first || first.task.dueAt > target) break;
        this.setTime(first.task.dueAt, options);
        let atThisTime = 0;
        const ready = new Heap<QueueEntry>((a, b) => taskOrder(a.task, b.task));
        const waiting = new Map<string, QueueEntry>();
        const dependents = new Map<string, Set<QueueEntry>>();

        const consider = (entry: QueueEntry): void => {
          if (!this.isCurrent(entry) || entry.state !== 'batch' || entry.ready) return;
          const unresolved = entry.task.dependsOn.filter(id => !this.completed.has(id));
          for (const id of unresolved) {
            if (!this.active.has(id)) throw new SchedulerDependencyError(`Task ${entry.task.id} has missing dependency ${id}`);
          }
          const dueAt = Math.max(this.now, ...unresolved.map(id => this.active.get(id)!.task.dueAt));
          if (dueAt > this.now) {
            const bound = Math.min(Number.MAX_SAFE_INTEGER, (entry.task.lastRunAt ?? entry.task.scheduledAt ?? this.now) + entry.task.maxInterval);
            if (dueAt > bound) throw new SchedulerDependencyError(`Dependency of ${entry.task.id} exceeds its maximum interval`);
            waiting.delete(entry.task.id);
            this.requeue(entry, dueAt);
            return;
          }
          if (!unresolved.length) {
            waiting.delete(entry.task.id);
            entry.ready = true;
            ready.push(entry);
          } else {
            waiting.set(entry.task.id, entry);
            for (const id of unresolved) {
              let followers = dependents.get(id);
              if (!followers) { followers = new Set(); dependents.set(id, followers); }
              followers.add(entry);
            }
          }
        };

        const ingest = (): void => {
          while (true) {
            const next = this.peekLive();
            if (!next || next.task.dueAt > this.now) break;
            this.queue.pop();
            next.state = 'batch';
            next.ready = false;
            cohort.add(next);
            consider(next);
          }
        };

        while (true) {
          ingest();
          let entry = ready.pop();
          while (entry && (!this.isCurrent(entry) || entry.state !== 'batch')) entry = ready.pop();
          if (!entry) {
            // A callback can cancel or move a dependency. Recheck only blocked
            // tasks, rather than rescanning every pending task on every update.
            for (const blocked of waiting.values()) consider(blocked);
            entry = ready.pop();
            while (entry && (!this.isCurrent(entry) || entry.state !== 'batch')) entry = ready.pop();
            if (!entry) {
              const blocked = [...waiting.values()].find(candidate => this.isCurrent(candidate) && candidate.state === 'batch');
              if (blocked) throw new SchedulerDependencyError(`Unresolvable dependencies for ${blocked.task.id} at ${this.now}`);
              break;
            }
          }
          if (executed >= maxTasks) return result('task-budget');
          if (atThisTime >= maxSameTimeTasks) throw new SchedulerLoopError(`More than ${maxSameTimeTasks} tasks at logical minute ${this.now}`);
          const beforeInterrupt = options.shouldInterrupt?.();
          if (beforeInterrupt !== undefined) return result(beforeInterrupt);
          const handler = this.handlers.get(entry.task.kind);
          if (!handler) throw new Error(`No handler registered for task kind ${entry.task.kind}`);
          this.active.delete(entry.task.id);
          entry.state = 'running';
          const started = performance.now();
          let outcome: ReturnType<TaskHandler>;
          try {
            // Callbacks receive their own payload, preventing accidental edits
            // to the serialized queue through a retained task reference.
            outcome = handler(Object.freeze(structuredClone(entry.task)));
            if (outcome?.nextAt !== undefined) {
              integer(outcome.nextAt, 'nextAt');
              if (outcome.nextAt < this.now) throw new RangeError('Task requested a nextAt in the past');
            }
            if (outcome?.interrupt !== undefined && typeof outcome.interrupt !== 'string') throw new TypeError('Interrupt reason must be a string');
          } catch (error) {
            // Keep the failed task inspectable/retryable. World transactions
            // belong to the resolver; scheduler callbacks must use that boundary.
            if (!this.active.has(entry.task.id)) {
              entry.state = 'batch';
              entry.ready = false;
              this.active.set(entry.task.id, entry);
            }
            throw error;
          }
          const elapsed = performance.now() - started;
          const cost = this.metrics.byKind[entry.task.kind] ??= { count: 0, totalMs: 0, maxMs: 0 };
          cost.count++;
          cost.totalMs += elapsed;
          cost.maxMs = Math.max(cost.maxMs, elapsed);
          this.metrics.executed++;
          executed++;
          atThisTime++;
          this.completed.add(entry.task.id);
          entry.state = 'done';
          if (outcome?.nextAt !== undefined && !this.active.has(entry.task.id)) {
            this.insert({ ...entry.task, dueAt: outcome.nextAt }, this.now);
            this.metrics.rescheduled++;
          }
          for (const follower of dependents.get(entry.task.id) ?? []) consider(follower);
          dependents.delete(entry.task.id);
          if (outcome?.interrupt !== undefined) return result(outcome.interrupt);
          const afterInterrupt = options.shouldInterrupt?.();
          if (afterInterrupt !== undefined) return result(afterInterrupt);
        }
        cohort.clear();
      }
      this.setTime(target, options);
      return result();
    } finally {
      for (const entry of cohort) {
        if (this.isCurrent(entry) && entry.state === 'batch') {
          entry.ready = false;
          entry.state = 'heap';
          this.queue.push(entry);
        }
      }
      this.advancing = false;
      this.compact();
    }
  }

  snapshot(): SchedulerSnapshot {
    return { now: this.now, sequence: this.sequence, tasks: this.pending, completed: [...this.completed].sort(lexical) };
  }

  static fromSnapshot(snapshot: SchedulerSnapshot): WorldScheduler {
    if (!snapshot || !Array.isArray(snapshot.tasks) || !Array.isArray(snapshot.completed)) throw new TypeError('Invalid scheduler snapshot');
    const scheduler = new WorldScheduler(snapshot.now);
    integer(snapshot.sequence, 'sequence');
    const sequences = new Set<number>();
    for (const id of snapshot.completed) { nonempty(id, 'completed ID'); scheduler.completed.add(id); }
    for (const task of snapshot.tasks) {
      if (scheduler.active.has(task.id)) throw new TypeError(`Duplicate pending task ${task.id}`);
      integer(task.sequence, 'task sequence');
      if (task.sequence >= snapshot.sequence) throw new RangeError('Snapshot sequence must exceed every task sequence');
      if (sequences.has(task.sequence)) throw new TypeError('Snapshot contains duplicate task insertion sequences');
      sequences.add(task.sequence);
      integer(task.maxInterval, 'maxInterval', 1);
      if (!Number.isFinite(task.priority) || !Number.isFinite(task.estimatedCost) || task.estimatedCost < 0) throw new TypeError('Invalid saved task priority or estimated cost');
      if (task.lastRunAt !== undefined) {
        integer(task.lastRunAt, 'lastRunAt');
        if (task.lastRunAt > snapshot.now) throw new RangeError('lastRunAt cannot be in the future');
      }
      if (task.scheduledAt !== undefined) {
        integer(task.scheduledAt, 'scheduledAt');
        if (task.scheduledAt > snapshot.now) throw new RangeError('scheduledAt cannot be in the future');
      }
      // Early prototype v1 snapshots did not record the initial scheduling
      // origin. Their first-run interval starts at restore time; new snapshots
      // preserve the original horizon through wake/reschedule and save/load.
      const entry = scheduler.insert(task, task.lastRunAt, task.scheduledAt ?? snapshot.now);
      if (entry.task.dueAt !== task.dueAt) throw new RangeError('Saved task exceeds its maximum interval');
      entry.task.sequence = task.sequence;
    }
    scheduler.sequence = snapshot.sequence;
    for (const entry of scheduler.active.values()) {
      for (const id of entry.task.dependsOn) {
        if (!scheduler.completed.has(id) && !scheduler.active.has(id)) throw new SchedulerDependencyError(`Saved task ${entry.task.id} has missing dependency ${id}`);
      }
    }
    // Restored insertion sequences need not follow the snapshot's temporal
    // order, so construct the heap only after all original sequences are set.
    scheduler.queue = new Heap<QueueEntry>((a, b) => taskOrder(a.task, b.task));
    for (const entry of scheduler.active.values()) scheduler.queue.push(entry);
    scheduler.metrics.scheduled = 0;
    return scheduler;
  }

  private insert(request: ScheduleRequest, lastRunAt?: number, scheduledAt = this.now): QueueEntry {
    nonempty(request.id, 'Task ID');
    nonempty(request.kind, 'Task kind');
    integer(request.dueAt, 'dueAt');
    if (request.dueAt < this.now) throw new RangeError('Cannot schedule a task in the past');
    const maxInterval = request.maxInterval ?? Number.MAX_SAFE_INTEGER;
    integer(maxInterval, 'maxInterval', 1);
    const priority = request.priority ?? 0;
    const estimatedCost = request.estimatedCost ?? 0;
    if (!Number.isFinite(priority) || !Number.isFinite(estimatedCost) || estimatedCost < 0) throw new RangeError('Priority and estimated cost must be finite; cost must be nonnegative');
    const payload = request.payload ?? null;
    json(payload);
    if (request.dependsOn !== undefined && !Array.isArray(request.dependsOn)) throw new TypeError('dependsOn must be an array');
    const dependsOn = [...new Set(request.dependsOn ?? [])];
    for (const id of dependsOn) nonempty(id, 'Dependency ID');
    if (dependsOn.includes(request.id)) throw new SchedulerDependencyError(`Task ${request.id} cannot depend on itself`);
    if (this.sequence === Number.MAX_SAFE_INTEGER) throw new RangeError('Scheduler insertion sequence exhausted');
    const task: ScheduledTask = {
      id: request.id, kind: request.kind, dueAt: Math.min(request.dueAt, Math.min(Number.MAX_SAFE_INTEGER, (lastRunAt ?? scheduledAt) + maxInterval)),
      priority, sequence: this.sequence, payload: structuredClone(payload), dependsOn, maxInterval, estimatedCost,
      scheduledAt,
      ...(lastRunAt !== undefined ? { lastRunAt } : {}),
    };
    if (task.dueAt < this.now) throw new RangeError('Task maximum interval has already elapsed');
    this.assertNoCycle(task);
    const old = this.active.get(task.id);
    if (old) old.state = 'cancelled';
    const entry: QueueEntry = { task, state: 'heap', ready: false };
    this.sequence++;
    this.active.set(task.id, entry);
    this.queue.push(entry);
    this.metrics.scheduled++;
    this.metrics.maxQueue = Math.max(this.metrics.maxQueue, this.active.size);
    this.compact();
    return entry;
  }

  private assertNoCycle(candidate: ScheduledTask): void {
    if (this.completed.has(candidate.id)) return;
    const pending = [...candidate.dependsOn];
    const visited = new Set<string>();
    // Existing graph edges are already validated, so a new cycle must reach
    // the inserted/replaced ID. Iterative traversal also supports long task
    // dependency chains without overflowing the JavaScript call stack.
    while (pending.length) {
      const id = pending.pop()!;
      if (this.completed.has(id) || visited.has(id)) continue;
      if (id === candidate.id) throw new SchedulerDependencyError(`Cyclic task dependencies involving ${id}`);
      visited.add(id);
      for (const dependency of this.active.get(id)?.task.dependsOn ?? []) pending.push(dependency);
    }
  }

  private isCurrent(entry: QueueEntry): boolean { return this.active.get(entry.task.id) === entry; }
  private peekLive(): QueueEntry | undefined {
    while (this.queue.peek()) {
      const entry = this.queue.peek()!;
      if (entry.state === 'heap' && this.isCurrent(entry)) return entry;
      this.queue.pop();
    }
    return undefined;
  }
  private requeue(entry: QueueEntry, dueAt: number): void {
    entry.task.dueAt = dueAt;
    entry.ready = false;
    entry.state = 'heap';
    this.queue.push(entry);
    this.metrics.rescheduled++;
  }
  private setTime(at: number, options: AdvanceOptions): void {
    if (at !== this.clock) { this.clock = at; options.onTime?.(at); }
  }
  private compact(): void {
    if (this.queue.size <= this.active.size * 3 + 64) return;
    this.queue = new Heap<QueueEntry>((a, b) => taskOrder(a.task, b.task));
    for (const entry of this.active.values()) if (entry.state === 'heap') this.queue.push(entry);
  }
}
