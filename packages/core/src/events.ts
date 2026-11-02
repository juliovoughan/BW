import type { WorldEventMap } from './model';

/** Synchronous FIFO bus: nested emissions run after all listeners of the current event.
 * Listener errors are isolated and retained in `errors`; a committed world cannot be rolled back by UI/debug subscribers.
 */
export class EventBus<Events extends object = WorldEventMap> {
  private readonly listeners = new Map<keyof Events, Set<(payload: never) => void>>();
  private readonly queue: { type: keyof Events; payload: Events[keyof Events] }[] = [];
  private dispatching = false;
  readonly errors: Error[] = [];
  get isDispatching(): boolean { return this.dispatching; }
  on<K extends keyof Events>(type: K, listener: (payload: Events[K]) => void): () => void {
    let set = this.listeners.get(type);
    if (!set) { set = new Set(); this.listeners.set(type, set); }
    set.add(listener as (payload: never) => void);
    return () => { set.delete(listener as (payload: never) => void); };
  }
  emit<K extends keyof Events>(type: K, payload: Events[K]): void {
    this.queue.push({ type, payload });
    if (this.dispatching) return;
    this.dispatching = true;
    let emitted = 0;
    try {
      while (this.queue.length) {
        if (++emitted > 10000) {
          this.queue.length = 0;
          this.retainError(new Error('EventBus runaway emission guard (10,000 events)'));
          break;
        }
        const entry = this.queue.shift()!;
        for (const listener of [...(this.listeners.get(entry.type) ?? [])]) {
          try { listener(entry.payload as never); }
          catch (error) { this.retainError(error instanceof Error ? error : new Error(String(error))); }
        }
      }
    } finally { this.dispatching = false; }
  }
  clear(): void { this.listeners.clear(); this.queue.length = 0; this.errors.length = 0; }
  private retainError(error: Error): void {
    this.errors.push(error);
    if (this.errors.length > 100) this.errors.shift();
  }
}
