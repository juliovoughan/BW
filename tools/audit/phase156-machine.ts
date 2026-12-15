import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { assertWorldIntegrity, FORESTRY, parseSave, REPAIR_MINUTES, REPAIR_PART, serializeSave, SERVICE_LIFE, type WorldCommand } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';

const seed = 'phase156-forestry-300', population = 300, days = 15;
const main = Simulation.create({ workload: 'phase13', seed, population, machineWear: true });
const facility = (s: Simulation) => s.world.industry!.facilities[FORESTRY]!;
const parts = (s: Simulation) => s.world.life!.inventories[FORESTRY]![REPAIR_PART] ?? 0;
const save = (s: Simulation) => serializeSave(s.snapshot());
const hash = (s: Simulation) => createHash('sha256').update(save(s)).digest('hex');
const start = main.world.time;
function transfer(from: string, to: string, goodId: string): WorldCommand[] {
  return [{ type: 'goods.adjust', ownerId: from, goodId, delta: -1, reason: 'Controlled finite transfer' },
    { type: 'goods.adjust', ownerId: to, goodId, delta: 1, reason: 'Controlled finite transfer' }];
}
// Isolate the first machine without deleting the spare or conjuring material.
assert.deepEqual(main.resolver.resolve([{ id: 'phase156-transfer', source: 'criterion', priority: 50, commands: [
  ...transfer(FORESTRY, 'world', 'industry-machine'), ...transfer('world', FORESTRY, REPAIR_PART),
] }]).rejected, []);
let resumed: Simulation | undefined;
let brokenAt = 0, repairAt = 0, completedAt = 0, reloadedAt = 0;
const daily: number[] = [];
try {
  while (main.world.time - start < days * 1440) {
    const elapsed = main.world.time - start;
    const step = Math.min(30, days * 1440 - elapsed);
    main.advance(step, { interruptible: false });
    resumed?.advance(step, { interruptible: false });
    const f = facility(main), w = f.machineWear!;
    if (!brokenAt && !w.condition) {
      brokenAt = main.world.time;
      assert.equal(f.totalBatches, SERVICE_LIFE);
      assert.equal(f.bottleneck, 'equipment');
    } else if (brokenAt && !repairAt) {
      assert.equal(f.totalBatches, SERVICE_LIFE);
      assert.equal(parts(main), 1);
      assert.ok(main.industry!.command({ type: 'industry.repair-start', facilityId: FORESTRY, attempt: 1 }).ok);
      repairAt = main.world.time;
    } else if (repairAt && !resumed) {
      assert.equal(parts(main), 1);
      assert.equal(w.pending?.dueAt, repairAt + REPAIR_MINUTES);
      reloadedAt = main.world.time;
      resumed = Simulation.fromSave(parseSave(save(main)));
      assert.equal(hash(main), hash(resumed));
    } else if (w.repairs && !completedAt) {
      completedAt = main.world.time;
      assert.equal(completedAt, repairAt + REPAIR_MINUTES);
      assert.equal(parts(main), 0);
      assert.equal(w.condition, SERVICE_LIFE);
      assert.ok(resumed);
      assert.equal(hash(main), hash(resumed));
    }
    if ((main.world.time - start) % 1440 === 0) {
      assertWorldIntegrity(main.world); assert.deepEqual(main.bus.errors, []);
      if (resumed) {
        assertWorldIntegrity(resumed.world); assert.deepEqual(resumed.bus.errors, []);
        assert.equal(hash(main), hash(resumed));
      }
      daily.push(f.totalBatches);
      console.error('day', daily.length, 'batches', f.totalBatches, 'repairs', w.repairs);
    }
  }
  assert.ok(resumed && completedAt && facility(main).totalBatches > SERVICE_LIFE);
  assert.equal(facility(main).machineWear!.repairs, 1);
  assert.equal(parts(main), 0);
  console.log(JSON.stringify({ seed, population, days, workload: 'phase13', minutes: main.world.time - start,
    brokenAt, repairAt, reloadedAt, completedAt, dailyBatches: daily, repairs: 1, materialUsed: 1,
    industryBatches: main.world.industry!.stats.batches, errors: 0, continuous: hash(main), resumed: hash(resumed) }, null, 2));
} finally { main.dispose(); resumed?.dispose(); }
