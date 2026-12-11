import { afterEach, describe, expect, it } from 'vitest';
import { assertWorldIntegrity, householdPantryId, pantryInventoryId, parseSave, serializeSave, type HouseholdCommand, type WorldCommand } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';

const first = 'npc-00001', second = 'npc-00002', third = 'npc-00003';
const simulations: Simulation[] = [];
const keep = (s: Simulation) => { simulations.push(s); return s; };
afterEach(() => { for (const sim of simulations.splice(0)) sim.dispose(); });
const create = () => keep(Simulation.create({ seed: 'phase151-households', population: 30, workload: 'phase13', households: true }));
const bytes = (s: Simulation) => serializeSave(s.snapshot());
const command = (s: Simulation, input: HouseholdCommand) => {
  const result = s.household(input);
  expect(result.ok, result.reason).toBe(true);
};
const stage = (s: Simulation, ...commands: WorldCommand[]) =>
  s.resolver.resolve([{ id: `fixture:${s.world.revision}`, source: 'fixture', priority: 100, commands }]);
const stock = (s: Simulation, id: string) => s.world.life!.inventories[id]?.bread ?? 0;
const transfer = (type: 'household.store' | 'household.withdraw', actorId: string, quantity = 1) =>
  ({ type, actorId, goodId: 'bread', quantity });
function atHome(s: Simulation, id: string) {
  const home = s.world.buildings[s.world.citizens[id]!.homeId]!;
  expect(stage(s, { type: 'entity.move', actorId: id, to: home.position, reason: 'Fixture starts at its home' }).rejected).toEqual([]);
}
function found(s: Simulation, id = first) {
  command(s, { type: 'household.create', actorId: id });
  return s.world.households!.membership[id]!;
}
function join(s: Simulation, householdId: string, guestId = second) {
  command(s, { type: 'household.invite', actorId: first, guestId });
  command(s, { type: 'household.join', actorId: guestId, householdId });
}

describe('15.1 households through the shared runtime', () => {
  it('is opt-in, upgrades detached saves, and preserves default and configured saves byte for byte', () => {
    const plain = keep(Simulation.create({ population: 8, seed: 'phase151-households' }));
    const old = keep(Simulation.create({ workload: 'phase13', population: 8, seed: 'phase151-households' }));
    expect(plain.world.simulationConfig?.workload).toBe('phase04');
    for (const sim of [plain, old]) {
      expect(sim.world.households).toBeUndefined();
      expect(bytes(keep(Simulation.fromSave(parseSave(bytes(sim)))))).toBe(bytes(sim));
      expect(sim.household({ type: 'household.create', actorId: first }).ok).toBe(false);
    }
    expect(() => Simulation.fromSave(plain.snapshot(), { households: true })).toThrow(/Phase11/);
    const input = old.snapshot(), saved = serializeSave(input);
    const enabled = keep(Simulation.fromSave(input, { households: true }));
    expect(serializeSave(input)).toBe(saved);
    expect(enabled.world.households?.membership).toEqual({});
    expect(bytes(keep(Simulation.fromSave(parseSave(bytes(enabled)))))).toBe(bytes(enabled));
  });

  it('requires explicit invitation and physical access, and preserves owner, lots and total stock', () => {
    const s = create(), id = found(s), common = householdPantryId(id);
    const accounts = JSON.stringify(s.world.accounts), buildings = JSON.stringify(s.world.buildings);
    const coResident = s.world.citizens[second]!.homeId;
    expect(coResident).toBe(s.world.citizens[first]!.homeId);
    expect(s.household({ type: 'household.join', actorId: second, householdId: id }).ok).toBe(false);
    expect(s.household(transfer('household.store', first)).ok).toBe(false);
    for (const actor of [first, second, third]) atHome(s, actor);
    join(s, id);
    expect(s.world.households!.invitations[second]).toBeUndefined();
    const personalPantry = pantryInventoryId(first, coResident);
    expect(stage(s, { type: 'pantry.store', actorId: first, goodId: 'bread', quantity: 1 }).rejected).toEqual([]);
    const lot = s.world.life!.foodShelfLife!.lots[first]!.bread![0]!;
    const total = () => [first, second, common, personalPantry].reduce((n, owner) => n + stock(s, owner), 0);
    const before = total();
    command(s, transfer('household.store', first));
    expect(s.world.life!.foodShelfLife!.lots[common]?.bread).toEqual([expect.arrayContaining([lot[0]])]);
    const refused = bytes(s);
    expect(s.household(transfer('household.withdraw', third)).ok).toBe(false);
    expect(stage(s, { type: 'food.transfer', fromId: common, toId: third, goodId: 'bread', quantity: 1 }).rejected).toHaveLength(1);
    expect(stage(s, { type: 'goods.adjust', ownerId: common, goodId: 'bread', delta: -1, reason: 'Unprivileged stock debit' }).rejected).toHaveLength(1);
    expect(bytes(s)).toBe(refused);
    command(s, transfer('household.withdraw', second));
    expect(total()).toBe(before);
    expect(stock(s, personalPantry)).toBe(1);
    expect(s.world.life!.inventories[common]).toBeUndefined();
    expect(s.world.life!.foodShelfLife!.lots[common]).toBeUndefined();
    expect(JSON.stringify(s.world.accounts)).toBe(accounts);
    expect(JSON.stringify(s.world.buildings)).toBe(buildings);
    assertWorldIntegrity(s.world);
  });

  it('shares four physical units between distinct groups at one house, including empty groups', () => {
    const s = create(), groupA = found(s, first), groupB = found(s, second);
    const commonA = householdPantryId(groupA), commonB = householdPantryId(groupB);
    const home = s.world.citizens[first]!.homeId;
    expect(s.world.citizens[second]!.homeId).toBe(home);
    expect(groupA).not.toBe(groupB);
    for (const actor of [first, second]) atHome(s, actor);
    expect(stage(s, ...[first, second].map(ownerId => ({
      type: 'goods.adjust' as const, ownerId, goodId: 'bread', delta: 4, reason: 'Stock for capacity fixture',
    }))).rejected).toEqual([]);
    const personal = pantryInventoryId(first, home);
    expect(stage(s, { type: 'pantry.store', actorId: first, goodId: 'bread', quantity: 1 }).rejected).toEqual([]);
    const total = () => [first, second, commonA, commonB, personal].reduce((n, owner) => n + stock(s, owner), 0);
    const initialTotal = total(), empty = bytes(s);
    const batch = stage(s, transfer('household.store', first, 3), transfer('household.store', second, 2));
    expect(batch.rejected[0]).toMatchObject({ reason: expect.stringMatching(/capacity/i) });
    expect(bytes(s) === empty).toBe(true);

    command(s, transfer('household.store', first, 3));
    const before = bytes(s);
    expect(s.household(transfer('household.store', second, 2))).toMatchObject({ ok: false, reason: expect.stringMatching(/capacity/i) });
    expect(bytes(s) === before).toBe(true);
    command(s, transfer('household.store', second));
    expect([stock(s, commonA), stock(s, commonB)]).toEqual([3, 1]);
    expect(s.household(transfer('household.withdraw', second, 2)).reason).toMatch(/insufficient/i);
    command(s, { type: 'household.leave', actorId: first });
    const full = bytes(s);
    expect(s.household(transfer('household.store', second)).reason).toMatch(/capacity/i);
    expect(bytes(s) === full).toBe(true);
    command(s, { type: 'household.join', actorId: first, householdId: groupA });
    expect(stage(s, transfer('household.withdraw', first), transfer('household.store', second)).rejected).toEqual([]);
    expect([stock(s, commonA), stock(s, commonB), stock(s, personal)]).toEqual([2, 2, 1]);
    expect(total()).toBe(initialTotal);
    expect(bytes(keep(Simulation.fromSave(parseSave(bytes(s))))) === bytes(s)).toBe(true);
  });

  it('loads an old over-capacity house intact and accepts deposits only when there is space', () => {
    const s = create(), home = s.world.citizens[first]!.homeId;
    const other = Object.values(s.world.citizens).find(c => c.homeId !== home)!.id;
    const groupA = found(s), groupB = found(s, other);
    const commonA = householdPantryId(groupA), commonB = householdPantryId(groupB);
    for (const actor of [first, other]) {
      atHome(s, actor);
      expect(stage(s, { type: 'goods.adjust', ownerId: actor, goodId: 'bread', delta: 4, reason: 'Stock for legacy fixture' }).rejected).toEqual([]);
    }
    command(s, transfer('household.store', first, 3));
    command(s, transfer('household.store', other, 2));
    command(s, { type: 'household.leave', actorId: other });
    const legacy = s.snapshot();
    // Recreate two old, independently capped compartments at one address.
    legacy.world.households!.groups[groupB]!.homeId = home;
    const canonical = serializeSave(legacy), restored = keep(Simulation.fromSave(parseSave(canonical)));
    expect(bytes(restored) === canonical).toBe(true);
    expect([stock(restored, commonA), stock(restored, commonB)]).toEqual([3, 2]);
    expect(restored.household(transfer('household.store', first))).toMatchObject({ ok: false, reason: expect.stringMatching(/capacity/i) });
    expect(bytes(restored) === canonical).toBe(true);
    command(restored, transfer('household.withdraw', first));
    const four = bytes(restored);
    expect(restored.household(transfer('household.store', first))).toMatchObject({ ok: false, reason: expect.stringMatching(/capacity/i) });
    expect(bytes(restored) === four).toBe(true);
    command(restored, transfer('household.withdraw', first));
    command(restored, transfer('household.store', first));
    expect([stock(restored, commonA), stock(restored, commonB)]).toEqual([2, 2]);
    expect(restored.world.life!.foodShelfLife!.lots[commonB]).toEqual(legacy.world.life!.foodShelfLife!.lots[commonB]);
    assertWorldIntegrity(restored.world);
  });

  it('lets the player use the pantry from the home entrance after a real walking order', () => {
    const s = create(), actor = s.world.player, group = found(s, actor.id);
    const home = s.world.buildings[s.world.life!.profiles[actor.id]!.homeId!]!;
    const doorstep = { ...home.position, y: home.position.y + home.height / 2 + 12 };
    expect(s.movePlayer(doorstep).ok).toBe(true);
    expect(s.world.player.position).toEqual(doorstep);
    expect(stock(s, actor.id)).toBeGreaterThan(0);
    const before = stock(s, actor.id);
    command(s, transfer('household.store', actor.id));
    expect(stock(s, householdPantryId(group))).toBe(1);
    command(s, transfer('household.withdraw', actor.id));
    expect(stock(s, actor.id)).toBe(before);
    const consumed = s.world.life!.stats.consumed;
    expect(s.economy.consume(actor.id, 'bread').ok).toBe(true);
    expect(stock(s, actor.id)).toBe(before - 1);
    expect(s.world.life!.stats.consumed).toBe(consumed + 1);
  });

  it('moves a resident through property without teleporting stock, and requires re-entry after returning', () => {
    const s = create(), id = found(s), common = householdPantryId(id);
    atHome(s, first); atHome(s, second);
    join(s, id);
    command(s, transfer('household.store', first, 2));
    const c = s.world.citizens[second]!, oldHome = c.homeId, position = structuredClone(c.position);
    const target = Object.values(s.world.buildings).find(b => b.kind === 'home' && b.id !== oldHome
      && b.id !== s.world.life!.profiles[s.world.player.id]?.homeId && b.residents.length < b.capacity)!;
    const personal = stock(s, second);
    expect(s.property!.command({ type: 'property.move', actorId: second, buildingId: target.id }).ok).toBe(true);
    expect(s.world.citizens[second]!.position).toEqual(position);
    expect(s.world.households!.membership[second]).toBeUndefined();
    expect(stock(s, second)).toBe(personal);
    expect(stock(s, common)).toBe(2);
    expect(s.household(transfer('household.withdraw', second)).ok).toBe(false);
    expect(s.property!.command({ type: 'property.move', actorId: second, buildingId: oldHome }).ok).toBe(true);
    expect(s.household(transfer('household.withdraw', second)).ok).toBe(false);
    join(s, id);
    command(s, transfer('household.withdraw', second));
    expect(stock(s, common)).toBe(1);
    expect(stock(s, second)).toBe(personal + 1);
    expect(bytes(keep(Simulation.fromSave(parseSave(bytes(s)))))).toBe(bytes(s));
  });

  it('rolls back membership, IDs, pantry lots and property moves in a rejected proposal', () => {
    const s = create();
    const snapshot = bytes(s);
    const invalid: WorldCommand = { type: 'money.transfer', from: 'missing', to: 'treasury', amountCents: 1, reason: 'Reject the proposal' };
    expect(stage(s, { type: 'household.create', actorId: first }, invalid).rejected).toHaveLength(1);
    expect(bytes(s)).toBe(snapshot);
    const id = found(s);
    join(s, id);
    atHome(s, first); atHome(s, second);
    command(s, transfer('household.store', first));
    const before = bytes(s);
    expect(stage(s, transfer('household.withdraw', second), { type: 'household.leave', actorId: second }, invalid).rejected).toHaveLength(1);
    expect(bytes(s)).toBe(before);
    const target = Object.values(s.world.buildings).find(b => b.kind === 'home' && b.id !== s.world.citizens[second]!.homeId
      && b.id !== s.world.life!.profiles[s.world.player.id]?.homeId && b.residents.length < b.capacity)!;
    expect(stage(s, { type: 'property.move', actorId: second, buildingId: target.id }, transfer('household.withdraw', second)).rejected).toHaveLength(1);
    expect(bytes(s)).toBe(before);
  });

  it('arbitrates the last loaf deterministically and rejects capacity or an active trip without effects', () => {
    const s = create(), id = found(s);
    join(s, id);
    for (const actor of [first, second]) atHome(s, actor);
    const before = bytes(s);
    expect(s.household(transfer('household.store', first, 5)).ok).toBe(false);
    expect(bytes(s)).toBe(before);
    command(s, transfer('household.store', first));
    const r = s.resolver.resolve([second, first].map(actorId => ({
      id: actorId, source: 'review', priority: 1, commands: [transfer('household.withdraw', actorId)],
    })));
    expect(r.accepted).toEqual([first]);
    expect(r.rejected.map(x => x.id)).toEqual([second]);
    command(s, transfer('household.store', first));
    const home = s.world.buildings[s.world.citizens[second]!.homeId]!;
    expect(s.mobility!.travel(second, { ...home.position, x: home.position.x + 130 }).ok).toBe(true);
    const travelling = bytes(s);
    expect(s.household(transfer('household.withdraw', second)).ok).toBe(false);
    expect(bytes(s)).toBe(travelling);
    expect(s.world.households!.membership[second]).toBe(id);
  });

  it('removes demography and death memberships atomically while leftover food remains and expires normally', () => {
    const s = create(), id = found(s), common = householdPantryId(id);
    join(s, id);
    atHome(s, first);
    command(s, transfer('household.store', first));
    expect(s.demography!.depart([second]).ok).toBe(true);
    expect(s.world.households!.membership[second]).toBeUndefined();
    expect(stage(s, { type: 'citizen.die', citizenId: first, cause: 'Fixture' }).rejected).toEqual([]);
    expect(s.world.households!.membership[first]).toBeUndefined();
    expect(stock(s, common)).toBe(1);
    const expiry = s.world.life!.foodShelfLife!.lots[common]!.bread![0]![0];
    const region = s.world.buildings[s.world.households!.groups[id]!.homeId]!.position.regionId;
    const order = s.world.life!.foodShelfLife!.wasteByRegion[region]?.units ?? 0;
    s.advance(expiry - s.world.time, { interruptible: false });
    expect(stock(s, common)).toBe(0);
    expect(s.world.life!.foodShelfLife!.wasteByRegion[region]!.units).toBeGreaterThan(order);
    expect(s.world.households!.groups[id]).toBeDefined();
    assertWorldIntegrity(s.world);
  });
});
