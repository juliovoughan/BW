import { afterEach, describe, expect, it } from 'vitest';
import { assertWorldIntegrity, parseSave, serializeSave, CARE, type Injury, type WorldCommand } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';

const sessions: Simulation[] = [];
const keep = (sim: Simulation): Simulation => { sessions.push(sim); return sim; };
afterEach(() => { for (const sim of sessions.splice(0)) sim.dispose(); });

const SEED = 'phase155-care';
const base = () => ({ seed: SEED, population: 30, workload: 'phase13' as const, spaces: true as const });
const bytes = (sim: Simulation) => serializeSave(sim.snapshot());
const reload = (sim: Simulation) => keep(Simulation.fromSave(parseSave(bytes(sim))));
const proposal = (sim: Simulation, commands: WorldCommand[], id = 'fixture') => sim.resolver.resolve([{ id, source: 'fixture', priority: 100, commands }]);
const balance = (sim: Simulation, accountId: string) => sim.world.accounts[accountId]!.balanceCents;
const charges = (sim: Simulation, bookingId: string) => sim.world.transactions.filter(t => t.reason === `Service: ${bookingId}`);
const injuries = (sim: Simulation): Injury[] => Object.values(sim.world.care!.injuries);

/** A world whose first shop is relabelled a clinic (the existing 15.4 clinic path), with services and care on. */
function clinicWorld(options: { care?: boolean } = { care: true }): Simulation {
  const seed = keep(Simulation.create(base()));
  const save = parseSave(bytes(seed));
  const shopSpace = Object.values(save.world.spaces!.spaces).sort((a, b) => a.id < b.id ? -1 : 1).find(s => s.access.includes('public') && save.world.buildings[s.buildingId]?.kind === 'shop')!;
  save.world.buildings[shopSpace.buildingId]!.kind = 'clinic';
  return keep(Simulation.fromSave(save, { services: true, ...(options.care ? { care: true as const } : {}) }));
}
function scene(sim: Simulation) {
  const def = Object.values(sim.world.services!.definitions)[0]!;
  const building = sim.world.buildings[def.buildingId]!;
  const entrance = Object.values(sim.world.spaces!.entrances).find(e => e.buildingId === building.id && e.from === null)!;
  const workers = [...building.employees].sort();
  const customers = Object.keys(sim.world.citizens).sort().filter(id => !building.employees.includes(id) && sim.world.life!.jobs[id]?.workplaceId !== building.id);
  expect(building.kind).toBe('clinic');
  expect(workers.length).toBeGreaterThan(1);
  return { def, building, entrance, workers, customers };
}
function arrive(sim: Simulation, actorId: string, entranceId?: string) {
  const building = sim.world.buildings[Object.values(sim.world.services!.definitions)[0]!.buildingId]!;
  expect(proposal(sim, [{ type: 'entity.move', actorId, to: { ...building.position }, reason: 'walking' }], `move:${actorId}`).rejected).toEqual([]);
  if (entranceId) expect(sim.spaces!.request([{ actorId, entranceId }])[0]).toMatchObject({ ok: true });
}
/** Worker at the clinic, customer inside its public space with money; the customer is not yet injured. */
function ready(sim: Simulation, withWorker = true) {
  const s = scene(sim), workerId = s.workers[0]!, customerId = s.customers[0]!;
  if (withWorker) arrive(sim, workerId);
  arrive(sim, customerId, s.entrance.id);
  const account = sim.world.citizens[customerId]!.accountId;
  if (balance(sim, account) < s.def.priceCents * 4) {
    expect(proposal(sim, [{ type: 'money.transfer', from: sim.world.player.accountId, to: account, amountCents: s.def.priceCents * 4, reason: 'fixture funds' }], 'fund').rejected).toEqual([]);
  }
  return { ...s, workerId, customerId, customerAccount: account };
}
const only = (sim: Simulation): Injury => { const all = injuries(sim); expect(all).toHaveLength(1); return all[0]!; };
/** Minutes a progress ledger must show with no treatment: elapsed awake time plus the extra credited while asleep. */
const untreatedProgress = (i: Injury) => (i.lastAt - i.startedAt) + i.restedMinutes / 2;

describe('15.5 injury, rest and clinic care through the headless runtime', () => {
  it('is off by default: no state, no API effect, and enabling it needs services', () => {
    const plain = keep(Simulation.create({ ...base(), services: true }));
    expect(plain.world.care).toBeUndefined();
    const old = bytes(plain);
    expect(plain.injure(Object.keys(plain.world.citizens)[0]!)).toMatchObject({ ok: false });
    expect(plain.requestCare(Object.keys(plain.world.citizens)[0]!)).toMatchObject({ ok: false });
    expect(bytes(plain)).toBe(old);
    expect(bytes(reload(plain))).toBe(old);
    // A care command cannot sneak in without the module.
    expect(proposal(plain, [{ type: 'care.injure', actorId: Object.keys(plain.world.citizens)[0]!, severity: 1 }]).rejected).toHaveLength(1);
    expect(() => Simulation.create({ ...base(), care: true })).toThrow(/services/i);
    const withCare = keep(Simulation.fromSave(parseSave(old), { care: true }));
    expect(withCare.world.care).toMatchObject({ version: 1, injuries: {}, stats: { injured: 0, healed: 0, closed: 0, treated: 0 } });
    expect(bytes(reload(withCare))).toBe(bytes(withCare));
    // Care on but nobody injured: ticking time changes nothing about citizens compared with care off.
    const off = keep(Simulation.create({ ...base(), services: true })), on = keep(Simulation.create({ ...base(), services: true, care: true }));
    off.advance(2 * 1440, { interruptible: false }); on.advance(2 * 1440, { interruptible: false });
    expect(on.world.citizens).toEqual(off.world.citizens);
    expect(on.world.time).toBe(off.world.time);
  });

  it('refuses a second open injury, a bad severity, the dead and the player, without state change', () => {
    const sim = clinicWorld();
    const [a, b] = Object.keys(sim.world.citizens).sort();
    expect(sim.injure(a!, 2)).toMatchObject({ ok: true });
    const before = bytes(sim);
    expect(sim.injure(a!, 1)).toMatchObject({ ok: false, reason: expect.stringMatching(/already has an open injury/i) });
    expect(sim.injure(b!, 4 as 1)).toMatchObject({ ok: false, reason: expect.stringMatching(/severity/i) });
    expect(sim.injure(sim.world.player.id)).toMatchObject({ ok: false });
    expect(sim.injure('nobody')).toMatchObject({ ok: false });
    expect(bytes(sim)).toBe(before);
    expect(proposal(sim, [{ type: 'citizen.die', citizenId: b!, cause: 'test' } as WorldCommand]).rejected).toEqual([]);
    expect(sim.injure(b!)).toMatchObject({ ok: false, reason: expect.stringMatching(/living/i) });
    assertWorldIntegrity(sim.world);
  });

  it('an injury lowers health at once, and an injured resident does not start work while a healthy twin does', () => {
    const run = (injure: boolean) => {
      const sim = clinicWorld();
      // The world starts at 07:00, before the 08:00-16:00 shift: nobody has started working yet.
      const subject = Object.keys(sim.world.citizens).sort().find(id => sim.world.life!.jobs[id] && sim.world.citizens[id]!.activity.kind !== 'working')!;
      expect(subject).toBeDefined();
      const health0 = sim.world.citizens[subject]!.health;
      if (injure) {
        expect(sim.injure(subject, 3)).toMatchObject({ ok: true });
        expect(sim.world.citizens[subject]!.health).toBe(health0 - 3 * CARE.healthPerSeverity);
      }
      const startedAt = sim.world.time;
      const working: number[] = []; let slept = 0, ticks = 0;
      for (let i = 0; i < 18 * 6; i++) {
        sim.advance(10, { interruptible: false });
        const c = sim.world.citizens[subject]!;
        const open = sim.world.care && injuries(sim).some(j => j.status === 'open');
        if (c.activity.kind === 'working' && c.activity.startedAt >= startedAt && (!injure || open)) working.push(sim.world.time);
        if (c.activity.kind === 'sleeping') slept++;
        ticks++;
      }
      return { sim, subject, working, slept, ticks, health0 };
    };
    const control = run(false), hurt = run(true);
    expect(control.subject).toBe(hurt.subject);
    expect(control.working.length).toBeGreaterThan(0); // the healthy resident does work in this window
    const injury = only(hurt.sim);
    expect(hurt.working.filter(t => t < (injury.endedAt ?? Infinity))).toEqual([]); // injured: never starts work while open
    expect(hurt.slept).toBeGreaterThan(control.slept); // rests instead
    expect(injury.restedMinutes).toBeGreaterThan(0);
    expect(hurt.sim.world.care!.stats.injured).toBe(1);
    assertWorldIntegrity(hurt.sim.world);
    expect(hurt.sim.bus.errors).toEqual([]);
  });

  it('rest progresses deterministically: awake minutes count once, asleep minutes twice, health follows, healing is final', () => {
    const run = () => {
      const sim = clinicWorld(), id = Object.keys(sim.world.citizens).sort()[3]!;
      const health0 = sim.world.citizens[id]!.health;
      expect(sim.injure(id, 3)).toMatchObject({ ok: true });
      const snaps: { time: number; progress: number; health: number }[] = [];
      let last = 0;
      for (let i = 0; i < 40 * 6; i++) {
        sim.advance(10, { interruptible: false });
        const i0 = only(sim);
        if (i0.progressMinutes !== last) { snaps.push({ time: sim.world.time, progress: i0.progressMinutes, health: sim.world.citizens[id]!.health }); last = i0.progressMinutes; }
        if (i0.status !== 'open') break;
        // Ledger identity at every settlement: progress = elapsed + the extra earned asleep.
        expect(i0.progressMinutes).toBe(untreatedProgress(i0));
        expect(i0.lastAt % CARE.tickMinutes).toBe(0);
        expect(sim.world.citizens[id]!.health).toBe(Math.max(0, i0.healthBefore - Math.ceil(i0.lostHealth * (i0.needMinutes - i0.progressMinutes) / i0.needMinutes)));
      }
      const done = only(sim);
      return { sim, id, health0, done, snaps };
    };
    const a = run(), b = run();
    expect(a.done.status).toBe('healed');
    expect(a.done.restedMinutes).toBeGreaterThan(0);
    expect(a.done.endedAt! - a.done.startedAt).toBeLessThan(a.done.needMinutes); // rest made it faster than waking time alone
    expect(a.done.progressMinutes).toBeGreaterThanOrEqual(a.done.needMinutes);
    expect(a.sim.world.citizens[a.id]!.health).toBe(a.health0);
    expect(a.snaps).toEqual(b.snaps); // same seed, same ledger
    expect(bytes(a.sim)).toBe(bytes(b.sim));
    expect(a.sim.world.care!.stats).toMatchObject({ injured: 1, healed: 1, closed: 0, treated: 0 });
    // Healed means final: no more ticks and no later credit.
    const stable = bytes(a.sim);
    expect(a.sim.scheduler.hasTask('care:recover')).toBe(false);
    a.sim.advance(1, { interruptible: false });
    expect(only(a.sim)).toEqual(a.done);
    void stable;
  });

  it('attends an injured resident with a real clinic service: eligible worker and place, one charge, one treatment', () => {
    const sim = clinicWorld();
    const s = ready(sim);
    expect(sim.injure(s.customerId, 3)).toMatchObject({ ok: true });
    const injury0 = only(sim);
    const customerBefore = balance(sim, s.customerAccount);
    const result = sim.requestCare(s.customerId, s.workerId);
    expect(result.ok, result.reason).toBe(true);
    const bookingId = result.bookingId!;
    expect(sim.world.services!.bookings[bookingId]).toMatchObject({ customerId: s.customerId, workerId: s.workerId, buildingId: s.building.id, spaceId: s.def.spaceId, priceCents: s.def.priceCents });
    // Booked is not treated, and nothing was charged.
    expect(only(sim).treatedAt).toBeUndefined();
    expect(only(sim).progressMinutes).toBe(0);
    expect(balance(sim, s.customerAccount)).toBe(customerBefore);
    const start = sim.world.time;
    sim.advance(1 + s.def.durationMinutes, { interruptible: false });
    const end = start + s.def.durationMinutes;
    expect(sim.world.services!.bookings[bookingId]).toMatchObject({ status: 'completed', chargedCents: s.def.priceCents, endedAt: end });
    const treated = only(sim);
    expect(treated).toMatchObject({ treatedBy: bookingId, treatedAt: end, status: 'open' });
    expect(charges(sim, bookingId)).toHaveLength(1);
    expect(balance(sim, s.customerAccount)).toBe(customerBefore - s.def.priceCents);
    const credit = Math.ceil(injury0.needMinutes * CARE.treatmentShare);
    expect(sim.world.care!.stats).toMatchObject({ injured: 1, treated: 1 });
    // A second completed service for the same injury charges normally (15.4) but never treats twice.
    expect(sim.requestCare(s.customerId, s.workerId)).toMatchObject({ ok: false, reason: expect.stringMatching(/already treated/i) });
    arrive(sim, s.workers[1]!);
    expect(proposal(sim, [{ type: 'citizen.update', citizenId: s.workers[1]!, patch: { activity: { kind: 'idle', startedAt: sim.world.time, until: sim.world.time } } }], 'free').rejected).toEqual([]);
    const again = sim.bookService({ customerId: s.customerId, workerId: s.workers[1]! });
    expect(again.ok, again.reason).toBe(true);
    sim.advance(1 + s.def.durationMinutes, { interruptible: false });
    expect(sim.world.services!.bookings[again.bookingId!]).toMatchObject({ status: 'completed' });
    sim.advance(CARE.tickMinutes, { interruptible: false });
    const final = injuries(sim).find(i => i.id === injury0.id)!;
    expect(final.status).toBe('open');
    // The single credit is exactly half of the work needed, on top of elapsed time and rest.
    expect(final.treatedBy).toBe(bookingId);
    expect(final.progressMinutes - credit).toBe(untreatedProgress(final));
    expect(sim.world.care!.stats.treated).toBe(1);
    expect(charges(sim, bookingId)).toHaveLength(1);
    expect(sim.world.transactions.filter(t => t.reason.startsWith('Service: '))).toHaveLength(2);
    assertWorldIntegrity(sim.world);
    expect(sim.bus.errors).toEqual([]);
  });

  it('treatment can finish the healing and the actor then recovers fully; a treated and an untreated twin differ only by the credit', () => {
    const run = (severity: 1 | 2 | 3, treat: boolean) => {
      const sim = clinicWorld(), s = ready(sim);
      sim.injure(s.customerId, severity);
      if (treat) expect(sim.requestCare(s.customerId, s.workerId).ok).toBe(true);
      sim.advance(3 * 60, { interruptible: false });
      return { sim, s, injury: only(sim) };
    };
    const hurt = run(1, true), plain = run(1, false);
    expect(hurt.injury.status).toBe('healed'); // 240 of 480 credited at once, the rest by time
    expect(hurt.sim.world.citizens[hurt.s.customerId]!.health).toBe(hurt.injury.healthBefore);
    expect(hurt.injury.endedAt!).toBeLessThan(plain.injury.endedAt ?? Infinity);
    expect(plain.injury.status).toBe('open');
    expect(hurt.sim.world.care!.stats).toMatchObject({ healed: 1, treated: 1 });
  });

  it('a cancelled, interrupted or no-show attendance neither treats nor charges, and the injury stays open and recoverable', () => {
    const sim = clinicWorld();
    const s = ready(sim);
    sim.injure(s.customerId, 3);
    // cancelled while active
    const a = sim.requestCare(s.customerId, s.workerId).bookingId!;
    sim.advance(1, { interruptible: false });
    expect(sim.world.services!.bookings[a]!.status).toBe('active');
    expect(sim.cancelService(a)).toMatchObject({ ok: true });
    expect(sim.world.services!.bookings[a]).toMatchObject({ status: 'cancelled', chargedCents: 0 });
    expect(only(sim).treatedAt).toBeUndefined();
    expect(sim.world.care!.stats.treated).toBe(0);
    // interrupted: the customer walks out of the clinic mid-service
    const b = sim.requestCare(s.customerId, s.workerId).bookingId!;
    sim.advance(1, { interruptible: false });
    expect(sim.world.services!.bookings[b]!.status).toBe('active');
    expect(sim.spaces!.exit(s.customerId)).toMatchObject({ ok: true });
    expect(sim.world.services!.bookings[b]).toMatchObject({ status: 'cancelled', reason: 'interrupted', chargedCents: 0 });
    sim.advance(s.def.durationMinutes + 5, { interruptible: false });
    expect(sim.world.services!.bookings[b]!.status).toBe('cancelled'); // returning later does not revive it
    // no-show: booked for later, the customer never gets back inside
    const c = sim.requestCare(s.customerId, s.workerId);
    expect(c.ok).toBe(true);
    sim.advance(s.def.graceMinutes + s.def.durationMinutes + 5, { interruptible: false });
    expect(sim.world.services!.bookings[c.bookingId!]!.status).toBe('cancelled');
    expect(sim.world.transactions.filter(t => t.reason.startsWith('Service: '))).toHaveLength(0);
    const injury = only(sim);
    expect(injury).toMatchObject({ status: 'open' });
    expect(injury.treatedAt).toBeUndefined();
    expect(injury.progressMinutes).toBeGreaterThan(0); // recovery by time/rest still went on
    // ... and a later, real attendance still treats exactly once.
    arrive(sim, s.customerId, s.entrance.id);
    const d = sim.requestCare(s.customerId, s.workerId);
    expect(d.ok, d.reason).toBe(true);
    sim.advance(1 + s.def.durationMinutes, { interruptible: false });
    expect(only(sim).treatedBy).toBe(d.bookingId);
    expect(sim.world.care!.stats.treated).toBe(1);
    expect(sim.world.transactions.filter(t => t.reason.startsWith('Service: '))).toHaveLength(1);
    assertWorldIntegrity(sim.world);
  });

  it('refuses care when nothing eligible exists: no injury, no available worker, funds, no clinic service, non-clinic place', () => {
    const sim = clinicWorld();
    const s = ready(sim, false); // the clinic worker is not at the workplace
    expect(sim.requestCare(s.customerId)).toMatchObject({ ok: false, reason: expect.stringMatching(/no open injury/i) });
    sim.injure(s.customerId, 2);
    const before = bytes(sim);
    expect(sim.requestCare(s.customerId, s.workers[1]!)).toMatchObject({ ok: false, reason: expect.stringMatching(/not at the workplace/i) });
    expect(sim.requestCare(s.customerId, s.customers[1]!)).toMatchObject({ ok: false, reason: expect.stringMatching(/not eligible/i) }); // not an employee
    expect(bytes(sim)).toBe(before);
    arrive(sim, s.workerId);
    // cannot afford it
    const broke = s.customerAccount;
    const have = balance(sim, broke);
    expect(proposal(sim, [{ type: 'money.transfer', from: broke, to: sim.world.player.accountId, amountCents: have, reason: 'fixture drain' }], 'drain').rejected).toEqual([]);
    expect(sim.requestCare(s.customerId, s.workerId)).toMatchObject({ ok: false, reason: expect.stringMatching(/afford/i) });
    // A shop is not a clinic: its attendance charges but never treats.
    const shop = keep(Simulation.create({ ...base(), services: true, care: true }));
    const shopScene = (() => { const def = Object.values(shop.world.services!.definitions)[0]!; return { def, kind: shop.world.buildings[def.buildingId]!.kind }; })();
    expect(shopScene.kind).toBe('shop');
    const someone = Object.keys(shop.world.citizens).sort()[0]!;
    shop.injure(someone, 1);
    expect(shop.requestCare(someone)).toMatchObject({ ok: false, reason: expect.stringMatching(/no clinic service/i) });
  });

  it('survives save/reload in the middle of an injury and in the middle of an attendance, identical to an uninterrupted run, with one treatment', () => {
    const setup = () => { const sim = clinicWorld(), s = ready(sim); sim.injure(s.customerId, 3); return { sim, s }; };
    const finish = (sim: Simulation, minutes: number) => { sim.advance(minutes, { interruptible: false }); return bytes(sim); };
    // injury only
    const c1 = setup(); const continuous1 = finish(c1.sim, 400);
    const r1 = setup(); r1.sim.advance(95, { interruptible: false });
    const mid1 = reload(r1.sim); expect(only(mid1).lastAt).toBe(only(r1.sim).lastAt);
    expect(finish(mid1, 305)).toBe(continuous1);
    // attendance: reloaded while active, one minute before completion, and right after the single treatment
    const book = (x: ReturnType<typeof setup>) => x.sim.requestCare(x.s.customerId, x.s.workerId).bookingId!;
    const c2 = setup(); const id = book(c2); const continuous2 = finish(c2.sim, 400);
    const target = c2.sim.world.time;
    const r2 = setup(); expect(book(r2)).toBe(id); r2.sim.advance(10, { interruptible: false });
    const endsAt = r2.sim.world.services!.bookings[id]!.endsAt!;
    expect(r2.sim.world.services!.bookings[id]!.status).toBe('active');
    let mid = reload(r2.sim);
    mid.advance(endsAt - mid.world.time - 1, { interruptible: false });
    expect(mid.world.services!.bookings[id]!.status).toBe('active');
    expect(only(mid).treatedAt).toBeUndefined();
    mid = reload(mid);
    mid.advance(1, { interruptible: false });
    expect(mid.world.services!.bookings[id]!.status).toBe('completed');
    expect(only(mid).treatedBy).toBe(id);
    mid = reload(mid);
    expect(finish(mid, target - mid.world.time)).toBe(continuous2);
    expect(mid.world.care!.stats).toMatchObject({ injured: 1, treated: 1 });
    expect(charges(mid, id)).toHaveLength(1);
    assertWorldIntegrity(mid.world);
  });

  it('a redelivered settlement credits nothing twice, and a death closes the injury without a credit', () => {
    const sim = clinicWorld(), id = Object.keys(sim.world.citizens).sort()[5]!;
    sim.injure(id, 3);
    sim.advance(70, { interruptible: false });
    const now = sim.world.time, first = only(sim);
    const rate = sim.world.citizens[id]!.activity.kind === 'sleeping' ? CARE.restRate : 1;
    // Three settlements at the same minute (a redelivery) credit the 70 - lastAt minutes once.
    const settle = { type: 'care.settle' as const, injuryId: first.id };
    expect(proposal(sim, [settle, settle, settle], 'dup').rejected).toEqual([]);
    const settled = only(sim);
    expect(settled.lastAt).toBe(now);
    expect(settled.progressMinutes).toBe(first.progressMinutes + (now - first.lastAt) * rate);
    expect(proposal(sim, [settle], 'dup2').rejected).toEqual([]);
    expect(only(sim)).toEqual(settled);
    expect(proposal(sim, [{ type: 'care.settle', injuryId: 'injury:999999' }], 'unknown').rejected).toHaveLength(1);
    expect(proposal(sim, [{ type: 'citizen.die', citizenId: id, cause: 'test' } as WorldCommand]).rejected).toEqual([]);
    sim.advance(CARE.tickMinutes * 2, { interruptible: false });
    expect(only(sim)).toMatchObject({ status: 'closed', progressMinutes: settled.progressMinutes });
    expect(sim.world.care!.stats).toMatchObject({ injured: 1, closed: 1, healed: 0 });
    assertWorldIntegrity(sim.world);
  });
});
