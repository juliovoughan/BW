/** Run twice in independent processes (see REPORT.md); no raw saves are written. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { assertWorldIntegrity, parseSave, serializeSave, WATER_CLIENTS, WATER_ENDOWMENT, type WaterCommand } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';

const [forest, workshop] = WATER_CLIENTS;
const seed = 'phase06-endurance-v1', population = 3000, days = 7, workload = 'phase13';
const reload = process.argv.includes('--reload');
let sim = Simulation.create({ seed, population, workload, water: true });
const start = sim.world.time;
const source = () => sim.world.industry!.water!;
const count = (id: string) => sim.world.industry!.facilities[id]!.totalBatches;
const read = () => ({
  forest: count(forest), workshop: count(workshop), farm: count('industry:farm'),
  reserve: source().reserve, available: WATER_CLIENTS.map(id => source().available[id]!),
  online: source().online, sequence: source().sequence,
});
const digest = (bytes: string) => createHash('sha256').update(bytes).digest('hex');
const snapshot = () => serializeSave(sim.snapshot());
const command = (c: WaterCommand) => assert.deepEqual(sim.industry!.command(c), { ok: true });
const cut: WaterCommand = { type: 'industry.water-switch', online: false, sequence: 3 };
const delivery: WaterCommand = { type: 'industry.water-refill', facilityId: forest, units: 2040, sequence: 1 };
let dry: ReturnType<typeof read> | undefined, isolated: ReturnType<typeof read> | undefined;
const daily: (ReturnType<typeof read> & { day: number; sha256: string })[] = [];

try {
  for (let hour = 1; hour <= days * 24; hour++) {
    sim.advance(60, { interruptible: false });
    assert.equal(sim.world.time, start + hour * 60);
    assert.deepEqual(sim.bus.errors, []);
    if (hour === 8) {
      dry = read();
      assert.equal(dry.forest, 8);
      assert.equal(dry.available[0], 0);
      assert.equal(sim.world.industry!.facilities[forest]!.bottleneck, 'water');
      command(delivery);
      command({ type: 'industry.water-refill', facilityId: workshop, units: 2040, sequence: 2 });
      assert.equal(source().reserve, 0);
      assert.equal(count(forest), dry.forest);
      assert.equal(sim.industry!.command({ ...delivery, sequence: 3, units: 1 }).ok, false);
    }
    if (hour === 24) {
      command(cut);
      isolated = read();
      assert.ok(isolated.forest > dry!.forest);
    }
    if (hour > 24 && hour <= 48) {
      assert.equal(count(forest), isolated!.forest);
      assert.equal(count(workshop), isolated!.workshop);
      assert.deepEqual(read().available, isolated!.available);
      assert.equal(source().online, false);
    }
    if (hour === 48) {
      assert.ok(count('industry:farm') > isolated!.farm);
      if (reload) {
        const bytes = snapshot();
        sim.dispose();
        sim = Simulation.fromSave(parseSave(bytes));
        assert.equal(digest(snapshot()), digest(bytes));
      }
      assert.equal(sim.industry!.command(cut).ok, false);
      command({ type: 'industry.water-switch', online: true, sequence: 4 });
      assert.equal(sim.industry!.command(delivery).ok, false);
      assert.equal(count(forest), isolated!.forest);
      assert.equal(count(workshop), isolated!.workshop);
    }
    const current = read();
    assert.equal(current.reserve + current.available[0]! + current.available[1]! + current.forest + current.workshop, WATER_ENDOWMENT);
    if (hour % 24 === 0) {
      assertWorldIntegrity(sim.world);
      daily.push({ day: hour / 24, ...current, sha256: digest(snapshot()) });
    }
    if (hour % 4 === 0) console.error(JSON.stringify({ hour, ...current, rssMiB: Math.round(process.memoryUsage().rss / 1048576) }));
  }
  assert.ok(isolated && count(forest) > isolated.forest && count(workshop) > isolated.workshop);
  assert.deepEqual(sim.bus.errors, []);
  console.log(JSON.stringify({ seed, workload, population, days, minutes: sim.world.time - start,
    reloadHour: reload ? 48 : null, initial: WATER_ENDOWMENT, dryAtHour8: dry, cutoffHour: 24,
    restoredHour: 48, daily, errors: 0, final: daily.at(-1)!.sha256 }, null, 2));
} finally { sim.dispose(); }
