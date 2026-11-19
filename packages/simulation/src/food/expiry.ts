import type { CommandProposal } from '@blackwater/core';
import type { EngineContext } from '../context';

const TASK_ID = 'food:expiry';
const TASK_KIND = 'food.expiry';
const BATCH_OWNERS = 64;

/** Only the earliest lot per inventory is indexed. Holds in transit or in an
 * interrupted action are settled when ownership can physically change. */
export class FoodExpiryEngine {
  private readonly ownerDue = new Map<string, number>();
  private readonly dueOwners = new Map<number, Set<string>>();
  private readonly totals = { runs: 0, inventoryOwners: 0, wallMs: 0 };
  private indexedDue?: number;
  private handling = false;
  private unsubscribe?: () => void;
  constructor(private readonly ctx: EngineContext) {}

  metrics() { return { ...this.totals }; }
  install(): void {
    if (this.unsubscribe) return;
    const { world, scheduler, bus } = this.ctx;
    if (!world.life?.foodShelfLife) return;
    scheduler.register(TASK_KIND, () => { this.expire(); });
    for (const owner of Object.keys(world.life.foodShelfLife.lots)) this.update(owner);
    this.sync();
    this.unsubscribe = bus.on('world.changed', event => {
      if (!event.inventoryOwners?.length) return;
      let changed = false;
      for (const id of event.inventoryOwners) changed = this.update(id) || changed;
      if (changed && !this.handling) this.sync();
    });
  }

  dispose(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.ownerDue.clear();
    this.dueOwners.clear();
    this.indexedDue = undefined;
  }

  private update(owner: string): boolean {
    const groups = this.ctx.world.life!.foodShelfLife!.lots[owner];
    let next = Infinity;
    if (groups) for (const lots of Object.values(groups)) next = Math.min(next, lots[0]![0]);
    const old = this.ownerDue.get(owner);
    if ((old ?? Infinity) === next) return false;
    if (old !== undefined) {
      const bucket = this.dueOwners.get(old)!;
      bucket.delete(owner);
      if (!bucket.size) this.dueOwners.delete(old);
    }
    if (Number.isFinite(next)) {
      this.ownerDue.set(owner, next);
      let bucket = this.dueOwners.get(next);
      if (!bucket) { bucket = new Set(); this.dueOwners.set(next, bucket); }
      bucket.add(owner);
    } else this.ownerDue.delete(owner);
    return this.indexedDue === undefined || next < this.indexedDue || !this.dueOwners.has(this.indexedDue);
  }

  private sync(): void {
    const { world, scheduler } = this.ctx;
    let next = Infinity;
    for (const tick of this.dueOwners.keys()) next = Math.min(next, tick);
    this.indexedDue = Number.isFinite(next) ? next : undefined;
    const task = scheduler.getTask(TASK_ID);
    if (this.indexedDue === undefined) { if (task) scheduler.cancel(TASK_ID); return; }
    const dueAt = Math.max(world.time, this.indexedDue);
    if (!task) scheduler.schedule({ id: TASK_ID, kind: TASK_KIND, dueAt, priority: 1000, maxInterval: 1000000 });
    else if (task.dueAt !== dueAt) scheduler.reschedule(TASK_ID, dueAt);
  }

  private expire(): void {
    const { world, resolver } = this.ctx, started = performance.now();
    const owners: string[] = [];
    for (const [due, bucket] of this.dueOwners) if (due <= world.time) owners.push(...bucket);
    owners.sort();
    this.handling = true;
    try {
      const proposals: CommandProposal[] = [];
      for (let index = 0; index < owners.length; index += BATCH_OWNERS) {
        proposals.push({ id: `food-expiry:${world.time}:${index}`, source: 'food-expiry', priority: 1000,
          commands: owners.slice(index, index + BATCH_OWNERS).map(ownerId => ({ type: 'food.expire', ownerId })) });
      }
      if (proposals.length) {
        const result = resolver.resolve(proposals);
        if (result.rejected.length) throw new Error(`Food expiry rejected: ${result.rejected[0]!.reason}`);
      }
      this.totals.runs++;
      this.totals.inventoryOwners += owners.length;
    } finally {
      this.handling = false;
      this.totals.wallMs += performance.now() - started;
    }
    this.sync();
  }
}
