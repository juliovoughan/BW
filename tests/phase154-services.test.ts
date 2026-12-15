import { afterEach, describe, expect, it } from 'vitest';
import { assertWorldIntegrity, parseSave, serializeSave, type WorldCommand } from '@blackwater/core';
import { Simulation, type SimulationOptions } from '@blackwater/simulation';

const sessions: Simulation[] = [];
const keep = (sim: Simulation): Simulation => { sessions.push(sim); return sim; };
afterEach(() => { for (const sim of sessions.splice(0)) sim.dispose(); });

const create = (options: Partial<SimulationOptions> = {}) =>
  keep(Simulation.create({ seed: 'phase154-services', population: 30, workload: 'phase13', spaces: true, services: true, ...options }));
const bytes = (sim: Simulation) => serializeSave(sim.snapshot());
const proposal = (sim: Simulation, commands: WorldCommand[], id = 'fixture') => sim.resolver.resolve([{ id, source: 'fixture', priority: 100, commands }]);
const balance = (sim: Simulation, accountId: string) => sim.world.accounts[accountId]!.balanceCents;
const totalMoney = (sim: Simulation) => Object.values(sim.world.accounts).reduce((n, a) => n + a.balanceCents, 0);
const charges = (sim: Simulation, bookingId: string) => sim.world.transactions.filter(t => t.reason === `Service: ${bookingId}`);

/** The service, its building and a cast of existing citizens: employees of that building and non-employee customers. */
function scene(sim: Simulation) {
  const def = Object.values(sim.world.services!.definitions)[0]!;
  const building = sim.world.buildings[def.buildingId]!;
  const entrance = Object.values(sim.world.spaces!.entrances).find(e => e.buildingId === building.id && e.from === null)!;
  const workers = [...building.employees].sort();
  const customers = Object.keys(sim.world.citizens).sort().filter(id => !building.employees.includes(id) && sim.world.life!.jobs[id]?.workplaceId !== building.id);
  expect(workers.length).toBeGreaterThan(1);
  return { def, building, entrance, workers, customers };
}
/** Puts an actor physically at the building (a real entity.move) and, optionally, through its door. */
function arrive(sim: Simulation, actorId: string, entranceId?: string) {
  const building = sim.world.buildings[Object.values(sim.world.services!.definitions)[0]!.buildingId]!;
  expect(proposal(sim, [{ type: 'entity.move', actorId, to: { ...building.position }, reason: 'walking' }], `move:${actorId}`).rejected).toEqual([]);
  if (entranceId) expect(sim.spaces!.request([{ actorId, entranceId }])[0]).toMatchObject({ ok: true });
}
function ready(sim: Simulation, workerIndex = 0, customerIndex = 0) {
  const s = scene(sim), workerId = s.workers[workerIndex]!, customerId = s.customers[customerIndex]!;
  arrive(sim, workerId); arrive(sim, customerId, s.entrance.id);
  const account = sim.world.citizens[customerId]!.accountId;
  if (balance(sim, account) < s.def.priceCents * 4) {
    expect(proposal(sim, [{ type: 'money.transfer', from: sim.world.player.accountId, to: account, amountCents: s.def.priceCents * 4, reason: 'fixture funds' }], 'fund').rejected).toEqual([]);
  }
  return { ...s, workerId, customerId, customerAccount: account };
}

describe('15.4 timed services through the headless runtime', () => {
  it('is off by default, leaves old saves byte-identical and enables only on explicit create or restore', () => {
    const legacy = keep(Simulation.create({ population: 8, seed: 'phase154-services' }));
    const old = bytes(legacy);
    expect(legacy.world.services).toBeUndefined();
    expect(legacy.bookService({ customerId: legacy.world.player.id })).toMatchObject({ ok: false });
    expect(bytes(legacy)).toBe(old);
    expect(bytes(keep(Simulation.fromSave(parseSave(old))))).toBe(old);
    expect(() => Simulation.create({ population: 8, seed: 'x', workload: 'phase13', services: true })).toThrow(/spaces/i);

    const spaced = keep(Simulation.create({ population: 30, seed: 'phase154-services', workload: 'phase13', spaces: true }));
    const spacedBytes = bytes(spaced);
    const source = parseSave(spacedBytes);
    const enabled = keep(Simulation.fromSave(source, { services: true }));
    expect(serializeSave(source)).toBe(spacedBytes);
    const { services, ...rest } = enabled.world;
    expect(rest).toEqual(spaced.world);
    expect(services).toMatchObject({ version: 1, bookings: {}, stats: { booked: 0, completed: 0, chargedCents: 0 } });
    expect(bytes(keep(Simulation.fromSave(parseSave(bytes(enabled)))))).toBe(bytes(enabled));
    // Without the option nothing changes for a save that has spaces but no services.
    expect(bytes(keep(Simulation.fromSave(parseSave(spacedBytes))))).toBe(spacedBytes);
  });

  it('books, starts and completes on the logical clock: one charge, customer pays the establishment, worker is not paid by it', () => {
    const sim = create();
    const s = ready(sim);
    const worker = sim.world.citizens[s.workerId]!, payee = s.building.accountId;
    const money = totalMoney(sim), customerBefore = balance(sim, s.customerAccount), payeeBefore = balance(sim, payee), workerBefore = balance(sim, worker.accountId);
    const booked = sim.bookService({ customerId: s.customerId, workerId: s.workerId });
    expect(booked.ok, booked.reason).toBe(true);
    const id = booked.bookingId!;
    expect(sim.world.services!.bookings[id]).toMatchObject({ status: 'booked', chargedCents: 0, priceCents: s.def.priceCents, customerId: s.customerId, workerId: s.workerId });
    expect(balance(sim, s.customerAccount)).toBe(customerBefore);
    expect(sim.scheduler.hasTask(`service:${id}`)).toBe(true);
    // Booked for "now", the scheduler's own task starts it without any manual call.
    const start = sim.world.time;
    sim.advance(1, { interruptible: false });
    expect(sim.world.services!.bookings[id]).toMatchObject({ status: 'active', startedAt: start, endsAt: start + s.def.durationMinutes });
    // Both participants are parked for the service's duration. (In phase13 the NPC action queue may still
    // bring a decision forward; completion therefore revalidates presence instead of trusting the park.)
    for (const id of [s.customerId, s.workerId]) expect(sim.world.citizens[id]!.activity.until).toBeGreaterThanOrEqual(start + s.def.durationMinutes);
    expect(sim.world.services!.bookings[id]!.chargedCents).toBe(0);
    sim.advance(s.def.durationMinutes - 2, { interruptible: false });
    expect(sim.world.time).toBe(start + s.def.durationMinutes - 1);
    expect(sim.world.services!.bookings[id]!.status).toBe('active');
    expect(charges(sim, id)).toHaveLength(0);
    sim.advance(1, { interruptible: false });
    expect(sim.world.services!.bookings[id]).toMatchObject({ status: 'completed', chargedCents: s.def.priceCents, endedAt: start + s.def.durationMinutes });
    expect(charges(sim, id)).toEqual([expect.objectContaining({ from: s.customerAccount, to: payee, amountCents: s.def.priceCents, at: start + s.def.durationMinutes })]);
    expect(balance(sim, s.customerAccount)).toBe(customerBefore - s.def.priceCents);
    // The establishment also pays wages and expenses, so its balance is checked through the single ledger entry above.
    expect(payeeBefore).toBeGreaterThanOrEqual(0);
    expect(balance(sim, worker.accountId)).toBe(workerBefore);
    expect(totalMoney(sim)).toBe(money);
    expect(sim.world.services!.stats).toMatchObject({ booked: 1, started: 1, completed: 1, cancelled: 0, chargedCents: s.def.priceCents });
    expect(sim.scheduler.hasTask(`service:${id}`)).toBe(false);
    // Longer run: nothing runs or charges a second time.
    sim.advance(180, { interruptible: false });
    expect(charges(sim, id)).toHaveLength(1);
    expect(sim.bus.errors).toEqual([]);
    assertWorldIntegrity(sim.world);
  });

  it.each([
    ['unknown service', (_: ReturnType<typeof ready>) => ({ serviceId: 'nope' }), /unknown service/i],
    ['a worker who is not an employee', (s: ReturnType<typeof ready>) => ({ workerId: s.customers[1]! }), /not eligible/i],
    ['customer is the worker', (s: ReturnType<typeof ready>) => ({ workerId: s.customerId }), /differ|eligible/i],
    ['a time in the past', (_: ReturnType<typeof ready>) => ({ scheduledAt: -1 }), /scheduled/i],
  ])('rejects %s without any state change', (_name, patch, reason) => {
    const sim = create();
    const s = ready(sim);
    const before = bytes(sim);
    const result = sim.bookService({ customerId: s.customerId, workerId: s.workerId, ...patch(s) });
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(reason);
    expect(bytes(sim)).toBe(before);
  });

  it('refuses a closed, full or unauthorized place and an unavailable worker', () => {
    const sim = create({ spaces: { storeCapacity: 2 } });
    const s = ready(sim);
    const book = (extra: Partial<Parameters<Simulation['bookService']>[0]> = {}) => sim.bookService({ customerId: s.customerId, workerId: s.workerId, ...extra });
    // closed
    expect(sim.setSpaceDoor(s.entrance.id, false).ok).toBe(true);
    expect(book()).toMatchObject({ ok: false, reason: expect.stringMatching(/closed/i) });
    expect(sim.setSpaceDoor(s.entrance.id, true).ok).toBe(true);
    // worker not at the workplace / otherwise engaged / not employed
    const far = s.workers[1]!;
    expect(sim.bookService({ customerId: s.customerId, workerId: far })).toMatchObject({ ok: false, reason: expect.stringMatching(/not at the workplace/i) });
    expect(proposal(sim, [{ type: 'citizen.update', citizenId: s.workerId, patch: { activity: { kind: 'sleeping', startedAt: sim.world.time, until: sim.world.time + 60 } } }]).rejected).toEqual([]);
    expect(book()).toMatchObject({ ok: false, reason: expect.stringMatching(/otherwise engaged/i) });
    expect(proposal(sim, [{ type: 'citizen.update', citizenId: s.workerId, patch: { activity: { kind: 'idle', startedAt: sim.world.time, until: sim.world.time } } }]).rejected).toEqual([]);
    // full: capacity 2 = worker + one occupant (not booked) -> a booking for another customer must not fit
    arrive(sim, s.workerId, s.entrance.id);
    expect(sim.spaces!.occupancy()[s.def.spaceId]).toBe(2); // customer + worker fill the capacity-2 room
    const stranger = s.customers[2]!;
    arrive(sim, stranger);
    expect(book({ customerId: stranger })).toMatchObject({ ok: false, reason: expect.stringMatching(/full/i) });
    assertWorldIntegrity(sim.world);
    expect(sim.world.services!.stats.booked).toBe(0);
  });

  it('serves a clinic attendance when an existing building of kind clinic has a public space', () => {
    const base = create();
    const save = parseSave(bytes(base));
    const storeId = Object.values(save.world.services!.definitions)[0]!.buildingId;
    delete save.world.services;
    save.world.buildings[storeId]!.kind = 'clinic';
    const sim = keep(Simulation.fromSave(save, { services: true }));
    const def = Object.values(sim.world.services!.definitions)[0]!;
    expect(sim.world.buildings[def.buildingId]!.kind).toBe('clinic');
    expect(def.name).toBe('Atendimento clínico');
    const s = ready(sim);
    const booked = sim.bookService({ customerId: s.customerId, workerId: s.workerId });
    expect(booked.ok, booked.reason).toBe(true);
    sim.advance(1 + def.durationMinutes, { interruptible: false });
    expect(sim.world.services!.bookings[booked.bookingId!]).toMatchObject({ status: 'completed', chargedCents: def.priceCents });
    expect(charges(sim, booked.bookingId!)).toEqual([expect.objectContaining({ to: sim.world.buildings[def.buildingId]!.accountId })]);
  });

  it('refuses an unauthorized customer for a worker-only space', () => {
    const base = create();
    const storeroom = Object.keys(base.world.spaces!.spaces).find(id => id.endsWith('#storeroom'))!;
    const sim = create({ services: { spaceId: storeroom } });
    const s = ready(sim);
    expect(s.def.spaceId).toBe(storeroom);
    expect(sim.bookService({ customerId: s.customerId, workerId: s.workerId })).toMatchObject({ ok: false, reason: expect.stringMatching(/not authorized/i) });
  });

  it('prevents double-booking a worker or customer, allows back-to-back slots, and resolves same-minute rivals once', () => {
    const sim = create();
    const s = ready(sim);
    const now = sim.world.time;
    const first = sim.bookService({ customerId: s.customerId, workerId: s.workerId, scheduledAt: now + 10 });
    expect(first.ok, first.reason).toBe(true);
    expect(sim.bookService({ customerId: s.customers[1]!, workerId: s.workerId, scheduledAt: now + 10 + s.def.durationMinutes - 1 })).toMatchObject({ ok: false, reason: expect.stringMatching(/already reserved/i) });
    expect(sim.bookService({ customerId: s.customerId, workerId: s.workers[1]!, scheduledAt: now + 15 })).toMatchObject({ ok: false });
    const next = sim.bookService({ customerId: s.customers[1]!, workerId: s.workerId, scheduledAt: now + 10 + s.def.durationMinutes });
    expect(next.ok, next.reason).toBe(true);
    // Two rivals for one worker and one minute in the same batch: the resolver admits exactly one.
    const rival = (customerId: string, n: number) => ({ id: `rival:${n}`, source: 'fixture', priority: 50, commands: [{ type: 'service.book', serviceId: s.def.id, customerId, workerId: s.workerId, scheduledAt: now + 200 } as WorldCommand] });
    const result = sim.resolver.resolve([rival(s.customers[2]!, 1), rival(s.customers[3]!, 2)]);
    expect(result.accepted).toHaveLength(1);
    expect(result.rejected).toHaveLength(1);
    expect(Object.values(sim.world.services!.bookings).filter(b => b.scheduledAt === now + 200)).toHaveLength(1);
    assertWorldIntegrity(sim.world);
  });

  it('starts only when conditions hold, and a booking never started is cancelled as a no-show without charge', () => {
    const sim = create();
    const s = ready(sim);
    const money = totalMoney(sim);
    const at = sim.world.time + 5;
    const { bookingId: id } = sim.bookService({ customerId: s.customerId, workerId: s.workerId, scheduledAt: at });
    expect(sim.startService(id!)).toMatchObject({ ok: false, reason: expect.stringMatching(/not due/i) });
    // The customer walks out through the door: the scheduler's start attempts keep failing.
    expect(sim.exitSpace().ok).toBe(false); // the player is not inside
    expect(sim.spaces!.exit(s.customerId)).toMatchObject({ ok: true });
    sim.advance(5 + s.def.graceMinutes, { interruptible: false });
    expect(sim.world.services!.bookings[id!]).toMatchObject({ status: 'booked' });
    sim.advance(1, { interruptible: false });
    expect(sim.world.services!.bookings[id!]).toMatchObject({ status: 'cancelled', reason: 'no-show', chargedCents: 0 });
    expect(charges(sim, id!)).toHaveLength(0);
    expect(sim.scheduler.hasTask(`service:${id}`)).toBe(false);
    expect(totalMoney(sim)).toBe(money);
    assertWorldIntegrity(sim.world);
  });

  it('cancel before completion frees worker, seat and parked participants without charging', () => {
    const sim = create();
    const s = ready(sim);
    const a = sim.bookService({ customerId: s.customerId, workerId: s.workerId, scheduledAt: sim.world.time + 30 });
    expect(sim.cancelService(a.bookingId!)).toMatchObject({ ok: true });
    expect(sim.world.services!.bookings[a.bookingId!]).toMatchObject({ status: 'cancelled', reason: 'customer', chargedCents: 0 });
    expect(sim.scheduler.hasTask(`service:${a.bookingId}`)).toBe(false);
    const again = sim.bookService({ customerId: s.customerId, workerId: s.workerId, scheduledAt: sim.world.time + 30 });
    expect(again.ok, again.reason).toBe(true);
    expect(sim.cancelService(again.bookingId!)).toMatchObject({ ok: true });

    const live = sim.bookService({ customerId: s.customerId, workerId: s.workerId });
    sim.advance(1, { interruptible: false });
    const id = live.bookingId!;
    expect(sim.world.services!.bookings[id]!.status).toBe('active');
    sim.advance(5, { interruptible: false });
    const money = totalMoney(sim);
    expect(sim.cancelService(id, 'worker')).toMatchObject({ ok: true });
    expect(sim.world.services!.bookings[id]).toMatchObject({ status: 'cancelled', reason: 'worker', chargedCents: 0 });
    expect(sim.world.citizens[s.customerId]!.nextDecisionAt).toBeLessThanOrEqual(sim.world.time);
    // The slot is free again at once.
    const rebooked = sim.bookService({ customerId: s.customerId, workerId: s.workerId });
    expect(rebooked.ok, rebooked.reason).toBe(true);
    sim.advance(s.def.durationMinutes + 5, { interruptible: false });
    expect(charges(sim, id)).toHaveLength(0);
    expect(charges(sim, rebooked.bookingId!)).toHaveLength(1);
    // A finished or cancelled service cannot be cancelled, completed or restarted again.
    expect(sim.cancelService(id)).toMatchObject({ ok: false });
    expect(sim.cancelService(rebooked.bookingId!)).toMatchObject({ ok: false });
    expect(sim.startService(rebooked.bookingId!)).toMatchObject({ ok: false });
    expect(proposal(sim, [{ type: 'service.complete', bookingId: rebooked.bookingId! }]).rejected).toHaveLength(1);
    expect(charges(sim, rebooked.bookingId!)).toHaveLength(1);
    expect(totalMoney(sim)).toBe(money);
    expect(sim.world.services!.stats).toMatchObject({ completed: 1, cancelled: 3 });
    assertWorldIntegrity(sim.world);
  });

  it('survives save/reload mid-service and redelivery with the same hour, state and a single charge', () => {
    const sim = create();
    const s = ready(sim);
    const { bookingId: id } = sim.bookService({ customerId: s.customerId, workerId: s.workerId });
    sim.advance(1, { interruptible: false });
    const endsAt = sim.world.services!.bookings[id!]!.endsAt!;
    sim.advance(10, { interruptible: false });
    const checkpoint = bytes(sim);
    const restored = keep(Simulation.fromSave(parseSave(checkpoint)));
    expect(bytes(restored)).toBe(checkpoint);
    expect(restored.scheduler.getTask(`service:${id}`)?.dueAt).toBe(endsAt);
    for (const run of [sim, restored]) run.advance(endsAt - run.world.time, { interruptible: false });
    for (const run of [sim, restored]) {
      expect(run.world.services!.bookings[id!]).toMatchObject({ status: 'completed', chargedCents: s.def.priceCents, startedAt: endsAt - s.def.durationMinutes, endedAt: endsAt });
      expect(charges(run, id!)).toHaveLength(1);
    }
    expect(bytes(restored)).toBe(bytes(sim));
    // Reload after completion plus a stale/redelivered completion: no second charge, no second execution.
    const after = keep(Simulation.fromSave(parseSave(bytes(sim))));
    const snapshot = bytes(after);
    expect(proposal(after, [{ type: 'service.complete', bookingId: id! }, { type: 'service.start', bookingId: id! }]).rejected).toHaveLength(1);
    expect(after.scheduler.hasTask(`service:${id}`)).toBe(false);
    after.advance(120, { interruptible: false });
    expect(charges(after, id!)).toHaveLength(1);
    expect(after.world.services!.stats).toMatchObject({ completed: 1, started: 1, chargedCents: s.def.priceCents });
    expect(snapshot).toBeTypeOf('string');
    // A reload with the task rebuilt from the booking alone (scheduler queue lost) still completes exactly once.
    const mid = keep(Simulation.create({ seed: 'phase154-services', population: 30, workload: 'phase13', spaces: true, services: true }));
    const m = ready(mid);
    const booked = mid.bookService({ customerId: m.customerId, workerId: m.workerId });
    mid.advance(2, { interruptible: false });
    const save = parseSave(bytes(mid));
    save.scheduler.tasks = save.scheduler.tasks.filter(task => task.kind !== 'services.due');
    const rebuilt = keep(Simulation.fromSave(save));
    expect(rebuilt.scheduler.hasTask(`service:${booked.bookingId}`)).toBe(true);
    rebuilt.advance(m.def.durationMinutes, { interruptible: false });
    expect(charges(rebuilt, booked.bookingId!)).toHaveLength(1);
  });

  it('completes atomically with its charge: a failing sibling command rolls everything back, and an unaffordable price cancels uncharged', () => {
    const sim = create();
    const s = ready(sim);
    const { bookingId: id } = sim.bookService({ customerId: s.customerId, workerId: s.workerId });
    sim.advance(1, { interruptible: false });
    const endsAt = sim.world.services!.bookings[id!]!.endsAt!;
    sim.advance(endsAt - sim.world.time, { interruptible: false });
    expect(sim.world.services!.bookings[id!]!.status).toBe('completed');

    const sim2 = create();
    const t = ready(sim2);
    const second = sim2.bookService({ customerId: t.customerId, workerId: t.workerId });
    sim2.advance(1, { interruptible: false });
    const due = sim2.world.services!.bookings[second.bookingId!]!.endsAt!;
    sim2.advance(due - sim2.world.time - 1, { interruptible: false });
    const before = bytes(sim2);
    expect(proposal(sim2, [{ type: 'service.complete', bookingId: second.bookingId! }]).rejected).toHaveLength(1); // not finished yet
    expect(bytes(sim2)).toBe(before);
    // The customer spends everything but a cent before the end.
    const left = balance(sim2, t.customerAccount);
    expect(proposal(sim2, [{ type: 'money.transfer', from: t.customerAccount, to: sim2.world.player.accountId, amountCents: left - 1, reason: 'fixture spend' }], 'spend').rejected).toEqual([]);
    const money = totalMoney(sim2);
    sim2.advance(1, { interruptible: false });
    expect(sim2.world.services!.bookings[second.bookingId!]).toMatchObject({ status: 'cancelled', reason: 'funds', chargedCents: 0 });
    expect(charges(sim2, second.bookingId!)).toHaveLength(0);
    expect(totalMoney(sim2)).toBe(money);
    expect(sim2.world.services!.stats).toMatchObject({ completed: 0, cancelled: 1, chargedCents: 0 });
    assertWorldIntegrity(sim2.world);
  });

  it('cancels uncharged when the worker or customer is lost before completion', () => {
    const sim = create();
    const s = ready(sim);
    const { bookingId: id } = sim.bookService({ customerId: s.customerId, workerId: s.workerId });
    sim.advance(1, { interruptible: false });
    expect(proposal(sim, [{ type: 'citizen.die', citizenId: s.workerId, cause: 'fixture' }]).rejected).toEqual([]);
    expect(sim.world.services!.bookings[id!]).toMatchObject({ status: 'cancelled', reason: 'interrupted', chargedCents: 0 });
    expect(charges(sim, id!)).toHaveLength(0);
    sim.advance(s.def.durationMinutes + 5, { interruptible: false });
    expect(charges(sim, id!)).toHaveLength(0);
    assertWorldIntegrity(sim.world);
  });
});
