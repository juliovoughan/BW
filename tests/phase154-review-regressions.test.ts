import { afterEach, describe, expect, it } from 'vitest'; import { serializeSave, type WorldCommand } from '@blackwater/core'; import { Simulation, type SimulationOptions } from '@blackwater/simulation';  const sessions: Simulation[] = []; const keep = (sim: Simulation): Simulation => { sessions.push(sim); return sim; }; afterEach(() => { for (const sim of sessions.splice(0)) sim.dispose(); });  const create = (options: Partial<SimulationOptions> = {}) =>   keep(Simulation.create({ seed: 'phase154-services', population: 30, workload: 'phase13', spaces: true, services: true, ...options })); const bytes = (sim: Simulation) => serializeSave(sim.snapshot()); const proposal = (sim: Simulation, commands: WorldCommand[], id = 'fixture') => sim.resolver.resolve([{ id, source: 'fixture', priority: 100, commands }]); const balance = (sim: Simulation, accountId: string) => sim.world.accounts[accountId]!.balanceCents; const charges = (sim: Simulation, bookingId: string) => sim.world.transactions.filter(t => t.reason === `Service: ${bookingId}`);  /** The service, its building and a cast of existing citizens: employees of that building and non-employee customers. */ function scene(sim: Simulation) {   const def = Object.values(sim.world.services!.definitions)[0]!;   const building = sim.world.buildings[def.buildingId]!;   const entrance = Object.values(sim.world.spaces!.entrances).find(e => e.buildingId === building.id && e.from === null)!;   const workers = [...building.employees].sort();   const customers = Object.keys(sim.world.citizens).sort().filter(id => !building.employees.includes(id) && sim.world.life!.jobs[id]?.workplaceId !== building.id);   expect(workers.length).toBeGreaterThan(1);   return { def, building, entrance, workers, customers }; } /** Puts an actor physically at the building (a real entity.move) and, optionally, through its door. */ function arrive(sim: Simulation, actorId: string, entranceId?: string) {   const building = sim.world.buildings[Object.values(sim.world.services!.definitions)[0]!.buildingId]!;   expect(proposal(sim, [{ type: 'entity.move', actorId, to: { ...building.position }, reason: 'walking' }], `move:${actorId}`).rejected).toEqual([]);   if (entranceId) expect(sim.spaces!.request([{ actorId, entranceId }])[0]).toMatchObject({ ok: true }); } function ready(sim: Simulation, workerIndex = 0, customerIndex = 0) {   const s = scene(sim), workerId = s.workers[workerIndex]!, customerId = s.customers[customerIndex]!;   arrive(sim, workerId); arrive(sim, customerId, s.entrance.id);   const account = sim.world.citizens[customerId]!.accountId;   if (balance(sim, account) < s.def.priceCents * 4) {     expect(proposal(sim, [{ type: 'money.transfer', from: sim.world.player.accountId, to: account, amountCents: s.def.priceCents * 4, reason: 'fixture funds' }], 'fund').rejected).toEqual([]);   }   return { ...s, workerId, customerId, customerAccount: account }; }

describe('Astra 15.4 review probes', () => {
  it('rejects close-then-book in one proposal without mutating state', () => {
    const sim = create(), s = ready(sim);
    const before = bytes(sim);
    const result = proposal(sim, [{ type: 'space.door', entranceId: s.entrance.id, open: false },
      { type: 'service.book', serviceId: s.def.id, scheduledAt: sim.world.time,
        customerId: s.customerId, workerId: s.workerId }], 'review:door-book');
    console.log(JSON.stringify({ case:'close_then_book', rejected:result.rejected.length, open:sim.world.spaces!.entrances[s.entrance.id]!.open, bookings:sim.world.services!.stats.booked }));
    expect(result.rejected).toHaveLength(1);
    expect(bytes(sim)).toBe(before);
  });
  it('counts an occupant now despite their non-overlapping future reservation', () => {
    const sim = create({ spaces: { storeCapacity: 2 } }), s = ready(sim);
    arrive(sim,s.workerId,s.entrance.id);
    expect(sim.spaces!.occupancy()[s.def.spaceId]).toBe(2);
    const future = sim.bookService({ customerId:s.customerId,workerId:s.workerId,scheduledAt:sim.world.time+120 });
    expect(future.ok, future.reason).toBe(true);
    const third = s.customers[2]!;
    arrive(sim, third);
    const account=sim.world.citizens[third]!.accountId;
    if(balance(sim,account)<s.def.priceCents) expect(proposal(sim,[{type:'money.transfer',from:sim.world.player.accountId,to:account,amountCents:s.def.priceCents,reason:'fixture'}]).rejected).toEqual([]);
    const current=sim.bookService({customerId:third,workerId:s.workerId});
    console.log(JSON.stringify({ case:'full_with_future_reservation', occupancy:sim.spaces!.occupancy()[s.def.spaceId],future:future.ok,current:current.ok,reason:current.reason }));
    expect(current).toMatchObject({ok:false,reason:expect.stringMatching(/full/i)});
  });
  it('does not charge a client who exits and re-enters during the booking', () => {
    const sim=create(),s=scene(sim), worker=s.workers[0]!, player=sim.world.player.id;
    arrive(sim,worker); arrive(sim,player,s.entrance.id);
    const b=sim.bookService({customerId:player,workerId:worker});
    expect(b.ok,b.reason).toBe(true);
    const id=b.bookingId!;
    expect(sim.startService(id).ok).toBe(true);
    const until=sim.world.services!.bookings[id]!.endsAt!;
    expect(sim.spaces!.exit(player).ok).toBe(true);
    sim.advance(5,{interruptible:false});
    expect(sim.spaces!.request([{actorId:player,entranceId:s.entrance.id}])[0]).toMatchObject({ok:true});
    sim.advance(until-sim.world.time,{interruptible:false});
    const result=sim.world.services!.bookings[id]!;
    console.log(JSON.stringify({case:'exit_return',status:result.status,charges:charges(sim,id).length,chargedCents:result.chargedCents}));
    expect(charges(sim,id)).toHaveLength(0);
    expect(result.status).toBe('cancelled');
  });
  it('releases the service-specific activity extension on cancellation', () => {
    const sim=create(),s=ready(sim);
    const at=sim.world.time;
    expect(proposal(sim,[{type:'citizen.update',citizenId:s.workerId,patch:{activity:{kind:'idle',startedAt:at,until:at}}}]).rejected).toEqual([]);
    const b=sim.bookService({customerId:s.customerId,workerId:s.workerId});
    expect(b.ok,b.reason).toBe(true);
    expect(sim.startService(b.bookingId!).ok).toBe(true);
    const extended=sim.world.citizens[s.workerId]!.activity.until;
    expect(extended).toBeGreaterThan(at);
    expect(sim.cancelService(b.bookingId!,'worker').ok).toBe(true);
    const final=sim.world.citizens[s.workerId]!;
    console.log(JSON.stringify({case:'cancel_activity',at,extended,after:final.activity.until,nextDecisionAt:final.nextDecisionAt,charged:charges(sim,b.bookingId!).length}));
    expect(final.activity.until).toBe(at);
  });
});
