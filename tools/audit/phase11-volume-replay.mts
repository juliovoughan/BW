import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { assertWorldIntegrity, CheckpointStore, type WorldState } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { assertConserved, conservedTotals, sourceProvenance } from '../benchmark/phase05-common';
import { NodeCheckpointStorage, nodeSha256 } from '../storage/node';

function census(world: WorldState) {
  const residents = Object.values(world.citizens).filter(c => c.alive && world.demography!.residency[c.id]?.status === 'resident');
  const byRegion: Record<string, { residents: number; critical: number }> = {};
  for (const citizen of residents) {
    const region = byRegion[citizen.position.regionId] ??= { residents: 0, critical: 0 };
    region.residents++;
    if (citizen.needs.hunger >= 90) region.critical++;
  }
  return { at: world.time, residents: residents.length, critical: residents.filter(c => c.needs.hunger >= 90).length,
    meanHunger: residents.reduce((total, c) => total + c.needs.hunger, 0) / residents.length,
    byRegion,
    food: { ...world.life!.stats }, retail: Object.values(world.life!.markets).map(m => ({ id: m.buildingId,
      bread: world.life!.inventories[m.buildingId]?.bread ?? 0, cents: m.prices.bread })),
    totalJourneys: world.mobility!.stats.journeysStarted, recovery: { ...world.recovery!.stats } };
}

const directory = process.argv[2]!, started = new Date().toISOString();
const prefixDay = Number(process.argv[3] ?? 1), days = Number(process.argv[4] ?? 2);
assert(Number.isSafeInteger(prefixDay) && prefixDay >= 0 && Number.isSafeInteger(days) && days >= 1 && days <= 3);
const manifest = JSON.parse(await readFile(join(directory, 'progress.json'), 'utf8'));
assert.equal(manifest.config.workload, 'phase11');
assert(manifest.completedDays >= prefixDay);
const owners = await readdir(join(directory, 'attempts'));
const starts = [];
const block = `block-${String(prefixDay).padStart(7, '0')}.json`;
for (const owner of owners) {
  try { starts.push(JSON.parse(await readFile(join(directory, 'attempts', owner, block), 'utf8'))); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}
assert.equal(starts.length, 1);
const boundary = starts[0].boundary, store = new CheckpointStore(new NodeCheckpointStorage(join(directory, 'checkpoints')), nodeSha256,
  { maxSegmentBytes: manifest.config.segmentBytes, cacheBytes: 0 });
assert.equal(await store.storage.active(boundary.slot), boundary.commitId);
const engine = await Simulation.fromCheckpoint(store, boundary.slot);
assert(engine);
const initialTotals = conservedTotals(engine.world);
assert.deepEqual(initialTotals, manifest.initialTotals);
const hash = async () => {
  const digest = createHash('sha256');
  const bytes = await engine.exportSave({ write(chunk) { digest.update(chunk); } });
  return { sha256: digest.digest('hex'), bytes: bytes.bytes };
};
const origin = await hash();
assert.equal(origin.sha256, boundary.portableSha256); assert.equal(origin.bytes, boundary.portableBytes);
const rows = [census(engine.world)];
try {
  for (let index = 0; index < days * 24; index++) {
    engine.advance(60, { interruptible: false });
    rows.push(census(engine.world));
    if ((index + 1) % 24 === 0) {
      assertWorldIntegrity(engine.world); assert.deepEqual(engine.bus.errors, []); assertConserved(engine.world, initialTotals);
      console.error(JSON.stringify(rows.at(-1)));
    }
  }
  console.log(JSON.stringify({ status:'PASSED', started, ended: new Date().toISOString(), prefixDay, days, startBoundary: boundary,
    source: await sourceProvenance(), seed: engine.world.seed, origin, final: await hash(), rows,
    food: engine.foodMetrics(), household: engine.householdFoodMetrics(), reserves: engine.foodReserves(), expiry: engine.foodExpiryMetrics(),
    note: 'Identical confirmed checkpoint at the requested day. Wall/CPU may overlap an endurance process, so use behavioral comparisons only.' }, null, 2));
} finally { engine.dispose(); }
