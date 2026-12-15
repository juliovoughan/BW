import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { assertWorldIntegrity, FORESTRY, industryAccountingCorrections, parseSave, REPAIR_MINUTES, REPAIR_PART, serializeSave, SERVICE_LIFE } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';

const facilityId = FORESTRY;
const facility = (s: Simulation) => s.world.industry!.facilities[facilityId]!;
const wear = (s: Simulation) => facility(s).machineWear!;
const count = (s: Simulation, item = REPAIR_PART) => s.world.life!.inventories[facilityId]![item] ?? 0;
const save = (s: Simulation) => serializeSave(s.snapshot());
const advance = (s: Simulation, minutes: number) => s.advance(minutes, { interruptible: false });
const first = { type: 'industry.repair-start', facilityId, attempt: 1 } as const;
const start = (s: Simulation) => s.industry!.command({ ...first, attempt: wear(s).attempts + 1 });
const cancel = (s: Simulation, attempt = 1) => s.industry!.command({ type: 'industry.repair-cancel', facilityId, attempt });
const finish = (s: Simulation, attempt = 1) => s.industry!.command({ type: 'industry.repair-finish', facilityId, attempt });
function transfer(s: Simulation, quantity: number, goodId = REPAIR_PART) {
  expect(s.resolver.resolve([{ id: 'parts:' + s.world.revision, source: 'criterion', priority: 50, commands: [
    { type: 'goods.adjust', ownerId: 'world', goodId, delta: -quantity, reason: 'Existing stock' },
    { type: 'goods.adjust', ownerId: facilityId, goodId, delta: quantity, reason: 'Existing stock' },
  ] }]).rejected).toEqual([]);
}
const sims: Simulation[] = [];
let broken: string;
function restore(bytes = broken) {
  const s = Simulation.fromSave(parseSave(bytes)); sims.push(s); return s;
}
afterEach(() => {
  for (const s of sims.splice(0)) {
    assertWorldIntegrity(s.world); expect(s.bus.errors).toEqual([]); s.dispose();
  }
});
const options = { workload: 'phase06', seed: 'industry-procurement', population: 60 } as const;

describe('15.6: forestry machine', () => {
  beforeAll(() => {
    const s = Simulation.create({ ...options, machineWear: true });
    try {
      let partial = false;
      for (let step = 0; step < 288 && wear(s).condition; step++) {
        advance(s, 10);
        expect(wear(s).condition).toBe(SERVICE_LIFE - facility(s).totalBatches);
        if (wear(s).condition > 0 && wear(s).condition < SERVICE_LIFE) partial = true;
      }
      expect(partial).toBe(true);
      expect(wear(s).condition).toBe(0);
      expect(facility(s).bottleneck).toBe('equipment');
      expect(count(s, REPAIR_PART)).toBe(0);
      broken = save(s);
    } finally { s.dispose(); }
  });

  it('halts output and input use, not other facilities; no parts means no attempt', () => {
    const s = restore(), inputs = count(s, 'standing-timber'), before = save(s);
    expect(start(s).ok).toBe(false); expect(save(s)).toBe(before);
    const batches = s.world.industry!.stats.batches;
    advance(s, 1440);
    expect(facility(s).totalBatches).toBe(SERVICE_LIFE);
    expect(count(s, 'standing-timber')).toBe(inputs);
    expect(s.world.industry!.stats.batches).toBeGreaterThan(batches);
  });

  it('replays a partial repair exactly once, restores real production and accounts for one part', () => {
    const s = restore(); transfer(s, 2);
    expect(start(s).ok).toBe(true);
    expect(start(s).ok).toBe(false);
    expect(finish(s).ok).toBe(false);
    advance(s, 17);
    const copy = restore(save(s));
    for (const sim of [s, copy]) {
      advance(sim, REPAIR_MINUTES - 18);
      expect(count(sim)).toBe(2); expect(wear(sim).condition).toBe(0);
      advance(sim, 1);
      expect(count(sim)).toBe(1); expect(wear(sim).condition).toBe(SERVICE_LIFE);
      expect(industryAccountingCorrections(sim.world)[REPAIR_PART]).toBe(1 - (sim.world.industry!.producedGoods[REPAIR_PART] ?? 0));
      expect(finish(sim).ok).toBe(false); expect(start(sim).ok).toBe(false);
      advance(sim, 1440);
      expect(facility(sim).totalBatches).toBeGreaterThan(SERVICE_LIFE);
      expect(wear(sim).repairs).toBe(1); expect(count(sim)).toBe(1);
    }
    expect(save(copy)).toBe(save(s));
  });

  it('cancels without debit; old commands cannot settle or cancel the replacement', () => {
    const s = restore(); transfer(s, 1);
    expect(start(s).ok).toBe(true); advance(s, 15);
    expect(cancel(s).ok).toBe(true); expect(cancel(s).ok).toBe(false);
    const copy = restore(save(s));
    advance(copy, REPAIR_MINUTES);
    expect(count(copy)).toBe(1); expect(wear(copy).condition).toBe(0);
    expect(start(copy).ok).toBe(true);
    expect(cancel(copy).ok).toBe(false); expect(finish(copy).ok).toBe(false);
    advance(copy, REPAIR_MINUTES);
    expect(count(copy)).toBe(0); expect(wear(copy).repairs).toBe(1);
  });

  it('fails cleanly if the part left before completion; later delivery is not a free repair', () => {
    const s = restore(); transfer(s, 1);
    expect(start(s).ok).toBe(true); transfer(s, -1);
    advance(s, REPAIR_MINUTES);
    expect(wear(s).pending).toBeUndefined(); expect(wear(s).repairs).toBe(0);
    transfer(s, 1); advance(s, REPAIR_MINUTES);
    expect(wear(s).condition).toBe(0); expect(count(s)).toBe(1);
  });

  it('rolls back a repair request when a later command fails', () => {
    const s = restore(); transfer(s, 1); const before = save(s);
    expect(s.resolver.resolve([{ id: 'bad', source: 'test', priority: 50, commands: [
      first,
      { type: 'goods.adjust', ownerId: facilityId, goodId: REPAIR_PART, delta: -2, reason: 'Underflow' },
    ] }]).rejected).toHaveLength(1);
    expect(save(s)).toBe(before);
  });

  it('does not break a second installed machine or charge its batches to the first', () => {
    const s = Simulation.create({ ...options, population: 300, machineWear: true }); sims.push(s);
    expect(count(s, 'industry-machine')).toBe(2);
    for (let i = 0; i < 96 && facility(s).totalBatches <= 2 * SERVICE_LIFE; i++) {
      advance(s, 30);
      expect(wear(s).condition).toBe(Math.max(0, SERVICE_LIFE - Math.ceil(facility(s).totalBatches / 2)));
    }
    expect(facility(s).totalBatches).toBeGreaterThan(2 * SERVICE_LIFE);
    expect(wear(s).repairs).toBe(0);
  });

  it.each([1, 2])('settles accrued work with the prepared %i slot(s), not the post-transfer stock', slots => {
    const s = Simulation.create({ ...options, population: 300, machineWear: true }); sims.push(s);
    if (slots === 1) transfer(s, -1, 'industry-machine');
    advance(s, 496 - s.world.time);
    expect(facility(s).lastProductionAt).toBe(486);
    const copy = restore(save(s)), control = restore(save(s));
    const tick = (sim: Simulation) => expect(sim.industry!.command({ type: 'industry.tick', facilityId }).ok).toBe(true);
    tick(control);
    expect(facility(control).totalBatches).toBe(2 * slots);
    expect(wear(control).condition).toBe(SERVICE_LIFE - 2);
    for (const sim of [s, copy]) {
      transfer(sim, slots === 1 ? 1 : -1, 'industry-machine');
      expect(facility(sim).totalBatches).toBe(facility(control).totalBatches);
      expect(wear(sim).condition).toBe(wear(control).condition);
      expect(facility(sim).rateMilliBatches).toBe((3 - slots) * 200);
      tick(sim); // Same instant: no second charge.
      expect(wear(sim).condition).toBe(SERVICE_LIFE - 2);
    }
    expect(save(copy)).toBe(save(s));
  });

  it('keeps fractional production across adjacent transfers and a mid-window reload', () => {
    const s = Simulation.create({ ...options, population: 300, machineWear: true }); sims.push(s);
    advance(s, 495 - s.world.time);
    transfer(s, -1, 'industry-machine'); // 9 min × 400: 3 batches, 600 credit.
    expect(facility(s).totalBatches).toBe(3);
    expect(facility(s).productionCredit).toBe(600);
    expect(wear(s).condition).toBe(SERVICE_LIFE - 2);
    advance(s, 1);
    const copy = restore(save(s));
    for (const sim of [s, copy]) {
      transfer(sim, 1, 'industry-machine'); // +200: no completed batch.
      expect(facility(sim).productionCredit).toBe(800);
      expect(wear(sim).condition).toBe(SERVICE_LIFE - 2);
      advance(sim, 1);
      transfer(sim, -1, 'industry-machine'); // +400: batch 4 belongs to slot 1.
      expect(facility(sim).totalBatches).toBe(4);
      expect(facility(sim).productionCredit).toBe(200);
      expect(wear(sim).condition).toBe(SERVICE_LIFE - 2);
    }
    expect(save(copy)).toBe(save(s));
  });

  it.each(['cancel', 'no material'])('rejects the original start after %s, including across reload', outcome => {
    const s = restore(); transfer(s, 1);
    expect(s.industry!.command(first).ok).toBe(true);
    if (outcome === 'cancel') expect(cancel(s).ok).toBe(true);
    else { transfer(s, -1); advance(s, REPAIR_MINUTES); transfer(s, 1); }
    const copy = restore(save(s));
    for (const sim of [s, copy]) {
      const before = save(sim);
      expect(sim.industry!.command({ ...first }).ok).toBe(false);
      expect(sim.industry!.command({ ...first, attempt: 3 }).ok).toBe(false);
      expect(save(sim)).toBe(before);
      advance(sim, REPAIR_MINUTES);
      expect(wear(sim)).toMatchObject({ condition: 0, attempts: 1, repairs: 0 });
      expect(count(sim)).toBe(1);
      expect(sim.industry!.command({ ...first, attempt: 2 }).ok).toBe(true);
      advance(sim, REPAIR_MINUTES);
      expect(wear(sim)).toMatchObject({ attempts: 2, repairs: 1 });
      expect(count(sim)).toBe(0);
    }
    expect(save(copy)).toBe(save(s));
  });

  it('recovers the prepared slot count on old pilot saves before the first transfer', () => {
    const s = Simulation.create({ ...options, population: 300, machineWear: true }); sims.push(s);
    advance(s, 496 - s.world.time);
    const old = s.snapshot();
    const m = old.world.industry!.facilities[facilityId]!.machineWear!;
    delete m.preparedSlots;
    const migrated = Simulation.fromSave(old); sims.push(migrated);
    expect(m.preparedSlots).toBeUndefined();
    expect(wear(migrated).preparedSlots).toBe(2);
    transfer(migrated, -1, 'industry-machine');
    expect(wear(migrated)).toMatchObject({ condition: SERVICE_LIFE - 2, preparedSlots: 1 });
    m.preparedSlots = 0;
    expect(() => Simulation.fromSave(old)).toThrow(/machine allocation/);
    m.preparedSlots = 3;
    expect(() => Simulation.fromSave(old)).toThrow(/machine allocation/);
  });

  it('rejects invalid condition and timers', () => {
    const s = restore(); transfer(s, 1); start(s);
    const snapshot = s.snapshot();
    const m = snapshot.world.industry!.facilities[facilityId]!.machineWear!;
    m.pending!.dueAt++;
    expect(() => Simulation.fromSave(snapshot)).toThrow(/deadline/);
    m.condition = -1;
    expect(() => Simulation.fromSave(snapshot)).toThrow(/wear/);
  });

  it('keeps old saves byte-identical by default and enables only with explicit upgrade', () => {
    for (const workload of ['phase04', 'phase13'] as const) {
      const legacy = Simulation.create({ ...options, workload }); sims.push(legacy);
      const before = save(legacy);
      expect(before).not.toContain('machineWear');
      expect(save(restore(before))).toBe(before);
      const upgrade = () => Simulation.fromSave(legacy.snapshot(), { machineWear: true });
      if (workload === 'phase04') expect(upgrade).toThrow(/forestry/);
      else {
        const enabled = upgrade(); sims.push(enabled);
        expect(wear(enabled).condition).toBe(SERVICE_LIFE);
        expect(save(legacy)).toBe(before);
      }
    }
  });
});
