import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { assertWorldIntegrity, parseSave, serializeSave } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';

const seed = 'phase06-endurance-v1';
for (const population of [10, 100]) {
  const continuous = Simulation.create({ workload: 'phase13', deliberateActionQueue: true, seed, population });
  let resumed: Simulation | undefined;
  const counts = { pantry: 0, encounters: 0, advice: 0, employment: 0 };
  continuous.bus.on('world.changed', ({ commands }) => {
    if (!commands.includes('action.queue')) return;
    if (commands.includes('pantry.store')) counts.pantry++;
    if (commands.includes('social.encounter')) counts.encounters++;
    if (commands.includes('social.advice')) counts.advice++;
    if (commands.includes('job.assign')) counts.employment++;
  });
  try {
    continuous.advance(720, { interruptible: false });
    resumed = Simulation.fromSave(parseSave(serializeSave(continuous.snapshot())));
    assert(resumed.world.simulationConfig?.deliberateActionQueue);
    for (const simulation of [continuous, resumed]) {
      simulation.advance(720, { interruptible: false });
      assertWorldIntegrity(simulation.world);
      assert.deepEqual(simulation.bus.errors, []);
    }
    const result = serializeSave(continuous.snapshot());
    assert.equal(createHash('sha256').update(result).digest('hex'), createHash('sha256').update(serializeSave(resumed.snapshot())).digest('hex'));
    console.log(JSON.stringify({ population, logicalMinutes: 1440, seed, workload: 'phase13', deliberateActionQueue: true,
      canonicalSha256: createHash('sha256').update(result).digest('hex'), queuedCommits: counts }));
  } finally { continuous.dispose(); resumed?.dispose(); }
}
