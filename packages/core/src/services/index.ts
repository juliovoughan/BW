import type { Building, Citizen, Player, WorldState } from '../model';
import type { EmploymentContract } from '../life-model';
import { invariant } from '../validation';
import { hasSpaceAccess, isAtBuilding, worldSpaceReader, type SpaceDefinition, type SpaceReader } from '../spaces';
import type { SpaceState } from '../spaces/model';
import type { BookingStatus, CancelReason, ServiceBooking, ServiceCommand, ServiceDefinition, ServiceHold, ServiceState, ServiceStats } from './model';
export * from './model';

/** Terminal bookings kept as receipts; older ones are pruned (their totals live on in `stats`). */
export const SERVICE_TERMINAL_RETENTION = 256;
const STATUSES: readonly BookingStatus[] = ['booked', 'active', 'completed', 'cancelled'];
const REASONS: readonly CancelReason[] = ['customer', 'worker', 'interrupted', 'no-show', 'funds'];
const own = <T>(record: Readonly<Record<string, T>>, id: string): T | undefined => Object.hasOwn(record, id) ? record[id] : undefined;
export const isOpenBooking = (booking: ServiceBooking): boolean => booking.status === 'booked' || booking.status === 'active';
const isTerminal = (booking: ServiceBooking): boolean => !isOpenBooking(booking);
type Window = readonly [number, number];
/** The minutes a booking holds its worker, customer and seat: half-open, so back-to-back services never conflict. */
export const bookingWindow = (b: ServiceBooking): Window => b.status === 'active' ? [b.startedAt!, b.endsAt!] : [b.scheduledAt, b.scheduledAt + b.durationMinutes];
const overlaps = (a: Window, b: Window): boolean => a[0] < b[1] && b[0] < a[1];
export const serviceTaskId = (bookingId: string): string => `service:${bookingId}`;

/** True when the space can be reached from the building exterior through the open entrances of `state` (committed or staged). */
export function spaceReachable(state: SpaceState | undefined, spaceId: string): boolean {
  if (!state) return false;
  const reached = new Set<string | null>([null]), queue: (string | null)[] = [null];
  const entrances = Object.values(state.entrances).filter(e => e.open);
  for (let i = 0; i < queue.length; i++) {
    for (const e of entrances) {
      const next = e.from === queue[i] ? e.to : e.to === queue[i] ? e.from : undefined;
      if (next === undefined || reached.has(next)) continue;
      reached.add(next); queue.push(next);
    }
  }
  return reached.has(spaceId);
}

function validDefinition(world: WorldState, id: string, d: ServiceDefinition): void {
  const space = world.spaces ? own(world.spaces.spaces, d.spaceId) : undefined;
  invariant(d && d.id === id && /^[a-z0-9][a-z0-9:#._-]*$/i.test(id) && typeof d.name === 'string' && d.name.trim().length > 0, `Invalid service ${id}`);
  invariant(space && space.buildingId === d.buildingId && Object.hasOwn(world.buildings, d.buildingId), `Service ${id} needs an existing logical space of its building`);
  invariant(Number.isSafeInteger(d.priceCents) && d.priceCents >= 1 && Number.isSafeInteger(d.durationMinutes) && d.durationMinutes >= 1
    && Number.isSafeInteger(d.graceMinutes) && d.graceMinutes >= 0, `Invalid price, duration or grace for service ${id}`);
}

export const emptyServiceStats = (): ServiceStats => ({ booked: 0, started: 0, completed: 0, cancelled: 0, chargedCents: 0 });

/** Explicit opt-in. Requires 15.0 spaces; starts with no bookings so no existing actor is touched. */
export function initializeServices(world: WorldState, definitions: readonly ServiceDefinition[]): void {
  invariant(!world.services, 'Services are already initialized');
  invariant(world.spaces, 'Services require the logical spaces extension');
  const state: ServiceState = { version: 1, definitions: {}, bookings: {}, stats: emptyServiceStats() };
  for (const definition of definitions) {
    invariant(!Object.hasOwn(state.definitions, definition.id), `Duplicate service ${definition.id}`);
    validDefinition(world, definition.id, definition);
    state.definitions[definition.id] = structuredClone(definition);
  }
  world.services = state;
}

export function assertServiceIntegrity(world: WorldState): void {
  const state = world.services; if (state === undefined) return;
  invariant(state.version === 1 && world.spaces && state.definitions && state.bookings && state.stats
    && typeof state.definitions === 'object' && typeof state.bookings === 'object', 'Invalid service state');
  for (const [id, d] of Object.entries(state.definitions)) validDefinition(world, id, d);
  const known = (id: string) => id === world.player.id || Object.hasOwn(world.citizens, id) || Object.hasOwn(world.archives, id);
  let open = 0;
  for (const [id, b] of Object.entries(state.bookings)) {
    const serial = Number(id.slice('service-booking:'.length));
    invariant(b && b.id === id && /^service-booking:[1-9]\d*$/.test(id) && Number.isSafeInteger(serial) && serial < world.nextId, 'Invalid service booking identity');
    const d = own(state.definitions, b.serviceId);
    invariant(d && d.buildingId === b.buildingId && d.spaceId === b.spaceId && known(b.customerId) && known(b.workerId) && b.customerId !== b.workerId, `Invalid service booking ${id}`);
    for (const value of [b.priceCents, b.durationMinutes]) invariant(Number.isSafeInteger(value) && value >= 1, `Invalid booking terms ${id}`);
    for (const value of [b.scheduledAt, b.startBy]) invariant(Number.isSafeInteger(value) && value >= 0, `Invalid booking time ${id}`);
    invariant(STATUSES.includes(b.status) && b.startBy >= b.scheduledAt, `Invalid booking status ${id}`);
    const has = (...keys: (keyof ServiceBooking)[]) => keys.every(k => Number.isSafeInteger(b[k]) && (b[k] as number) >= 0);
    if (b.status === 'booked') invariant(b.startedAt === undefined && b.endsAt === undefined && b.endedAt === undefined && b.chargedCents === 0 && b.reason === undefined, `Booked ${id} has progress`);
    if (b.status === 'active') invariant(has('startedAt', 'endsAt') && b.endsAt === b.startedAt! + b.durationMinutes && b.startedAt! >= b.scheduledAt && b.startedAt! <= b.startBy
      && b.endedAt === undefined && b.chargedCents === 0 && b.reason === undefined, `Active ${id} is inconsistent`);
    if (b.held !== undefined) {
      invariant(b.status === 'active' && typeof b.held === 'object', `Only an active service ${id} may hold participants`);
      for (const hold of [b.held.customer, b.held.worker]) if (hold) invariant((hold.kind === 'idle' || hold.kind === 'working') && typeof hold.parked === 'boolean'
        && [hold.startedAt, hold.until, ...(hold.restoreUntil === undefined ? [] : [hold.restoreUntil])].every(v => Number.isSafeInteger(v) && v >= 0), `Invalid participant hold on ${id}`);
    }
    if (b.status === 'completed') invariant(has('startedAt', 'endsAt', 'endedAt') && b.endsAt === b.startedAt! + b.durationMinutes && b.endedAt! >= b.endsAt!
      && b.chargedCents === b.priceCents && b.reason === undefined, `Completed ${id} must carry exactly one full charge`);
    if (b.status === 'cancelled') invariant(b.chargedCents === 0 && Number.isSafeInteger(b.endedAt) && REASONS.includes(b.reason!), `Cancelled ${id} must not be charged`);
    if (isOpenBooking(b)) open++;
  }
  // Open bookings of one worker/customer may be scheduled back to back but never overlap.
  const open2 = Object.values(state.bookings).filter(isOpenBooking);
  for (let i = 0; i < open2.length; i++) for (let j = i + 1; j < open2.length; j++) {
    const a = open2[i]!, b = open2[j]!;
    if (!overlaps(bookingWindow(a), bookingWindow(b))) continue;
    invariant(a.workerId !== b.workerId && a.customerId !== b.customerId && a.workerId !== b.customerId && a.customerId !== b.workerId, `Overlapping bookings ${a.id}/${b.id}`);
  }
  const s = state.stats;
  invariant([s.booked, s.started, s.completed, s.cancelled, s.chargedCents].every(v => Number.isSafeInteger(v) && v >= 0), 'Invalid service statistics');
  invariant(s.booked === s.completed + s.cancelled + open && s.started >= s.completed, 'Service statistics do not match bookings');
  // The retained completed receipts can never exceed what the totals charged.
  let retained = 0; for (const b of Object.values(state.bookings)) if (b.status === 'completed') retained += b.chargedCents;
  invariant(retained <= s.chargedCents, 'Service charges exceed the recorded total');
}

interface Host {
  world: WorldState;
  actor(id: string): Player | Citizen | undefined;
  isResident(id: string): boolean;
  isTravelling(id: string): boolean;
  building(id: string): Building | undefined;
  job(id: string): EmploymentContract | undefined;
  occupant(id: string): string | undefined;
  /** Door and occupant state as projected by this proposal so far (committed state when it touched no spaces). */
  spaceState(): SpaceState;
  /** Staged, editable copy of a living citizen (the player has no citizen record). */
  citizen(id: string): Citizen | undefined;
  balance(accountId: string): number;
  id(prefix: string): string;
  transferMoney(from: string, to: string, amount: number, reason: string): void;
}

/** Copy-on-write participant in the atomic resolver: the booking change and its charge commit together or not at all. */
export class ServiceDraft {
  private readonly changes = new Map<string, ServiceBooking>();
  private stats?: ServiceStats;
  constructor(private readonly host: Host) {}
  private get world(): WorldState { return this.host.world; }
  private get state(): ServiceState { invariant(this.world.services && this.world.spaces, 'Services are not enabled'); return this.world.services; }
  get(id: string): ServiceBooking | undefined { return this.changes.get(id) ?? own(this.state.bookings, id); }
  private counters(): ServiceStats { return this.stats ??= { ...this.state.stats }; }
  private put(booking: ServiceBooking): void { this.changes.set(booking.id, booking); }
  private openBookings(): ServiceBooking[] {
    const result: ServiceBooking[] = [];
    for (const b of Object.values(this.state.bookings)) { const current = this.changes.get(b.id) ?? b; if (isOpenBooking(current)) result.push(current); }
    for (const [id, b] of this.changes) if (!Object.hasOwn(this.state.bookings, id) && isOpenBooking(b)) result.push(b);
    return result;
  }
  private reader(): SpaceReader {
    const h = this.host;
    return { ...worldSpaceReader(h.world), actor: id => h.actor(id), building: id => h.building(id), job: id => h.job(id),
      occupant: id => h.occupant(id), travelling: id => h.isTravelling(id), urbanResident: id => h.isResident(id) };
  }
  private party(id: string, label: string): Player | Citizen {
    const actor = this.host.actor(id);
    invariant(actor && (!('alive' in actor) || actor.alive) && this.host.isResident(id), `Service ${label} must be a living urban resident`);
    return actor;
  }
  private place(serviceId: string, buildingId: string, spaceId: string): { building: Building; space: SpaceDefinition } {
    invariant(own(this.state.definitions, serviceId), 'Unknown service');
    const building = this.host.building(buildingId), space = this.world.spaces && own(this.world.spaces.spaces, spaceId);
    invariant(building && space && space.buildingId === building.id, 'Service place does not exist');
    return { building, space };
  }
  /** Eligible = employed here, alive, resident. Available = also physically at the building, not travelling, not otherwise engaged. */
  private worker(id: string, building: Building, available: boolean): void {
    const actor = this.party(id, 'worker');
    const employed = this.host.job(id)?.workplaceId === building.id
      || 'workplaceId' in actor && actor.workplaceId === building.id && building.employees.includes(id);
    invariant(employed && actor.age >= 18, 'Service worker is not eligible for this workplace');
    if (!available) return;
    invariant(isAtBuilding(actor, building, this.host.isTravelling(id)), 'Service worker is not at the workplace');
    invariant(!this.world.life?.activeActions[id], 'Service worker is busy with another action');
    invariant(!('activity' in actor) || actor.activity.kind === 'idle' || actor.activity.kind === 'working', 'Service worker is otherwise engaged');
  }
  private noConflict(window: Window, who: { workerId: string; customerId: string; spaceId: string }, selfId: string | undefined): void {
    const space = this.world.spaces!.spaces[who.spaceId]!;
    const sameSpace: { customerId: string; window: Window }[] = [];
    for (const b of this.openBookings()) {
      if (b.id === selfId || !overlaps(bookingWindow(b), window)) continue;
      invariant(b.workerId !== who.workerId, 'Service worker is already reserved');
      invariant(b.customerId !== who.customerId && b.workerId !== who.customerId && b.customerId !== who.workerId, 'Service participant is already booked');
      if (b.spaceId === who.spaceId) sameSpace.push({ customerId: b.customerId, window: bookingWindow(b) });
    }
    const occupants = new Set<string>([who.customerId]);
    // Keep counting customers already in the room when this service would start now.
    // Deduplicate each physical occupant only in the slices where their reservation holds a seat.
    if (window[0] <= this.world.time) {
      for (const [actorId, spaceId] of Object.entries(this.host.spaceState().occupants)) {
        if (spaceId === who.spaceId) occupants.add(actorId);
      }
    }
    const cuts = [...new Set([window[0], window[1], ...sameSpace.flatMap(s => s.window).filter(t => t > window[0] && t < window[1])])].sort((x, y) => x - y);
    for (let i = 0; i + 1 < cuts.length; i++) {
      const at = cuts[i]!, holders = new Set(occupants);
      for (const s of sameSpace) if (s.window[0] <= at && at < s.window[1]) holders.add(s.customerId);
      invariant(holders.size <= space.capacity, 'Service space is full');
    }
  }
  private required(id: string, status: BookingStatus): ServiceBooking {
    const booking = this.get(id);
    invariant(booking, 'Unknown service booking');
    invariant(booking.status === status, `Service booking is ${booking.status}, not ${status}`);
    return booking;
  }

  apply(command: ServiceCommand): void {
    const now = this.world.time;
    switch (command.type) {
      case 'service.book': {
        const definition = own(this.state.definitions, command.serviceId);
        invariant(definition, 'Unknown service');
        invariant(Number.isSafeInteger(command.scheduledAt) && command.scheduledAt >= now, 'A service must be scheduled at or after the current minute');
        const { building, space } = this.place(definition.id, definition.buildingId, definition.spaceId);
        invariant(spaceReachable(this.host.spaceState(), space.id), 'Service space is closed');
        const customer = this.party(command.customerId, 'customer');
        invariant(command.customerId !== command.workerId, 'Customer and worker must differ');
        invariant(hasSpaceAccess(this.reader(), space, command.customerId), 'Customer is not authorized for the service space');
        invariant(this.host.balance(customer.accountId) >= definition.priceCents, 'Customer cannot afford the service');
        this.worker(command.workerId, building, command.scheduledAt === now);
        this.noConflict([command.scheduledAt, command.scheduledAt + definition.durationMinutes], { workerId: command.workerId, customerId: command.customerId, spaceId: space.id }, undefined);
        const id = this.host.id('service-booking');
        this.put({ id, serviceId: definition.id, customerId: command.customerId, workerId: command.workerId, buildingId: building.id, spaceId: space.id,
          priceCents: definition.priceCents, durationMinutes: definition.durationMinutes, scheduledAt: command.scheduledAt,
          startBy: command.scheduledAt + definition.graceMinutes, status: 'booked', chargedCents: 0 });
        this.counters().booked++;
        break;
      }
      case 'service.start': {
        const b = this.required(command.bookingId, 'booked');
        invariant(now >= b.scheduledAt, 'Service is not due yet');
        invariant(now <= b.startBy, 'The service start window has passed');
        const { building, space } = this.place(b.serviceId, b.buildingId, b.spaceId);
        invariant(spaceReachable(this.host.spaceState(), space.id), 'Service space is closed');
        const customer = this.party(b.customerId, 'customer');
        invariant(this.host.occupant(b.customerId) === space.id && !this.host.isTravelling(b.customerId), 'Customer is not inside the service space');
        invariant(this.host.balance(customer.accountId) >= b.priceCents, 'Customer cannot afford the service');
        this.worker(b.workerId, building, true);
        this.noConflict([now, now + b.durationMinutes], b, b.id);
        const endsAt = now + b.durationMinutes;
        const held: NonNullable<ServiceBooking['held']> = {};
        const customerHold = this.park(b.customerId, false, now, endsAt), workerHold = this.park(b.workerId, true, now, endsAt);
        if (customerHold) held.customer = customerHold;
        if (workerHold) held.worker = workerHold;
        this.put({ ...b, status: 'active', startedAt: now, endsAt, ...(held.customer || held.worker ? { held } : {}) });
        this.counters().started++;
        break;
      }
      case 'service.complete': {
        const b = this.required(command.bookingId, 'active');
        invariant(now >= b.endsAt!, 'The service has not finished yet');
        const { building, space } = this.place(b.serviceId, b.buildingId, b.spaceId);
        const customer = this.party(b.customerId, 'customer');
        invariant(this.host.occupant(b.customerId) === space.id, 'Customer left the service space');
        this.worker(b.workerId, building, true);
        // The one and only charge: payer = the customer's account, payee = the establishment's account.
        this.host.transferMoney(customer.accountId, building.accountId, b.priceCents, `Service: ${b.id}`);
        const { held: _held, ...rest } = b; void _held;
        this.put({ ...rest, status: 'completed', endedAt: now, chargedCents: b.priceCents });
        const stats = this.counters(); stats.completed++; stats.chargedCents += b.priceCents;
        break;
      }
      case 'service.cancel': {
        invariant(REASONS.includes(command.reason), 'Unknown service cancellation reason');
        const b = this.get(command.bookingId);
        invariant(b && isOpenBooking(b), 'Only an open service can be cancelled');
        if (command.reason === 'no-show') invariant(b.status === 'booked' && now > b.startBy, 'Not a no-show');
        if (command.reason === 'funds') invariant(b.status === 'active' && now >= b.endsAt!
          && this.host.balance(this.party(b.customerId, 'customer').accountId) < b.priceCents, 'The customer can pay');
        this.release(b);
        const { held: _held, ...rest } = b; void _held;
        this.put({ ...rest, status: 'cancelled', endedAt: now, chargedCents: 0, reason: command.reason });
        this.counters().cancelled++;
        break;
      }
      default: invariant(false, 'Unknown service command');
    }
  }

  /**
   * Parks a participant for the service and remembers exactly what was written. A working worker is only
   * extended; anyone else is made idle until the end. The player has no citizen record and is not parked.
   */
  private park(id: string, worker: boolean, now: number, endsAt: number): ServiceHold | undefined {
    const citizen = this.host.citizen(id);
    if (!citizen?.alive) return undefined;
    const before = citizen.activity, extend = worker && before.kind === 'working';
    const hold: ServiceHold = extend ? { kind: 'working', startedAt: before.startedAt, until: Math.max(before.until, endsAt), restoreUntil: before.until, parked: citizen.nextDecisionAt < endsAt }
      : { kind: 'idle', startedAt: now, until: endsAt, parked: true }; // the prior activity was replaced, so the service owns their time
    citizen.activity = extend ? { ...before, until: hold.until } : { kind: 'idle', startedAt: now, until: endsAt };
    citizen.nextDecisionAt = Math.max(citizen.nextDecisionAt, endsAt);
    return hold;
  }

  /** Undoes only what this booking's `park` wrote, and only while the participant is still in that very state. */
  private release(b: ServiceBooking): void {
    if (!b.held) return;
    const now = this.world.time;
    for (const [id, hold] of [[b.customerId, b.held.customer], [b.workerId, b.held.worker]] as const) {
      if (!hold) continue;
      const citizen = this.host.citizen(id);
      if (!citizen?.alive) continue;
      const a = citizen.activity;
      const ours = a.kind === hold.kind && a.startedAt === hold.startedAt && a.until === hold.until;
      if (ours) citizen.activity = { ...a, until: hold.restoreUntil ?? Math.min(a.until, Math.max(now, a.startedAt)) };
      // Decisions resume now only for what the service parked: a replaced activity that is still ours, or a raised decision time.
      // An activity that replaced ours owns its own decision time, even when it numerically equals the planned end.
      if (hold.parked && ours && citizen.nextDecisionAt > now && (hold.restoreUntil === undefined || citizen.nextDecisionAt === b.endsAt)) citizen.nextDecisionAt = now;
    }
  }

  /** True while the participants a running service depends on are still where and what the service needs. */
  private intact(b: ServiceBooking): boolean {
    const customer = this.host.actor(b.customerId), worker = this.host.actor(b.workerId), building = this.host.building(b.buildingId);
    if (!customer || !worker || !building) return false;
    if (('alive' in customer && !customer.alive) || ('alive' in worker && !worker.alive)) return false;
    if (!this.host.isResident(b.customerId) || !this.host.isResident(b.workerId)) return false;
    if (this.host.occupant(b.customerId) !== b.spaceId || this.host.isTravelling(b.customerId)) return false;
    if (!isAtBuilding(worker, building, this.host.isTravelling(b.workerId))) return false;
    return this.host.job(b.workerId)?.workplaceId === building.id || 'workplaceId' in worker && worker.workplaceId === building.id && building.employees.includes(b.workerId);
  }

  /**
   * Run at the end of every proposal: a service in progress whose customer or worker was lost (left the space or
   * building, died, lost residency or the job) is cancelled in that same transaction, with no charge. Returning
   * later cannot revive it. Bookings that have not started are untouched; they are checked when they start.
   */
  interrupted(): string[] {
    if (!this.world.services) return [];
    return this.openBookings().filter(b => b.status === 'active' && !this.intact(b)).map(b => b.id).sort();
  }

  prepare(): void {
    if (!this.stats) return;
    invariant(Object.values(this.stats).every(v => Number.isSafeInteger(v) && v >= 0), 'Service statistic overflow');
  }

  commit(): void {
    if (!this.changes.size) return;
    const state = this.world.services!;
    let terminal = false;
    for (const [id, booking] of this.changes) { state.bookings[id] = booking; terminal ||= isTerminal(booking); }
    if (this.stats) state.stats = this.stats;
    if (!terminal) return;
    const done = Object.values(state.bookings).filter(isTerminal);
    if (done.length <= SERVICE_TERMINAL_RETENTION) return;
    done.sort((a, b) => a.endedAt! - b.endedAt! || (a.id < b.id ? -1 : 1));
    for (const old of done.slice(0, done.length - SERVICE_TERMINAL_RETENTION)) delete state.bookings[old.id];
  }
}

export function serviceResources(command: ServiceCommand, world: WorldState): string[] {
  const state = world.services;
  if (command.type === 'service.book') {
    const space = state && own(state.definitions, command.serviceId)?.spaceId;
    return [`service:worker:${command.workerId}`, `service:customer:${command.customerId}`, ...(space ? [`service:space:${space}`] : [])];
  }
  const booking = state && own(state.bookings, command.bookingId);
  return [`service:booking:${command.bookingId}`, ...(booking ? [`service:worker:${booking.workerId}`, `service:customer:${booking.customerId}`, `service:space:${booking.spaceId}`] : [])];
}
