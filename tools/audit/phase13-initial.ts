import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { Simulation } from '@blackwater/simulation';
import { argumentsMap } from '../../apps/tools/src/arguments';
import { sourceProvenance } from '../benchmark/phase05-common';

const args = argumentsMap();
const output = args.get('output');
const seeds = args.get('seeds')?.split(',') ?? ['phase06-endurance-v1', 'phase13-coast', 'phase13-forest', 'phase13-wetland', 'phase13-island'];
assert(output && seeds.length === 5 && seeds.every(Boolean) && new Set(seeds).size === seeds.length,
  'Pass --output <file> and optionally exactly five distinct --seeds.');

function initialHash(seed: string, workload: 'phase12' | 'phase13'): string {
  const simulation = Simulation.create({ workload, population: 300, seed, actionPlanningLimit: 3 });
  try {
    const snapshot = simulation.snapshot();
    const configuration: Partial<NonNullable<typeof snapshot.world.simulationConfig>> = snapshot.world.simulationConfig!;
    delete configuration.workload;
    delete configuration.actionPlanningLimit;
    return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
  } finally { simulation.dispose(); }
}

const cases = seeds.map(seed => {
  const hashes = { phase12: initialHash(seed, 'phase12'), phase13: initialHash(seed, 'phase13') };
  assert.equal(hashes.phase12, hashes.phase13, seed);
  return { seed, hashes, equal: true };
});
const report = { status: 'PASSED', source: await sourceProvenance(), population: 300,
  removedBeforeHash: ['world.simulationConfig.workload', 'world.simulationConfig.actionPlanningLimit'], cases };
await writeFile(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
