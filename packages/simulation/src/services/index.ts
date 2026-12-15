import { isOpenBooking, serviceTaskId, type ServiceBooking, type ServiceDefinition, type WorldCommand, type WorldState } from '@blackwater/core';
import type { EngineContext } from '../context';

const TASK_KIND = 'services.due';
const byId = <T extends { id: string }>(a: T, b: T): number => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

export interface ServiceOptions {
  /** Defaults to the public space of the first clinic with spaces, else of the first shop with spaces (ID order). */
  spaceId?: string;
  priceCents?: number;
  durationMinutes?: number;
  graceMinutes?: number;
}
export interface ServiceRequest { customerId: string; workerId?: string; serviceId?: string; scheduledAt?: number }
export interface ServiceResult { ok: boolean; reason?: string; bookingId?: string }

/** One simple, data-driven service over an existing logical space (a clinic attendance when a clinic has spaces). */
export function defaultServiceDefinitions(world: WorldState, options: ServiceOptions = {}): ServiceDefinition[] {
  const spaces = Object.values(world.spaces?.spaces ?? {}).sort(byId);
  const clinic = spaces.find(s => s.access.includes('public') && world.buildings[s.buildingId]?.kind === 'clinic');
  const shop = spaces.find(s => s.access.includes('public') && world.buildings[s.buildingId]?.kind === 'shop');
  const space = options.spaceId ? world.spaces?.spaces[options.spaceId] : clinic ?? shop;
  if (!space) throw new Error('Services need an existing logical space.');
  const building = world.buildings[space.buildingId]!;
  return [{ id: 'atendimento', buildingId: building.id, spaceId: space.id, name: building.kind === 'clinic' ? 'Atendimento clínico' : 'Atendimento ao público',
    priceCents: options.priceCents ?? 800, durationMinutes: options.durationMinutes ?? 30, graceMinutes: options.graceMinutes ?? 15 }];
}

/**
 * Runtime adapter for timed services. Every state change is a resolver proposal; the scheduler task per open
 * booking (`service:<id>`) only starts it when due and completes it at its logical end. The task is derived:
 * on restore it is rebuilt from the booking, and a redelivered task finds a terminal booking and does nothing.
 */
export class ServiceEngine {
  private readonly off: (() => void)[] = [];
  constructor(private readonly ctx: EngineContext) {}

  install(): void {
    const { world, scheduler, bus } = this.ctx;
    if (!world.services || this.off.length) return;
    scheduler.register(TASK_KIND, task => {
      if (typeof task.payload !== 'string') throw new Error('Invalid service task.');
      return this.due(task.payload);
    });
    for (const booking of Object.values(world.services.bookings).sort(byId)) if (isOpenBooking(booking)) this.schedule(booking);
    // A death frees the slot at once; any other loss of presence is detected when the service is due.
    this.off.push(bus.on('citizen.died', event => {
      for (const booking of Object.values(world.services!.bookings).sort(byId)) {
        if (isOpenBooking(booking) && (booking.customerId === event.citizenId || booking.workerId === event.citizenId)) this.close(booking, 'interrupted');
      }
    }));
  }
  dispose(): void { for (const off of this.off.splice(0)) off(); }

  booking(id: string): ServiceBooking | undefined { const b = this.ctx.world.services?.bookings; return b && Object.hasOwn(b, id) ? structuredClone(b[id]!) : undefined; }

  /** Reserves a worker slot and a seat. Without `workerId`, the first employee (ID order) that the rules accept is used. */
  book(request: ServiceRequest): ServiceResult {
    const { world } = this.ctx, state = world.services;
    if (!state) return { ok: false, reason: 'Services are not enabled.' };
    const definition = request.serviceId ? state.definitions[request.serviceId] : Object.values(state.definitions).sort(byId)[0];
    if (!definition) return { ok: false, reason: 'Unknown service.' };
    const workers = request.workerId ? [request.workerId] : [...(world.buildings[definition.buildingId]?.employees ?? [])].sort();
    let reason = 'No eligible worker.';
    for (const workerId of workers) {
      const scheduledAt = request.scheduledAt ?? world.time;
      const id = `service-book:${world.time}:${world.revision}:${request.customerId}:${workerId}`;
      const before = world.nextId;
      const resolution = this.ctx.resolver.resolve([{ id, source: 'services', priority: 45,
        commands: [{ type: 'service.book', serviceId: definition.id, customerId: request.customerId, workerId, scheduledAt }] }]);
      if (resolution.rejected.length) { reason = resolution.rejected[0]!.reason; continue; }
      const bookingId = `service-booking:${before}`;
      const booking = state.bookings[bookingId]!;
      this.schedule(booking);
      return { ok: true, bookingId };
    }
    return { ok: false, reason };
  }

  /** Starts a due booking now; the same attempt the scheduler makes at its time. */
  start(bookingId: string): ServiceResult {
    const { world } = this.ctx, booking = world.services?.bookings[bookingId];
    if (!booking) return { ok: false, reason: 'Unknown service booking.' };
    // The draft itself parks the participants and records what it wrote, so starting and cancelling stay symmetric and atomic.
    const commands: WorldCommand[] = [{ type: 'service.start', bookingId }];
    const resolution = this.ctx.resolver.resolve([{ id: `service-start:${world.time}:${world.revision}:${bookingId}`, source: 'services', priority: 45, commands }]);
    if (resolution.rejected.length) return { ok: false, reason: resolution.rejected[0]!.reason, bookingId };
    this.schedule(world.services!.bookings[bookingId]!);
    return { ok: true, bookingId };
  }

  /** Cancels a booked or active service without charging; frees the worker, the seat and the parked participants. */
  cancel(bookingId: string, reason: 'customer' | 'worker' = 'customer'): ServiceResult {
    const booking = this.ctx.world.services?.bookings[bookingId];
    if (!booking) return { ok: false, reason: 'Unknown service booking.' };
    return this.close(booking, reason);
  }

  private close(booking: ServiceBooking, reason: 'customer' | 'worker' | 'interrupted' | 'no-show' | 'funds'): ServiceResult {
    const { world, resolver, scheduler } = this.ctx;
    const resolution = resolver.resolve([{ id: `service-cancel:${world.time}:${world.revision}:${booking.id}`, source: 'services', priority: 45,
      commands: [{ type: 'service.cancel', bookingId: booking.id, reason }] }]);
    if (resolution.rejected.length) return { ok: false, reason: resolution.rejected[0]!.reason, bookingId: booking.id };
    scheduler.cancel(serviceTaskId(booking.id));
    return { ok: true, bookingId: booking.id };
  }

  private schedule(booking: ServiceBooking): void {
    const { scheduler, world } = this.ctx, id = serviceTaskId(booking.id);
    const dueAt = Math.max(world.time, booking.status === 'active' ? booking.endsAt! : booking.scheduledAt);
    const existing = scheduler.getTask(id);
    // A restored task is already correct: leaving it untouched keeps the saved bytes (and sequence) stable.
    if (existing) { if (existing.dueAt !== dueAt) scheduler.reschedule(id, dueAt); return; }
    scheduler.schedule({ id, kind: TASK_KIND, dueAt, priority: 65, payload: booking.id, maxInterval: Number.MAX_SAFE_INTEGER, estimatedCost: 0.1 });
  }

  private due(bookingId: string): { nextAt: number } | undefined {
    const { world } = this.ctx, booking = world.services?.bookings[bookingId];
    if (!booking || !isOpenBooking(booking)) return undefined; // redelivery after a terminal state: no second effect
    if (booking.status === 'booked') {
      if (world.time < booking.scheduledAt) return { nextAt: booking.scheduledAt };
      if (world.time > booking.startBy) { this.close(booking, 'no-show'); return undefined; }
      const started = this.start(bookingId);
      return { nextAt: started.ok ? world.services!.bookings[bookingId]!.endsAt! : world.time + 1 };
    }
    if (world.time < booking.endsAt!) return { nextAt: booking.endsAt! };
    const commands: WorldCommand[] = [{ type: 'service.complete', bookingId }];
    const resolution = this.ctx.resolver.resolve([{ id: `service-complete:${world.time}:${world.revision}:${bookingId}`, source: 'services', priority: 45, commands }]);
    if (!resolution.rejected.length) return undefined;
    // The service could not complete: no charge. Distinguish an unaffordable price from a lost participant or place.
    const payer = world.citizens[booking.customerId]?.accountId ?? world.player.accountId;
    this.close(booking, world.accounts[payer]!.balanceCents < booking.priceCents ? 'funds' : 'interrupted');
    return undefined;
  }
}
