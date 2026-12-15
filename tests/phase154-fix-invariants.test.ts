import { afterEach, describe, expect, it } from 'vitest';
import { assertWorldIntegrity, parseSave, serializeSave, type WorldCommand } from '@blackwater/core';
import { Simulation, type SimulationOptions } from '@blackwater/simulation';

/** Extra invariants behind the four 15.4 review regressions (atomic projection, seats, interruption, activity release). */
const sessions: Simulation[] = [];
const keep = (sim: Simulation): Simulation => { sessions.push(sim); return sim; };
afterEach(() => { for (const sim of sessions.splice(0)) sim.dispose(); });
const create = (options: Partial<SimulationOptions> = {}) =>
  keep(Simulation.create({ seed: 'phase154-fix', population: 30, workload: 'phase13', spaces: true, services: true, ...options }));
const bytes = (sim: Simulation) => serializeSave(sim.snapshot());
const reload = (sim: Simulation) => keep(Simulation.fromSave(parseSave(bytes(sim))));
const proposal = (sim: Simulation, commands: WorldCommand[], id = 'fixture') => sim.resolver.resolve([{ id, source: 'fixture', priority: 100, commands }]);
const balance = (sim: Simulation, accountId: string) => sim.world.accounts[accountId]!.balanceCents;
const charges = (sim: Simulation, bookingId: string) => sim.world.transactions.filter(t => t.reason === `Service: ${bookingId}`);

function scene(sim: Simulation) {
  const def = Object.values(sim.world.services!.definitions)[0]!;
  const building = sim.world.buildings[def.buildingId]!;
  const entrance = Object.values(sim.world.spaces!.entrances).find(e => e.buildingId === building.id && e.from === null)!;
  const workers = [...building.employees].sort();
  const customers = Object.keys(sim.world.citizens).sort().filter(id => !building.employees.includes(id) && sim.world.life!.jobs[id]?.workplaceId !== building.id);
  return { def, building, entrance, workers, customers };
}
function arrive(sim: Simulation, actorId: string, entranceId?: string) {
  const def = Object.values(sim.world.services!.definitions)[0]!, building = sim.world.buildings[def.buildingId]!;
  expect(proposal(sim, [{ type: 'entity.move', actorId, to: { ...building.position }, reason: 'walking' }], `move:${actorId}`).rejected).toEqual([]);
  if (entranceId) expect(sim.spaces!.request([{ actorId, entranceId }])[0]).toMatchObject({ ok: true });
}
function fund(sim: Simulation, accountId: string, cents: number) {
  if (balance(sim, accountId) < cents) expect(proposal(sim, [{ type: 'money.transfer', from: sim.world.player.accountId, to: accountId, amountCents: cents, reason: 'fixture funds' }], 'fund').rejected).toEqual([]);
}
function ready(sim: Simulation, workerIndex = 0, customerIndex = 0) {
  const s = scene(sim), workerId = s.workers[workerIndex]!, customerId = s.customers[customerIndex]!;
  arrive(sim, workerId); arrive(sim, customerId, s.entrance.id);
  const account = sim.world.citizens[customerId]!.accountId;
  fund(sim, account, s.def.priceCents * 4);
  return { ...s, workerId, customerId, customerAccount: account };
}
function startNow(sim: Simulation, customerId: string, workerId: string) {
  const b = sim.bookService({ customerId, workerId });
  expect(b.ok, b.reason).toBe(true);
  expect(sim.startService(b.bookingId!).ok).toBe(true);
  return b.bookingId!;
}

describe('15.4 review fixes: extra invariants', () => {
  it('rejects close+book atomically, accepts the inverse order and the control without a close', () => {
    const sim = create(), s = ready(sim);
    const book: WorldCommand = { type: 'service.book', serviceId: s.def.id, scheduledAt: sim.world.time, customerId: s.customerId, workerId: s.workerId };
    const close: WorldCommand = { type: 'space.door', entranceId: s.entrance.id, open: false };
    const before = bytes(sim);
    const refused = proposal(sim, [close, book], 'close-book');
    expect(refused.rejected).toHaveLength(1);
    expect(sim.world.spaces!.entrances[s.entrance.id]!.open).toBe(true);
    expect(Object.keys(sim.world.services!.bookings)).toEqual([]);
    expect(bytes(sim)).toBe(before);
    // Booking first and closing afterwards is a legal projection: the reservation exists and the door is closed.
    expect(proposal(sim, [book, close], 'book-close').rejected).toEqual([]);
    expect(sim.world.spaces!.entrances[s.entrance.id]!.open).toBe(false);
    expect(Object.keys(sim.world.services!.bookings)).toHaveLength(1);
    assertWorldIntegrity(sim.world);
  });

  it('reopening and booking in one proposal is accepted (projected state, not stale doors)', () => {
    const sim = create(), s = ready(sim);
    expect(proposal(sim, [{ type: 'space.door', entranceId: s.entrance.id, open: false }], 'close').rejected).toEqual([]);
    const solo = proposal(sim, [{ type: 'service.book', serviceId: s.def.id, scheduledAt: sim.world.time + 60, customerId: s.customerId, workerId: s.workerId }], 'closed-book');
    expect(solo.rejected).toHaveLength(1);
    const both = proposal(sim, [{ type: 'space.door', entranceId: s.entrance.id, open: true },
      { type: 'service.book', serviceId: s.def.id, scheduledAt: sim.world.time + 60, customerId: s.customerId, workerId: s.workerId }], 'open-book');
    expect(both.rejected).toEqual([]);
  });

  it('counts a present occupant once even when their own overlapping booking holds a seat', () => {
    const sim = create({ spaces: { storeCapacity: 2 } }), s = ready(sim);
    // worker + customer present (2 of 2); the customer's overlapping booking must not make the room look emptier.
    arrive(sim, s.workerId, s.entrance.id);
    expect(sim.spaces!.occupancy()[s.def.spaceId]).toBe(2);
    const own = sim.bookService({ customerId: s.customerId, workerId: s.workerId });
    expect(own.ok, own.reason).toBe(true);
    const third = s.customers[2]!; arrive(sim, third); fund(sim, sim.world.citizens[third]!.accountId, s.def.priceCents);
    const other = s.workers[1]!;
    arrive(sim, other);
    const blocked = sim.bookService({ customerId: third, workerId: other });
    expect(blocked).toMatchObject({ ok: false, reason: expect.stringMatching(/full/i) });
  });

  it('keeps a valid future reservation while someone else is told the room is full now, and allows it once there is room', () => {
    const sim = create({ spaces: { storeCapacity: 3 } }), s = ready(sim);
    arrive(sim, s.workerId, s.entrance.id);
    const future = sim.bookService({ customerId: s.customerId, workerId: s.workerId, scheduledAt: sim.world.time + 120 });
    expect(future.ok, future.reason).toBe(true);
    const third = s.customers[2]!; arrive(sim, third); fund(sim, sim.world.citizens[third]!.accountId, s.def.priceCents);
    const other = s.workers[1]!; arrive(sim, other);
    // capacity 3: worker + customer present (the customer's reservation is for later), so exactly one seat is left now.
    expect(sim.spaces!.occupancy()[s.def.spaceId]).toBe(2);
    const now = sim.bookService({ customerId: third, workerId: other });
    expect(now.ok, now.reason).toBe(true);
    expect(sim.world.services!.bookings[future.bookingId!]!.status).toBe('booked');
  });

  it('interrupts a running service when the worker leaves, uncharged, and the interruption survives reload and a return', () => {
    const sim = create(), s = ready(sim);
    const id = startNow(sim, s.customerId, s.workerId);
    const home = sim.world.buildings[sim.world.citizens[s.workerId]!.homeId]!;
    expect(proposal(sim, [{ type: 'entity.move', actorId: s.workerId, to: { ...home.position }, reason: 'walking' }], 'leave').rejected).toEqual([]);
    expect(sim.world.services!.bookings[id]).toMatchObject({ status: 'cancelled', reason: 'interrupted', chargedCents: 0 });
    const copy = reload(sim);
    arrive(copy, s.workerId);
    copy.advance(s.def.durationMinutes + 5, { interruptible: false });
    expect(copy.world.services!.bookings[id]).toMatchObject({ status: 'cancelled', reason: 'interrupted' });
    expect(charges(copy, id)).toHaveLength(0);
    assertWorldIntegrity(copy.world);
  });

  it('interrupts on a customer exit, survives reload mid-way, and never charges even after returning', () => {
    const sim = create(), s = ready(sim);
    const id = startNow(sim, s.customerId, s.workerId);
    expect(sim.spaces!.exit(s.customerId).ok).toBe(true);
    const copy = reload(sim);
    expect(copy.world.services!.bookings[id]).toMatchObject({ status: 'cancelled', reason: 'interrupted', chargedCents: 0 });
    expect(copy.spaces!.request([{ actorId: s.customerId, entranceId: s.entrance.id }])[0]).toMatchObject({ ok: true });
    const money = balance(copy, s.customerAccount);
    copy.advance(s.def.durationMinutes + 5, { interruptible: false });
    expect(charges(copy, id)).toHaveLength(0);
    expect(balance(copy, s.customerAccount)).toBe(money);
  });

  it('does not cancel a reservation that has not started when its participants step out', () => {
    const sim = create(), s = ready(sim);
    const future = sim.bookService({ customerId: s.customerId, workerId: s.workerId, scheduledAt: sim.world.time + 90 });
    expect(future.ok, future.reason).toBe(true);
    expect(sim.spaces!.exit(s.customerId).ok).toBe(true);
    expect(sim.world.services!.bookings[future.bookingId!]!.status).toBe('booked');
  });

  it('a service that runs undisturbed still completes with exactly one charge', () => {
    const sim = create(), s = ready(sim);
    const id = startNow(sim, s.customerId, s.workerId);
    sim.advance(s.def.durationMinutes + 1, { interruptible: false });
    expect(sim.world.services!.bookings[id]).toMatchObject({ status: 'completed', chargedCents: s.def.priceCents });
    expect(sim.world.services!.bookings[id]!.held).toBeUndefined();
    expect(charges(sim, id)).toHaveLength(1);
  });

  it('cancel releases the customer too, but leaves a newer unrelated activity alone', () => {
    const sim = create(), s = ready(sim);
    const id = startNow(sim, s.customerId, s.workerId);
    const startedAt = sim.world.time;
    expect(sim.world.citizens[s.customerId]!.activity).toMatchObject({ kind: 'idle', startedAt });
    // The worker moves on to a different, unrelated activity before the cancellation.
    const other = { kind: 'sleeping' as const, startedAt, until: startedAt + 600 };
    expect(proposal(sim, [{ type: 'citizen.update', citizenId: s.workerId, patch: { activity: other } }], 'other').rejected).toEqual([]);
    expect(sim.cancelService(id, 'customer').ok).toBe(true);
    expect(sim.world.citizens[s.workerId]!.activity).toEqual(other);
    expect(sim.world.citizens[s.customerId]!.activity.until).toBe(startedAt);
    expect(charges(sim, id)).toHaveLength(0);
    expect(sim.cancelService(id).ok).toBe(false);
  });

  it('a working worker is only extended and goes back to the original shift end on cancel', () => {
    const sim = create(), s = ready(sim);
    const at = sim.world.time, shiftEnd = at + 5;
    expect(proposal(sim, [{ type: 'citizen.update', citizenId: s.workerId, patch: { activity: { kind: 'working', startedAt: at - 60, until: shiftEnd } } }], 'shift').rejected).toEqual([]);
    const id = startNow(sim, s.customerId, s.workerId);
    expect(sim.world.citizens[s.workerId]!.activity).toMatchObject({ kind: 'working', startedAt: at - 60, until: at + s.def.durationMinutes });
    expect(sim.cancelService(id, 'worker').ok).toBe(true);
    expect(sim.world.citizens[s.workerId]!.activity).toMatchObject({ kind: 'working', until: shiftEnd });
  });

  it('a rolled-back cancel leaves the activity extension and the booking intact', () => {
    const sim = create(), s = ready(sim);
    const id = startNow(sim, s.customerId, s.workerId);
    const before = bytes(sim);
    const refused = proposal(sim, [{ type: 'service.cancel', bookingId: id, reason: 'customer' }, { type: 'service.cancel', bookingId: id, reason: 'customer' }], 'twice');
    expect(refused.rejected).toHaveLength(1);
    expect(bytes(sim)).toBe(before);
  });
});
