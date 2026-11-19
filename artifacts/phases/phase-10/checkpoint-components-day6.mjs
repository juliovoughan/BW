import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { hasPantryAccess, isPantryInventoryId, pantryOwner, pantryUnits } from '../../../packages/core/src/pantry.ts';
import { CheckpointStore, jsonByteLengthBounded } from '../../../packages/core/src/storage/index.ts';
import { NodeCheckpointStorage, nodeSha256 } from '../../../tools/storage/node.ts';

const [control, predictive, requestedDay = '6', ...extra] = process.argv.slice(2);
assert(control && predictive && extra.length === 0, 'Pass the Phase 09 and Phase 10 endurance directories, and optionally the day');
const directories = [control, predictive];
const day = Number(requestedDay);
assert(Number.isSafeInteger(day) && day >= 0, 'The requested day must be a nonnegative integer');
const name = `block-${String(day).padStart(7, '0')}.json`;
const size = value => jsonByteLengthBounded(value, 64 * 1024 * 1024);

async function inspect(directory) {
  const manifest = JSON.parse(await readFile(join(directory, 'progress.json'), 'utf8'));
  assert(manifest.completedDays >= day, 'The requested day is not confirmed');
  const matches = [];
  for (const attempt of await readdir(join(directory, 'attempts'))) {
    const file = join(directory, 'attempts', attempt, name);
    try { matches.push({ file, raw: await readFile(file) }); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  assert.equal(matches.length, 1, 'Checkpoint day must identify a unique block');
  const { file, raw } = matches[0];
  const { boundary } = JSON.parse(raw);
  assert.equal(boundary.index, day);
  assert.equal(boundary.time, manifest.startTime + day * 1_440);
  const storage = new NodeCheckpointStorage(join(directory, 'checkpoints'));
  assert.equal(await storage.active(boundary.slot), boundary.commitId);
  const store = new CheckpointStore(storage, nodeSha256, {
    cacheBytes: 0, maxSegmentBytes: manifest.config.segmentBytes,
  });
  const inspectedPaths = [];
  async function read(...path) {
    const result = await store.readPath(boundary.slot, ['world', ...path], { commitId: boundary.commitId });
    assert.equal(result.commitId, boundary.commitId);
    assert.deepEqual(result.epoch, { time: boundary.time, revision: boundary.revision });
    assert.notEqual(result.value, undefined, `Missing world.${path.join('.')}`);
    inspectedPaths.push(['world', ...path].join('.'));
    return result.value;
  }

  const inventories = await read('life', 'inventories');
  const recovery = await read('recovery');
  const entries = Object.entries(inventories).filter(([id]) => isPantryInventoryId(id));
  const owners = new Set();
  const categories = Object.fromEntries(['currentHomeAccessible', 'currentHomeInaccessible', 'previousHomeInaccessible', 'ownerRecordMissing']
    .map(category => [category, { compartments: 0, units: 0 }]));
  if (entries.length) {
    const world = {
      simulationConfig: { workload: manifest.config.workload }, player: { id: await read('player', 'id') },
      citizens: await read('citizens'), buildings: await read('buildings'), regions: await read('regions'),
      demography: { residency: await read('demography', 'residency') },
      mobility: { journeys: await read('mobility', 'journeys') }, life: { activeActions: await read('life', 'activeActions') },
    };
    for (const [id, stock] of entries) {
      const owner = pantryOwner(id);
      assert(owner, 'Invalid pantry compartment key');
      owners.add(owner.actorId);
      const citizen = world.citizens[owner.actorId];
      const category = !citizen ? 'ownerRecordMissing' : citizen.homeId !== owner.homeId
        ? 'previousHomeInaccessible' : hasPantryAccess(world, citizen) ? 'currentHomeAccessible' : 'currentHomeInaccessible';
      categories[category].compartments++;
      categories[category].units += pantryUnits(stock);
    }
  }
  const pantryUnitsTotal = entries.reduce((units, [, stock]) => units + pantryUnits(stock), 0);
  assert.equal(Object.values(categories).reduce((total, item) => total + item.compartments, 0), entries.length);
  assert.equal(Object.values(categories).reduce((total, item) => total + item.units, 0), pantryUnitsTotal);
  return {
    directory, source: manifest.source, config: manifest.config, boundary, inspectedPaths,
    blockMetadata: { path: relative(directory, file), sha256: createHash('sha256').update(raw).digest('hex') },
    pantry: { standaloneJsonBytes: size(Object.fromEntries(entries)), compartments: entries.length, owners: owners.size, units: pantryUnitsTotal, categories },
    recovery: { standaloneJsonBytes: size(recovery), actorMapJsonBytes: size(recovery.actors), actorRecords: Object.keys(recovery.actors).length },
  };
}

const results = [];
for (const directory of directories) results.push(await inspect(directory));
assert.deepEqual(results.map(result => result.config.workload), ['phase09', 'phase10']);
assert.equal(results[0].config.seed, results[1].config.seed);
assert.equal(results[0].config.population, results[1].config.population);
assert.equal(results[0].boundary.time, results[1].boundary.time);
console.log(JSON.stringify({
  measuredAt: new Date().toISOString(), node: process.version, day,
  method: 'Read detached paths through CheckpointStore.readPath with no page cache. The storage verifies the selected manifest SHA-256 and each selected page hash and length. Check the active slot and time/revision. Measure standalone compact UTF-8 JSON bytes with jsonByteLengthBounded, including the braces of an empty inventory map.',
  limits: 'Component estimates exclude page metadata, deduplication, unrelated saved state, runtime heap and temporary buffers. They describe one confirmed instant. The current-home access test applies the canonical rules to that instant. Home mismatches can regain access if residency changes; current-home access can change as travel, actions and hazards change.',
  reproduction: `node --import tsx artifacts/phases/phase-10/checkpoint-components-day6.mjs ${directories.join(' ')}${day === 6 ? '' : ` ${day}`}`,
  results,
}, null, 2));
