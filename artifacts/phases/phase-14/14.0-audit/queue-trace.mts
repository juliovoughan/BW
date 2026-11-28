import { createHash } from 'node:crypto';
import { actionTerminal, assertWorldIntegrity, serializeSave, type ActionIntent, type BrainTier } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';

const seed = 'phase14-queue-audit';
const population = 24;
const minutes = 1440;
const maxFocalRows = 28;
const fields = ({ id, type, source, state, targetId, parentIntentId, dependsOn, earliestStart, deadline, suspension }: ActionIntent) =>
  ({ id, type, source, state, targetId, parentIntentId, dependsOn, earliestStart, deadline, suspension });

function run(workload: 'phase12' | 'phase13', depth: number, observed = true) {
  const sim = Simulation.create({ workload, actionPlanningLimit: depth, seed, population });
  const initialAt = sim.world.time;
  let focal: string | undefined;
  const focalTrace: unknown[] = [];
  const coexisting = new Set<string>();
  const typesByBrain: Record<BrainTier, Set<string>> = { individual: new Set(), batch: new Set(), simple: new Set() };
  const routineAndPnsSubmissionSizes: Record<number, number> = {};
  const routineAndPnsCreatedPerSubmission: Record<number, number> = {};
  let queueTransactions = 0, maxLive = 0, maxStored = 0;
  if (observed) {
    const submit = sim.actions!.requestMany.bind(sim.actions!);
    sim.actions!.requestMany = (actorId, inputs) => {
      const outcomes = submit(actorId, inputs);
      if (inputs.every(input => input.source === 'routine' || input.source === 'pns')) {
        routineAndPnsSubmissionSizes[inputs.length] = (routineAndPnsSubmissionSizes[inputs.length] ?? 0) + 1;
        const created = outcomes.filter(outcome => outcome.outcome === 'created').length;
        routineAndPnsCreatedPerSubmission[created] = (routineAndPnsCreatedPerSubmission[created] ?? 0) + 1;
      }
      return outcomes;
    };
  }
  const unsubscribe = sim.bus.on('world.changed', event => {
    if (!observed || !event.commands.includes('action.queue')) return;
    for (const id of event.actorIds ?? []) {
      const citizen = sim.world.citizens[id], queue = citizen?.actionQueue;
      if (!citizen || !queue) continue;
      queueTransactions++;
      maxStored = Math.max(maxStored, queue.intents.length);
      const live = queue.intents.filter(intent => !actionTerminal(intent));
      maxLive = Math.max(maxLive, live.length);
      const kinds = [...new Set(live.map(intent => intent.type))].sort();
      for (const kind of kinds) typesByBrain[citizen.brain].add(kind);
      if (kinds.length > 1) coexisting.add(kinds.join(' + '));
      if (!focal && kinds.length > 1) focal = id;
      if (focal === id && focalTrace.length < maxFocalRows) focalTrace.push({ at: event.at, source: event.source,
        brain: citizen.brain, activity: citizen.activity.kind, queue: queue.intents.map(fields) });
    }
  });
  try {
    const advance = sim.advance(minutes, { interruptible: false });
    if (advance.to !== initialAt + minutes || sim.bus.errors.length) throw new Error('Invalid audit run');
    assertWorldIntegrity(sim.world);
    const finalSha256 = createHash('sha256').update(serializeSave(sim.snapshot())).digest('hex');
    const metrics = sim.actions!.metrics(), planning = sim.population.actionPlanningMetrics();
    return { workload, depth, initialAt, finalAt: sim.world.time, finalSha256,
      fullReplans: metrics.fullReplans, committedIntentsCreated: metrics.intentsCreated,
      dedup: metrics.intentsDeduplicated, partialReplans: metrics.partialReplans,
      dependenciesWoken: metrics.dependencyWakeups, workWindowCache: { reuses: planning.queueReuses, rebuilds: planning.queueRebuilds },
      ...(observed ? { queueTransactions, maxLive, maxStored, routineAndPnsSubmissionSizes, routineAndPnsCreatedPerSubmission, coexisting: [...coexisting].sort(),
        typesByBrain: Object.fromEntries(Object.entries(typesByBrain).map(([brain, types]) => [brain, [...types].sort()])), focal, focalTrace } : {}) };
  } finally { unsubscribe(); sim.dispose(); }
}

const results = [run('phase12', 3), ...[1, 3, 5].map(depth => run('phase13', depth))];
const control = run('phase13', 3, false);
if (results.slice(1).some(runResult => runResult.finalSha256 !== control.finalSha256)) throw new Error('Phase13 observation or cache depth changed canonical state');
console.log(JSON.stringify({ seed, population, minutes, observerAndDepthEquivalent: true, control, results }, null, 2));
