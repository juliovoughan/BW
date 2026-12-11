import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { assertWorldIntegrity, householdPantryId, parseSave, serializeSave, type HouseholdCommand } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';

const seed = 'phase151-households';
const population = 300;
let sim = Simulation.create({ seed, population, workload: 'phase13', households: true });
const counts: Record<string, number> = {};
const initialTime = sim.world.time;
const command = (input: HouseholdCommand, expected = true) => {
  const result = sim.household(input);
  assert.equal(result.ok, expected, result.reason);
  const key = expected ? input.type : 'refused';
  counts[key] = (counts[key] ?? 0) + 1;
};

function exercise() {
  let world = sim.world;
  const [founder, guest, outsider] = world.buildings['home-coast-0001']!.residents;
  assert.ok(founder && guest && outsider);
  const home = world.buildings[world.citizens[founder]!.homeId]!;
  const eta = [founder, guest].map(id => {
    const trip = sim.mobility!.travel(id, home.position, 'home', home.id);
    assert.ok(trip.ok, trip.reason);
    return trip.durationMinutes!;
  });
  sim.advance(Math.max(...eta), { interruptible: false });
  const stock = (owner: string) => world.life!.inventories[owner]?.bread ?? 0;
  command({ type: 'household.create', actorId: founder });
  command({ type: 'household.create', actorId: outsider });
  const householdId = world.households!.membership[founder]!;
  const otherId = world.households!.membership[outsider]!;
  const pantry = householdPantryId(householdId);
  const total = () => stock(founder) + stock(guest) + stock(pantry);
  const before = total(), guestBefore = stock(guest);
  const join = () => {
    command({ type: 'household.invite', actorId: founder, guestId: guest });
    command({ type: 'household.join', actorId: guest, householdId });
  };
  const withdraw = { type: 'household.withdraw', actorId: guest, goodId: 'bread', quantity: 1 } as const;
  command({ type: 'household.store', actorId: founder, goodId: 'bread', quantity: 2 });
  command(withdraw, false);
  join();
  command(withdraw);
  command({ type: 'household.leave', actorId: guest });
  command(withdraw, false);
  command({ type: 'household.invite', actorId: outsider, guestId: guest });
  command({ type: 'household.join', actorId: guest, householdId: otherId });
  command(withdraw, false);
  command({ type: 'household.leave', actorId: guest });
  const inUseSha256 = reload();
  world = sim.world;
  assert.equal(stock(pantry), 1);
  assert.equal(world.households!.membership[guest], undefined);
  join();
  command(withdraw);
  assert.equal(total(), before);
  assert.equal(stock(guest), guestBefore + 2);
  assert.equal(stock(pantry), 0);
  return { minute: world.time, transferredUnits: 2, personalAndCommonTotal: before, inUseSha256 };
}

const sha = (bytes: string) => createHash('sha256').update(bytes).digest('hex');
function reload() {
  const bytes = serializeSave(sim.snapshot());
  const saved = Simulation.fromSave(parseSave(bytes));
  assert.equal(serializeSave(saved.snapshot()), bytes);
  sim.dispose();
  sim = saved;
  return sha(bytes);
}

try {
  const transfers = exercise();
  let midpointSha256: string | undefined;
  for (let day = 1; day <= 15; day++) {
    const next = initialTime + day * 1440;
    sim.advance(next - sim.world.time, { interruptible: false });
    assert.equal(sim.world.time, next);
    assertWorldIntegrity(sim.world);
    assert.deepEqual(sim.bus.errors, []);
    if (day === 7) midpointSha256 = reload();
  }
  assert.equal(Object.keys(sim.world.households!.groups).length, 2);
  const finalSha256 = reload();
  console.log(JSON.stringify({ seed, population, workload: 'phase13', days: 15, minutes: 21600,
    transfers, counts, midpointSha256, finalSha256, canonicalReloads: 3, integrityChecks: 15, busErrors: 0 }, null, 2));
} finally { sim.dispose(); }
