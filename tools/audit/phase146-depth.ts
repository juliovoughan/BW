import { createHash } from 'node:crypto';
import { serializeSave, type BrainTier } from '@blackwater/core';
import { Simulation, type ActionSequenceOptions } from '@blackwater/simulation';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const policies = ['fixed1', 'fixed3', 'fixed5', 'lod'] as const;
const policy = process.argv[2] as typeof policies[number];
const seed = process.argv[3];
if (!policies.includes(policy) || !seed) throw new Error('Supply fixed1, fixed3, fixed5 or lod, followed by a seed.');
const actionSequence: ActionSequenceOptions = {
  behavioralDepth: 3, computationalDepth: policy === 'fixed1' ? 1 : policy === 'fixed3' ? 3 : 5,
  cacheMode: 'enabled', ...(policy === 'lod' ? { computationalPolicy: 'lod' } : {}),
};
const population = 100;
const minutes = 1440;
const sim = Simulation.create({ workload: 'phase13', deliberateActionQueue: true, population, seed, actionSequence });
try {
  sim.population.profiling.enabled = true;
  const cpu = process.cpuUsage(), started = performance.now();
  let sampledRss = process.memoryUsage().rss;
  const peakSteps: Record<BrainTier, number> = { individual: 0, batch: 0, simple: 0 };
  for (let elapsed = 0; elapsed < minutes; elapsed += 60) {
    sim.advance(60, { interruptible: false });
    sampledRss = Math.max(sampledRss, process.memoryUsage().rss);
    for (const id of sim.actionSequence!.residentActors()) {
      const tier = sim.world.citizens[id]!.brain;
      const steps = sim.actionSequence!.inspect(id)!.steps.length;
      peakSteps[tier] = Math.max(peakSteps[tier], steps);
    }
  }
  const elapsedCpu = process.cpuUsage(cpu);
  const wallMs = performance.now() - started;
  const snapshot = sim.snapshot(), portable = serializeSave(snapshot);
  const profiling = sim.population.profiling.snapshot();
  console.log(JSON.stringify({ policy, seed, population, minutes, actionSequence,
    hashes: { canonical: digest(portable), rng: digest(JSON.stringify(snapshot.rng)), scheduler: digest(JSON.stringify(snapshot.scheduler)) },
    cpuMs: (elapsedCpu.user + elapsedCpu.system) / 1000, wallMs, sampledRss, heapUsed: process.memoryUsage().heapUsed,
    saveBytes: Buffer.byteLength(portable), peakSteps, planner: sim.actionSequence!.metrics(), brains: profiling.brains,
    trips: sim.actions!.metrics().tripsStartedMovement, transitions: sim.world.stats.brainTransitions,
  }));
} finally { sim.dispose(); }
