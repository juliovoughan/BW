import { CARE, openInjury, type Injury, type WorldState } from '@blackwater/core';
import type { EngineContext } from '../context';
import type { ServiceResult } from '../services';

const TASK_ID = 'care:recover';
const TASK_KIND = 'care.recover';
export interface CareResult { ok: boolean; reason?: string; injuryId?: string; bookingId?: string }

/** The next multiple of the settlement grid strictly after `time`. */
const nextTick = (time: number): number => (Math.floor(time / CARE.tickMinutes) + 1) * CARE.tickMinutes;

/**
 * Runtime adapter for injuries and clinic care. Every state change is a resolver proposal. One derived scheduler
 * task settles all open injuries on a fixed logical grid and exists only while an injury is open; on restore it
 * is rebuilt from the saved injuries, and a redelivered tick finds them already settled and credits nothing.
 */
export class CareEngine {
  constructor(private readonly ctx: EngineContext, private readonly book: (request: { customerId: string; workerId?: string }) => ServiceResult) {}

  install(): void {
    const { world, scheduler } = this.ctx;
    if (!world.care) return;
    scheduler.register(TASK_KIND, () => this.settle());
    this.ensureTask();
  }
  dispose(): void { /* nothing is subscribed: the scheduler task is derived from the world */ }

  injury(actorId: string): Injury | undefined { const i = openInjury(this.ctx.world, actorId); return i && structuredClone(i); }

  /** Injures a living urban resident (a simple, persistent injury; severity 1..3). */
  injure(actorId: string, severity: 1 | 2 | 3 = 1): CareResult {
    const { world, resolver } = this.ctx;
    const before = world.nextId;
    const resolution = resolver.resolve([{ id: `care-injure:${world.time}:${world.revision}:${actorId}`, source: 'care', priority: 45,
      commands: [{ type: 'care.injure', actorId, severity }] }]);
    if (resolution.rejected.length) return { ok: false, reason: resolution.rejected[0]!.reason };
    this.ensureTask();
    return { ok: true, injuryId: `injury:${before}` };
  }

  /**
   * Books the 15.4 clinic service for an injured, still untreated actor. The booking is the real service booking
   * (place, eligible available worker, time, charge on completion); this adds no reservation or price of its own.
   */
  requestCare(actorId: string, workerId?: string): CareResult {
    const { world } = this.ctx, injury = openInjury(world, actorId);
    if (!injury) return { ok: false, reason: 'The actor has no open injury.' };
    if (injury.treatedAt !== undefined) return { ok: false, reason: 'The injury was already treated.' };
    if (!this.clinicServiceId(world)) return { ok: false, reason: 'There is no clinic service.' };
    const booked = this.book({ customerId: actorId, ...(workerId ? { workerId } : {}) });
    return { ok: booked.ok, injuryId: injury.id, ...(booked.reason ? { reason: booked.reason } : {}), ...(booked.bookingId ? { bookingId: booked.bookingId } : {}) };
  }

  private clinicServiceId(world: WorldState): string | undefined {
    return Object.values(world.services?.definitions ?? {}).find(d => world.buildings[d.buildingId]?.kind === 'clinic')?.id;
  }
  private ensureTask(): void {
    const { world, scheduler } = this.ctx;
    if (!world.care || scheduler.hasTask(TASK_ID) || !Object.values(world.care.injuries).some(i => i.status === 'open')) return;
    scheduler.schedule({ id: TASK_ID, kind: TASK_KIND, dueAt: nextTick(world.time), priority: 64, maxInterval: Number.MAX_SAFE_INTEGER, estimatedCost: 0.1 });
  }
  private settle(): { nextAt: number } | undefined {
    const { world, resolver } = this.ctx;
    const open = Object.values(world.care?.injuries ?? {}).filter(i => i.status === 'open').map(i => i.id).sort();
    if (!open.length) return undefined;
    const resolution = resolver.resolve([{ id: `care-settle:${world.time}:${world.revision}`, source: 'care', priority: 45,
      commands: open.map(injuryId => ({ type: 'care.settle' as const, injuryId })) }]);
    if (resolution.rejected.length) throw new Error(`Care settlement rejected: ${resolution.rejected[0]!.reason}`);
    return Object.values(world.care!.injuries).some(i => i.status === 'open') ? { nextAt: nextTick(world.time) } : undefined;
  }
}
