import { afterEach, describe, expect, it } from 'vitest';
import { assertWorldIntegrity, parseSave, serializeSave, WATER_CLIENTS, WATER_ENDOWMENT, type WaterCommand } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';

const [forest, workshop] = WATER_CLIENTS;
const options = { workload: 'phase06', seed: 'industry-procurement', population: 60 } as const;
const simulations: Simulation[] = [];
function track(s: Simulation) { simulations.push(s); return s; }
const create = () => track(Simulation.create({ ...options, water: true }));
const save = (s: Simulation) => serializeSave(s.snapshot());
const restore = (s: Simulation) => track(Simulation.fromSave(parseSave(save(s))));
const advance = (s: Simulation, minutes: number) => s.advance(minutes, { interruptible: false });
const source = (s: Simulation) => s.world.industry!.water!;
const plant = (s: Simulation, id: string) => s.world.industry!.facilities[id]!;
const batches = (s: Simulation) => WATER_CLIENTS.map(id => plant(s, id).totalBatches);
const send = (s: Simulation, command: WaterCommand) => s.industry!.command(command).ok;
const refill = (facilityId: string, units: number, sequence: number): WaterCommand =>
  ({ type: 'industry.water-refill', facilityId, units, sequence });
const power = (online: boolean, sequence: number): WaterCommand => ({ type: 'industry.water-switch', online, sequence });

afterEach(() => {
  for (const s of simulations.splice(0)) {
    assertWorldIntegrity(s.world);
    expect(s.bus.errors).toEqual([]);
    s.dispose();
  }
});

describe('15.8: finite water service', () => {
  it('only serves opted-in scenarios, leaving legacy saves and RNG alone', () => {
    const off = track(Simulation.create(options)), before = save(off);
    expect(off.world.industry).not.toHaveProperty('water');
    expect(send(off, refill(forest, 1, 1))).toBe(false);
    expect(save(restore(off))).toBe(before);
    expect(create().snapshot().rng).toEqual(off.snapshot().rng);
    expect(() => Simulation.create({ ...options, workload: 'phase04', water: true })).toThrow(/industrial/);
  });

  it('bounds actual output by deliveries and restarts only a replenished customer', () => {
    const s = create();
    advance(s, 420);
    expect(batches(s)).toEqual([8, 8]);
    expect(WATER_CLIENTS.map(id => plant(s, id).bottleneck)).toEqual(['water', 'water']);
    const prior = plant(s, 'industry:farm').totalBatches;
    expect(send(s, refill(forest, 3, 1))).toBe(true);
    expect(batches(s)).toEqual([8, 8]); // no dry-time production at delivery
    advance(s, 120);
    expect(batches(s)).toEqual([11, 8]);
    expect(source(s).reserve).toBe(WATER_ENDOWMENT - 19);
    expect(plant(s, 'industry:farm').totalBatches).toBeGreaterThan(prior);
  });

  it('closes the old work window first; a cut affects neither independent plant', () => {
    const s = create();
    expect(send(s, refill(forest, 250, 1))).toBe(true);
    advance(s, 197);
    const f = plant(s, forest), elapsed = Math.min(s.world.time, f.rateValidUntil) - f.lastProductionAt;
    const earned = Math.floor((f.productionCredit + elapsed * f.rateMilliBatches) / 1000);
    expect(earned).toBeGreaterThan(0);
    const farm = plant(s, 'industry:farm'), mill = plant(s, 'industry:mill');
    expect(send(s, power(false, 2))).toBe(true);
    expect(plant(s, forest).totalBatches).toBe(f.totalBatches + earned);
    expect(plant(s, 'industry:farm')).toBe(farm);
    expect(plant(s, 'industry:mill')).toBe(mill);
    const frozen = batches(s), balance = structuredClone(source(s));
    advance(s, 180);
    expect(batches(s)).toEqual(frozen);
    expect(source(s)).toEqual(balance);
    expect(plant(s, 'industry:farm').totalBatches).toBeGreaterThan(farm.totalBatches);
    expect(send(s, power(true, 3))).toBe(true);
    expect(batches(s)).toEqual(frozen);
    advance(s, 120);
    expect(plant(s, forest).totalBatches).toBeGreaterThan(frozen[0]!);
  });

  it('cannot withdraw from an empty source or create units by toggling service', () => {
    const s = create();
    const available = source(s).reserve;
    expect(send(s, refill(forest, available, 1))).toBe(true);
    expect(send(s, refill(workshop, 1, 2))).toBe(false);
    expect(send(s, power(false, 2))).toBe(true);
    expect(send(s, power(true, 3))).toBe(true);
    expect(source(s).reserve).toBe(0);
    expect(source(s).available[forest]).toBe(available + 8);
  });

  it('rejects invalid quantities, destinations and out-of-order requests atomically', () => {
    const s = create(), before = save(s);
    for (const n of [0, -1, 0.1, Infinity, NaN, 4081]) expect(send(s, refill(forest, n, 1))).toBe(false);
    for (const id of ['industry:farm', 'constructor', '__proto__']) expect(send(s, refill(id, 1, 1))).toBe(false);
    expect(send(s, power(true, 1))).toBe(false);
    expect(send(s, power(false, 2))).toBe(false);
    expect(save(s)).toBe(before);
    expect(send(s, power(false, 1))).toBe(true);
    const offline = save(s);
    expect(send(s, refill(forest, 1, 2))).toBe(false);
    expect(save(s)).toBe(offline);
  });

  it('rolls back both metering and application when a later command fails', () => {
    const s = create(); advance(s, 77);
    const before = save(s);
    const result = s.resolver.resolve([{ id: 'bad', source: 'criterion', priority: 1,
      commands: [refill(forest, 10, 1), power(false, 2), refill(workshop, 1, 3)] }]);
    expect(result.rejected).toHaveLength(1);
    expect(save(s)).toBe(before);
  });

  it('orders simultaneous draws deterministically and never spends the same reserve twice', () => {
    const s = create();
    const result = s.resolver.resolve([workshop, forest].map(id => ({
      id, source: 'criterion', priority: 1, commands: [refill(id, 3000, 1)],
    })));
    expect(result.accepted).toEqual([forest]);
    expect(result.rejected[0]?.id).toBe(workshop);
    expect(source(s).reserve).toBe(1080);
    expect(source(s).available[workshop]).toBe(8);
  });

  it('persists sequence and consumption, replaying through outage and resumption byte-for-byte', () => {
    const s = create(); advance(s, 420);
    const delivery = refill(forest, 101, 1), cut = power(false, 2);
    expect(send(s, delivery)).toBe(true);
    expect(send(s, cut)).toBe(true);
    const copy = restore(s);
    for (const sim of [s, copy]) {
      const before = save(sim);
      expect(send(sim, delivery)).toBe(false);
      expect(send(sim, cut)).toBe(false);
      expect(save(sim)).toBe(before);
      advance(sim, 35);
      expect(send(sim, power(true, 3))).toBe(true);
      expect(send(sim, cut)).toBe(false);
      expect(send(sim, delivery)).toBe(false);
      advance(sim, 85);
    }
    expect(save(copy)).toBe(save(s));
    expect(plant(s, forest).totalBatches).toBeGreaterThan(8);
  });

  it('rejects a corrupt balance, broken connection or positive rate with the supply cut', () => {
    const s = create();
    expect(send(s, power(false, 1))).toBe(true);
    const snapshot = s.snapshot(), industry = snapshot.world.industry!, ledger = industry.water!;
    ledger.reserve++;
    expect(() => Simulation.fromSave(snapshot)).toThrow(/balance/);
    ledger.reserve--;
    industry.facilities[forest]!.rateMilliBatches = 1;
    expect(() => Simulation.fromSave(snapshot)).toThrow(/water budget/);
    industry.facilities[forest]!.rateMilliBatches = 0;
    delete ledger.available[forest];
    expect(() => Simulation.fromSave(snapshot)).toThrow(/water/);
  });

  it('the same completed batches consume water and wear without charging blocked work', () => {
    const s = track(Simulation.create({ ...options, water: true, machineWear: true }));
    advance(s, 240);
    const pilot = () => plant(s, forest).machineWear!;
    expect(pilot().condition).toBe(4);
    expect(send(s, refill(forest, 20, 1))).toBe(true);
    advance(s, 240);
    expect(pilot().condition).toBe(0);
    expect(plant(s, forest).totalBatches).toBe(12);
    expect(source(s).available[forest]).toBe(16);
  });
});
