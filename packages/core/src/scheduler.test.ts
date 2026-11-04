import { describe, expect, it } from 'vitest';
import { SchedulerDependencyError, SchedulerLoopError, WorldScheduler } from './scheduler';

describe('WorldScheduler', () => {
  it('exposes bounded upcoming tasks in execution order without exposing queue objects', () => {
    const scheduler = new WorldScheduler();
    scheduler.schedule({ id: 'later', kind: 'work', dueAt: 20, payload: { count: 1 } });
    scheduler.schedule({ id: 'low', kind: 'work', dueAt: 10, priority: 1 });
    scheduler.schedule({ id: 'high', kind: 'work', dueAt: 10, priority: 9 });
    scheduler.cancel('low');
    const before = scheduler.snapshot();
    expect(scheduler.pendingCount).toBe(2);
    expect(scheduler.peekUpcoming(1).map(task => task.id)).toEqual(['high']);
    expect(scheduler.peekUpcoming(3)).toEqual(scheduler.pending);
    (scheduler.peekUpcoming(3)[1]!.payload as { count: number }).count = 8;
    expect(scheduler.snapshot()).toEqual(before);
    expect(scheduler.peekUpcoming(0)).toEqual([]);
    expect(() => scheduler.peekUpcoming(-1)).toThrow();
  });
  it('finds unique event horizons even when hundreds of tasks share the first instant', () => {
    const scheduler = new WorldScheduler();
    for (let index = 0; index < 200; index++) scheduler.schedule({ id: `same:${index}`, kind: 'work', dueAt: 10 });
    scheduler.schedule({ id: 'second', kind: 'work', dueAt: 20 });
    scheduler.schedule({ id: 'third', kind: 'work', dueAt: 30 });
    expect(scheduler.peekUpcomingTimes()).toEqual([10, 20, 30]);
    const detached = scheduler.peekUpcomingTimes(2); detached[0] = 99;
    expect(scheduler.peekUpcomingTimes(2)).toEqual([10, 20]);
    expect(scheduler.peekUpcomingTimes(0)).toEqual([]);
    scheduler.cancel('second');
    expect(scheduler.peekUpcomingTimes()).toEqual([10, 30]);
  });
  it('looks up task identity across replacement, execution and restoration without exposing mutable state', () => {
    const scheduler = new WorldScheduler();
    scheduler.schedule({ id: 'task', kind: 'test', dueAt: 5, payload: { value: 1 } });
    expect(scheduler.hasTask('unknown')).toBe(false);
    expect(scheduler.getTask('unknown')).toBeUndefined();
    const detached = scheduler.getTask('task')!;
    detached.dueAt = 99; (detached.payload as { value: number }).value = 99;
    expect(scheduler.getTask('task')).toMatchObject({ dueAt: 5, payload: { value: 1 } });
    scheduler.reschedule('task', 10);
    const restored = WorldScheduler.fromSnapshot(scheduler.snapshot());
    expect(restored.getTask('task')).toMatchObject({ dueAt: 10, payload: { value: 1 } });
    restored.register('test', task => { expect(restored.hasTask(task.id)).toBe(false); });
    restored.advanceTo(10);
    expect(restored.hasTask('task')).toBe(false);
    expect(restored.getTask('task')).toBeUndefined();
    scheduler.cancel('task');
    expect(scheduler.hasTask('task')).toBe(false);
  });

  it('orders temporal tasks by ready priority and stable insertion sequence', () => {
    const scheduler = new WorldScheduler();
    const order: string[] = [];
    scheduler.register('task', task => { order.push(`${scheduler.now}:${task.id}`); });
    scheduler.schedule({ id: 'late', kind: 'task', dueAt: 20, priority: 99 });
    scheduler.schedule({ id: 'a', kind: 'task', dueAt: 10 });
    scheduler.schedule({ id: 'b', kind: 'task', dueAt: 10 });
    scheduler.schedule({ id: 'urgent', kind: 'task', dueAt: 10, priority: 3 });
    const changes: number[] = [];
    expect(scheduler.advanceTo(30, { onTime: at => { changes.push(at); } })).toEqual({ from: 0, to: 30, executed: 4, interrupted: false });
    expect(order).toEqual(['10:urgent', '10:a', '10:b', '20:late']);
    expect(changes).toEqual([10, 20, 30]);
    expect(scheduler.pending).toEqual([]);
  });

  it('runs highest priority ready tasks before blocked dependents', () => {
    const scheduler = new WorldScheduler();
    const order: string[] = [];
    scheduler.register('task', task => { order.push(task.id); });
    scheduler.schedule({ id: 'dependent', kind: 'task', dueAt: 5, priority: 99, dependsOn: ['prerequisite'] });
    scheduler.schedule({ id: 'prerequisite', kind: 'task', dueAt: 5, priority: 1 });
    scheduler.schedule({ id: 'independent', kind: 'task', dueAt: 5, priority: 2 });
    scheduler.advanceTo(5);
    expect(order).toEqual(['independent', 'prerequisite', 'dependent']);
  });

  it('waits for future dependencies while retaining fast-forward boundaries', () => {
    const scheduler = new WorldScheduler();
    const order: string[] = [];
    scheduler.register('task', task => { order.push(`${scheduler.now}:${task.id}`); });
    scheduler.schedule({ id: 'dependent', kind: 'task', dueAt: 1, dependsOn: ['prerequisite'] });
    scheduler.schedule({ id: 'prerequisite', kind: 'task', dueAt: 20 });
    scheduler.advanceTo(10);
    expect(order).toEqual([]);
    expect(scheduler.pending.map(task => task.dueAt)).toEqual([20, 20]);
    scheduler.advanceTo(25);
    expect(order).toEqual(['20:prerequisite', '20:dependent']);
  });

  it('treats dependency completion as an at-least-once barrier for repeated tasks', () => {
    const scheduler = new WorldScheduler();
    const order: string[] = [];
    scheduler.register('task', task => {
      order.push(`${scheduler.now}:${task.id}`);
      if (task.id === 'dependent' && scheduler.now < 4) return { nextAt: scheduler.now + 1 };
      return undefined;
    });
    scheduler.schedule({ id: 'dependent', kind: 'task', dueAt: 1, dependsOn: ['prerequisite'] });
    scheduler.schedule({ id: 'prerequisite', kind: 'task', dueAt: 1 });
    scheduler.advanceTo(5);
    expect(order).toEqual(['1:prerequisite', '1:dependent', '2:dependent', '3:dependent', '4:dependent']);
  });

  it('detects missing, self, and cyclic dependencies without deleting queued work', () => {
    const scheduler = new WorldScheduler();
    scheduler.register('task', () => undefined);
    expect(() => scheduler.schedule({ id: 'self', kind: 'task', dueAt: 0, dependsOn: ['self'] })).toThrow(SchedulerDependencyError);
    scheduler.schedule({ id: 'a', kind: 'task', dueAt: 5, dependsOn: ['b'] });
    expect(() => scheduler.schedule({ id: 'b', kind: 'task', dueAt: 5, dependsOn: ['a'] })).toThrow(/Cyclic/);
    expect(() => scheduler.advanceTo(10)).toThrow(/missing dependency b/);
    expect(scheduler.now).toBe(5);
    expect(scheduler.pending.map(task => task.id)).toEqual(['a']);
    scheduler.schedule({ id: 'b', kind: 'task', dueAt: 5 });
    expect(scheduler.advanceTo(10).executed).toBe(2);
  });

  it('replaces, cancels, and reschedules by ID without executing stale heap entries', () => {
    const scheduler = new WorldScheduler();
    const order: string[] = [];
    scheduler.register('task', task => { order.push(`${scheduler.now}:${task.id}`); });
    scheduler.schedule({ id: 'replace', kind: 'task', dueAt: 1 });
    scheduler.schedule({ id: 'replace', kind: 'task', dueAt: 9 });
    scheduler.schedule({ id: 'cancel', kind: 'task', dueAt: 2 });
    expect(scheduler.cancel('cancel')).toBe(true);
    expect(scheduler.cancel('cancel')).toBe(false);
    scheduler.schedule({ id: 'reschedule', kind: 'task', dueAt: 3 });
    expect(scheduler.reschedule('reschedule', 7)).toBe(true);
    expect(scheduler.reschedule('unknown', 2)).toBe(false);
    scheduler.advanceTo(10);
    expect(order).toEqual(['7:reschedule', '9:replace']);
    expect(scheduler.metrics.cancelled).toBe(1);
  });

  it('rebuilds lazy heaps after many replacements without changing execution', () => {
    const scheduler = new WorldScheduler();
    let count = 0;
    scheduler.register('task', () => { count++; });
    for (let index = 0; index < 300; index++) scheduler.schedule({ id: 'same', kind: 'task', dueAt: index });
    scheduler.advanceTo(400);
    expect(count).toBe(1);
    expect(scheduler.metrics.executed).toBe(1);
  });

  it('brings only matching future tasks forward after an external event', () => {
    const scheduler = new WorldScheduler(10);
    const order: string[] = [];
    scheduler.register('weather', task => { order.push(`${scheduler.now}:${task.id}`); });
    scheduler.register('population', task => { order.push(`${scheduler.now}:${task.id}`); });
    scheduler.schedule({ id: 'coast', kind: 'weather', dueAt: 100 });
    scheduler.schedule({ id: 'forest', kind: 'weather', dueAt: 20 });
    scheduler.schedule({ id: 'people', kind: 'population', dueAt: 80 });
    expect(scheduler.wake('weather', 30)).toBe(1);
    expect(scheduler.wake('weather')).toBe(2);
    scheduler.advanceTo(100);
    expect(order).toEqual(['10:forest', '10:coast', '80:people']);
  });

  it('lets engines request adaptive intervals within precision bounds', () => {
    const scheduler = new WorldScheduler(10);
    const times: number[] = [];
    scheduler.register('weather', () => {
      times.push(scheduler.now);
      return { nextAt: scheduler.now + (times.length === 1 ? 8 : 100) };
    });
    expect(scheduler.schedule({ id: 'coast', kind: 'weather', dueAt: 200, maxInterval: 30 }).dueAt).toBe(40);
    scheduler.advanceTo(80);
    expect(times).toEqual([40, 48, 78]);
    expect(scheduler.pending[0]?.dueAt).toBe(108);
    expect(scheduler.pending[0]?.lastRunAt).toBe(78);
  });

  it('fails explicitly if a future prerequisite would break an execution bound', () => {
    const scheduler = new WorldScheduler();
    scheduler.register('task', () => undefined);
    scheduler.schedule({ id: 'a', kind: 'task', dueAt: 1, maxInterval: 3, dependsOn: ['b'] });
    scheduler.schedule({ id: 'b', kind: 'task', dueAt: 20 });
    expect(() => scheduler.advanceTo(30)).toThrow(/maximum interval/);
    expect(scheduler.pending).toHaveLength(2);
  });

  it('does not renew the first maximum interval when waiting for dependencies', () => {
    const scheduler = new WorldScheduler(50);
    scheduler.register('task', () => undefined);
    scheduler.schedule({ id: 'a', kind: 'task', dueAt: 60, maxInterval: 10, dependsOn: ['b'] });
    scheduler.schedule({ id: 'b', kind: 'task', dueAt: 69 });
    expect(() => scheduler.advanceTo(100)).toThrow(/maximum interval/);
    expect(scheduler.now).toBe(60);
    expect(scheduler.pending.find(task => task.id === 'a')).toMatchObject({ dueAt: 60, scheduledAt: 50 });
    scheduler.reschedule('b', 60);
    expect(scheduler.advanceTo(100).executed).toBe(2);
  });

  it('preserves the first-run horizon through dependency deferral and JSON restore', () => {
    const scheduler = new WorldScheduler(50);
    scheduler.register('task', () => undefined);
    scheduler.schedule({ id: 'a', kind: 'task', dueAt: 55, maxInterval: 20, dependsOn: ['b'] });
    scheduler.schedule({ id: 'b', kind: 'task', dueAt: 65 });
    scheduler.advanceTo(55);
    const loaded = WorldScheduler.fromSnapshot(JSON.parse(JSON.stringify(scheduler.snapshot())));
    loaded.register('task', () => undefined);
    expect(loaded.pending.find(task => task.id === 'a')).toMatchObject({ dueAt: 65, scheduledAt: 50 });
    loaded.reschedule('b', 71);
    expect(() => loaded.advanceTo(100)).toThrow(/maximum interval/);
    scheduler.advanceTo(100);
    expect(scheduler.metrics.executed).toBe(2);
  });

  it('keeps the original initial horizon when tasks are woken or rescheduled', () => {
    const scheduler = new WorldScheduler(50);
    scheduler.schedule({ id: 'a', kind: 'task', dueAt: 60, maxInterval: 20 });
    scheduler.advanceTo(55);
    scheduler.reschedule('a', 100);
    expect(scheduler.pending[0]).toMatchObject({ dueAt: 70, scheduledAt: 50 });
    scheduler.wake('task');
    expect(scheduler.pending[0]).toMatchObject({ dueAt: 55, scheduledAt: 50 });
  });

  it('preserves exact deterministic task state through JSON save and load', () => {
    const scheduler = new WorldScheduler();
    const first: string[] = [];
    scheduler.register('task', task => {
      first.push(`${scheduler.now}:${task.id}`);
      return { nextAt: scheduler.now + 7 };
    });
    scheduler.schedule({ id: 'a', kind: 'task', dueAt: 2, payload: { citizen: 'npc:1', nested: [true, 2] } });
    scheduler.schedule({ id: 'b', kind: 'task', dueAt: 3, priority: 2 });
    scheduler.schedule({ id: 'c', kind: 'task', dueAt: 2, priority: 1 });
    scheduler.advanceTo(20);
    const snapshot = JSON.parse(JSON.stringify(scheduler.snapshot()));
    const loaded = WorldScheduler.fromSnapshot(snapshot);
    expect(loaded.snapshot()).toEqual(snapshot);
    const second: string[] = [];
    loaded.register('task', task => { second.push(`${loaded.now}:${task.id}`); return { nextAt: loaded.now + 7 }; });
    first.length = 0;
    scheduler.advanceTo(100);
    loaded.advanceTo(100);
    expect(second).toEqual(first);
    expect(loaded.snapshot()).toEqual(scheduler.snapshot());
  });

  it('serializes completed barriers after a dependency has left the queue', () => {
    const scheduler = new WorldScheduler();
    scheduler.register('task', () => undefined);
    scheduler.schedule({ id: 'a', kind: 'task', dueAt: 1 });
    scheduler.advanceTo(1);
    const loaded = WorldScheduler.fromSnapshot(JSON.parse(JSON.stringify(scheduler.snapshot())));
    loaded.register('task', () => undefined);
    loaded.schedule({ id: 'b', kind: 'task', dueAt: 2, dependsOn: ['a'] });
    expect(loaded.advanceTo(2).executed).toBe(1);
  });

  it('rejects missing dependencies in saved queues after all tasks are restored', () => {
    const scheduler = new WorldScheduler();
    scheduler.schedule({ id: 'dependent', kind: 'task', dueAt: 5, dependsOn: ['missing'] });
    expect(() => WorldScheduler.fromSnapshot(scheduler.snapshot())).toThrow(/missing dependency missing/);
    scheduler.schedule({ id: 'missing', kind: 'task', dueAt: 5 });
    expect(WorldScheduler.fromSnapshot(scheduler.snapshot()).snapshot()).toEqual(scheduler.snapshot());
  });

  it('executes long dependency chains without recursive stack growth', () => {
    const scheduler = new WorldScheduler();
    const order: string[] = [];
    scheduler.register('task', task => { order.push(task.id); });
    const length = 2_000;
    for (let index = 0; index < length; index++) {
      scheduler.schedule({ id: `chain:${index}`, kind: 'task', dueAt: 5, dependsOn: index + 1 < length ? [`chain:${index + 1}`] : [] });
    }
    expect(() => scheduler.schedule({ id: `chain:${length - 1}`, kind: 'task', dueAt: 5, dependsOn: ['chain:0'] })).toThrow(SchedulerDependencyError);
    expect(scheduler.advanceTo(5).executed).toBe(length);
    expect(order[0]).toBe(`chain:${length - 1}`);
    expect(order[length - 1]).toBe('chain:0');
  });

  it('stops a long advance at an important event and retains same-time work', () => {
    const scheduler = new WorldScheduler();
    const order: string[] = [];
    scheduler.register('task', task => {
      order.push(task.id);
      if (task.id === 'storm') return { nextAt: 40, interrupt: 'coastal storm' };
      return undefined;
    });
    scheduler.schedule({ id: 'storm', kind: 'task', dueAt: 10, priority: 9 });
    scheduler.schedule({ id: 'citizen', kind: 'task', dueAt: 10 });
    expect(scheduler.advanceTo(100)).toEqual({ from: 0, to: 10, executed: 1, interrupted: true, reason: 'coastal storm' });
    expect(scheduler.pending.map(task => task.id)).toEqual(['citizen', 'storm']);
    scheduler.cancel('storm');
    scheduler.advanceTo(100);
    expect(order).toEqual(['storm', 'citizen']);
  });

  it('supports event-bus interruption before and after task execution', () => {
    const scheduler = new WorldScheduler();
    let reason: string | undefined = 'already interrupted';
    scheduler.register('task', () => { reason = 'new event'; });
    scheduler.schedule({ id: 'event', kind: 'task', dueAt: 10 });
    expect(scheduler.advanceTo(100, { shouldInterrupt: () => reason }).to).toBe(0);
    expect(scheduler.pending).toHaveLength(1);
    reason = undefined;
    expect(scheduler.advanceTo(100, { shouldInterrupt: () => reason })).toMatchObject({ to: 10, executed: 1, reason: 'new event' });
  });

  it('guards same-time recurrence without discarding the looping task', () => {
    const scheduler = new WorldScheduler();
    scheduler.register('loop', () => ({ nextAt: scheduler.now }));
    scheduler.schedule({ id: 'loop', kind: 'loop', dueAt: 1 });
    expect(() => scheduler.advanceTo(10, { maxSameTimeTasks: 3 })).toThrow(SchedulerLoopError);
    expect(scheduler.metrics.executed).toBe(3);
    expect(scheduler.now).toBe(1);
    expect(scheduler.pending).toHaveLength(1);
    scheduler.register('loop', () => undefined);
    expect(scheduler.advanceTo(10).executed).toBe(1);
  });

  it('yields at a task budget with all remaining tasks recoverable', () => {
    const scheduler = new WorldScheduler();
    const order: string[] = [];
    scheduler.register('task', task => { order.push(task.id); });
    for (let index = 0; index < 5; index++) scheduler.schedule({ id: `task:${index}`, kind: 'task', dueAt: 5 });
    expect(scheduler.advanceTo(20, { maxTasks: 2 })).toMatchObject({ to: 5, executed: 2, reason: 'task-budget' });
    expect(scheduler.pending).toHaveLength(3);
    expect(scheduler.advanceTo(20).executed).toBe(3);
    expect(order).toEqual(['task:0', 'task:1', 'task:2', 'task:3', 'task:4']);
  });

  it('handles task mutation from callbacks without stale execution or lost replacement', () => {
    const scheduler = new WorldScheduler();
    const order: string[] = [];
    scheduler.register('task', task => {
      order.push(`${scheduler.now}:${task.id}`);
      if (task.id === 'a') {
        scheduler.cancel('b');
        scheduler.reschedule('c', 20);
        scheduler.schedule({ id: 'a', kind: 'other', dueAt: 30 });
        scheduler.schedule({ id: 'new', kind: 'other', dueAt: scheduler.now, priority: 9 });
        return { nextAt: 40 };
      }
      return undefined;
    });
    scheduler.register('other', task => { order.push(`${scheduler.now}:${task.id}`); });
    scheduler.schedule({ id: 'a', kind: 'task', dueAt: 5, priority: 2 });
    scheduler.schedule({ id: 'b', kind: 'task', dueAt: 5 });
    scheduler.schedule({ id: 'c', kind: 'task', dueAt: 5 });
    scheduler.advanceTo(50);
    expect(order).toEqual(['5:a', '5:new', '20:c', '30:a']);
  });

  it('requeues a failed callback and stops before running other same-time tasks', () => {
    const scheduler = new WorldScheduler();
    scheduler.register('task', () => { throw new Error('engine failure'); });
    scheduler.schedule({ id: 'a', kind: 'task', dueAt: 5 });
    scheduler.schedule({ id: 'b', kind: 'task', dueAt: 5 });
    expect(() => scheduler.advanceTo(20)).toThrow('engine failure');
    expect(scheduler.pending.map(task => task.id)).toEqual(['a', 'b']);
    expect(scheduler.metrics.executed).toBe(0);
    scheduler.register('task', () => undefined);
    expect(scheduler.advanceTo(20).executed).toBe(2);
  });

  it('reports missing handlers, prohibits reentrant advancement, and retains tasks', () => {
    const scheduler = new WorldScheduler();
    scheduler.schedule({ id: 'a', kind: 'task', dueAt: 5 });
    expect(() => scheduler.advanceTo(10)).toThrow(/No handler/);
    expect(scheduler.pending).toHaveLength(1);
    scheduler.register('task', () => { scheduler.advanceTo(10); });
    expect(() => scheduler.advanceTo(10)).toThrow(/not reentrant/);
    expect(scheduler.pending).toHaveLength(1);
  });

  it('rejects invalid logical times, intervals, payloads, and handler next times', () => {
    expect(() => new WorldScheduler(-1)).toThrow(RangeError);
    const scheduler = new WorldScheduler(10);
    for (const dueAt of [NaN, Infinity, 1.5, 9, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => scheduler.schedule({ id: 'a', kind: 'task', dueAt })).toThrow(RangeError);
    }
    expect(() => scheduler.advanceTo(9)).toThrow(RangeError);
    expect(() => scheduler.schedule({ id: 'a', kind: 'task', dueAt: 10, maxInterval: 0 })).toThrow(RangeError);
    expect(() => scheduler.schedule({ id: 'a', kind: 'task', dueAt: 10, estimatedCost: NaN })).toThrow(RangeError);
    expect(() => scheduler.schedule({ id: 'a', kind: 'task', dueAt: 10, payload: { bad: Infinity } })).toThrow(TypeError);
    expect(() => scheduler.schedule({ id: 'a', kind: 'task', dueAt: 10, payload: new Date() as never })).toThrow(TypeError);
    scheduler.register('task', () => ({ nextAt: 9 }));
    scheduler.schedule({ id: 'a', kind: 'task', dueAt: 10 });
    expect(() => scheduler.advanceTo(20)).toThrow(/in the past/);
    expect(scheduler.pending).toHaveLength(1);
  });

  it('rejects malformed snapshots rather than duplicating or silently losing tasks', () => {
    const scheduler = new WorldScheduler(10);
    scheduler.schedule({ id: 'a', kind: 'task', dueAt: 20 });
    const snapshot = scheduler.snapshot();
    expect(() => WorldScheduler.fromSnapshot({ ...snapshot, tasks: [...snapshot.tasks, ...snapshot.tasks] })).toThrow(/Duplicate/);
    expect(() => WorldScheduler.fromSnapshot({ ...snapshot, sequence: 0 })).toThrow(/sequence/);
    expect(() => WorldScheduler.fromSnapshot({ ...snapshot, now: 30 })).toThrow(/past/);
    expect(() => WorldScheduler.fromSnapshot({ ...snapshot, tasks: [{ ...snapshot.tasks[0]!, lastRunAt: 50 }] })).toThrow(/future/);
    expect(() => WorldScheduler.fromSnapshot({ ...snapshot, tasks: [{ ...snapshot.tasks[0]!, lastRunAt: 0, maxInterval: 1 }] })).toThrow(/interval/);
    expect(() => WorldScheduler.fromSnapshot({ ...snapshot, tasks: [{ ...snapshot.tasks[0]!, maxInterval: 1 }] })).toThrow(/interval/);
  });

  it('detaches returned tasks, callback payloads and snapshots from internal state', () => {
    const scheduler = new WorldScheduler();
    const payload = { value: 1 };
    const scheduled = scheduler.schedule({ id: 'a', kind: 'task', dueAt: 5, payload });
    payload.value = 2;
    (scheduled.payload as { value: number }).value = 3;
    scheduler.pending[0]!.dueAt = 500;
    scheduler.snapshot().tasks[0]!.dependsOn.push('missing');
    expect(scheduler.pending[0]).toMatchObject({ dueAt: 5, payload: { value: 1 }, dependsOn: [] });
    scheduler.register('task', task => {
      (task.payload as { value: number }).value = 9;
      return { nextAt: 10, interrupt: 'inspect' };
    });
    scheduler.advanceTo(20);
    expect(scheduler.pending[0]?.payload).toEqual({ value: 1 });
  });

  it('collects costs by engine without putting wall-clock data in deterministic snapshots', () => {
    const scheduler = new WorldScheduler();
    scheduler.register('__proto__', () => undefined);
    scheduler.schedule({ id: 'a', kind: '__proto__', dueAt: 1, estimatedCost: 0.4 });
    scheduler.advanceTo(1);
    expect(scheduler.metrics.byKind.__proto__?.count).toBe(1);
    expect(scheduler.metrics.byKind.__proto__?.totalMs).toBeGreaterThanOrEqual(0);
    expect(scheduler.metrics.maxQueue).toBe(1);
    expect(scheduler.snapshot()).not.toHaveProperty('metrics');
  });
});
