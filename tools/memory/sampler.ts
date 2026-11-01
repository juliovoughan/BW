import { PerformanceObserver, performance } from 'node:perf_hooks';
import { getHeapStatistics, getHeapSpaceStatistics } from 'node:v8';

export interface MemorySample {
  stage: string; atMs: number; heapUsed: number; heapTotal: number; rss: number; external: number; arrayBuffers: number;
  processMaxRss: number; v8UsedHeap: number; v8TotalHeap: number; v8HeapLimit: number;
}
export class MemorySampler {
  readonly samples: MemorySample[] = [];
  readonly garbageCollections: { atMs: number; durationMs: number; kind: number | null }[] = [];
  readonly stages: { name: string; startedAtMs: number; endedAtMs: number; durationMs: number }[] = [];
  private readonly origin = performance.now();
  private readonly observer: PerformanceObserver;
  private timer?: ReturnType<typeof setInterval>;
  constructor(readonly intervalMs = 20) {
    this.observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        const detail = 'detail' in entry ? entry.detail as { kind?: number } : undefined;
        this.garbageCollections.push({ atMs: entry.startTime - this.origin, durationMs: entry.duration, kind: detail?.kind ?? null });
      }
    });
    this.observer.observe({ entryTypes: ['gc'] });
  }
  sample(stage: string): MemorySample {
    const memory = process.memoryUsage(), heap = getHeapStatistics();
    const sample = { stage, atMs: performance.now() - this.origin, ...memory, processMaxRss: process.resourceUsage().maxRSS * 1024,
      v8UsedHeap: heap.used_heap_size, v8TotalHeap: heap.total_heap_size, v8HeapLimit: heap.heap_size_limit };
    this.samples.push(sample); return sample;
  }
  start(): void { if (!this.timer) this.timer = setInterval(() => this.sample('timer'), this.intervalMs); }
  async stage<T>(name: string, operation: () => T | Promise<T>): Promise<T> {
    this.sample(`before:${name}`); const startedAtMs = performance.now() - this.origin;
    const result = await operation();
    const endedAtMs = performance.now() - this.origin;
    this.stages.push({ name, startedAtMs, endedAtMs, durationMs: endedAtMs - startedAtMs });
    this.sample(`after:${name}`);
    // Synchronous simulation/JSON blocks the timer. Yield so GC observations are delivered,
    // without pretending that endpoint heap samples capture every transient allocation.
    await new Promise<void>(resolve => setImmediate(resolve));
    return result;
  }
  async stop() {
    if (this.timer) clearInterval(this.timer); this.timer = undefined;
    await new Promise<void>(resolve => setImmediate(resolve)); this.observer.disconnect();
    return {
      intervalMs: this.intervalMs, samples: this.samples, stages: this.stages, garbageCollections: this.garbageCollections,
      observedPeak: { heapUsed: Math.max(0, ...this.samples.map(s => s.heapUsed)), heapTotal: Math.max(0, ...this.samples.map(s => s.heapTotal)),
        rss: Math.max(0, ...this.samples.map(s => s.rss)), external: Math.max(0, ...this.samples.map(s => s.external)), arrayBuffers: Math.max(0, ...this.samples.map(s => s.arrayBuffers)),
        processMaxRss: process.resourceUsage().maxRSS * 1024 },
      garbageCollectionDurationMs: this.garbageCollections.reduce((n, gc) => n + gc.durationMs, 0),
      v8HeapSpacesAtEnd: getHeapSpaceStatistics(),
      limitations: ['Timer sampling cannot observe intermediate heap values inside a synchronous operation.', 'Explicit before/after samples and OS process high-water RSS complement timer samples; sampled heap peaks are lower bounds.',
        'RSS includes live data, V8 reserved pages, native allocations and fragmentation; growth alone is not proof of a leak.', 'GC durations are runtime observations, not allocation counts. Modules are imported before the first sample.'],
    };
  }
}
