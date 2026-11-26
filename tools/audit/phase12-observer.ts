import { Buffer } from 'node:buffer';
import { isUrbanResident, type WorldState } from '@blackwater/core';
import type { Simulation } from '@blackwater/simulation';
import { attachPhase11Observer } from './phase11-observer';

export function actionQueueCensus(world: WorldState, measureJson = false) {
  const lengths: number[] = [];
  const byState: Record<string, number> = {}, byType: Record<string, number> = {}, bySuspensionReason: Record<string, number> = {};
  let residents = 0, storedQueues = 0, storedIntents = 0, suspended = 0, pendingNonresidents = 0;
  let dependencies = 0, parentLinks = 0, bytes = 0;
  for (const citizen of Object.values(world.citizens)) {
    const resident = citizen.alive && isUrbanResident(world, citizen.id);
    if (resident) residents++;
    const queue = citizen.actionQueue;
    if (!queue) { if (resident) lengths.push(0); continue; }
    storedQueues++;
    storedIntents += queue.intents.length;
    if (measureJson) bytes += Buffer.byteLength(JSON.stringify(queue));
    let pending = 0;
    for (const intent of queue.intents) {
      byState[intent.state] = (byState[intent.state] ?? 0) + 1;
      byType[intent.type] = (byType[intent.type] ?? 0) + 1;
      if (intent.state === 'planned' || intent.state === 'active' || intent.state === 'suspended') pending++;
      if (intent.state === 'suspended' && intent.suspension) {
        suspended++;
        const reason = intent.suspension.reason;
        bySuspensionReason[reason] = (bySuspensionReason[reason] ?? 0) + 1;
      }
      dependencies += (intent.dependsOn?.length ?? 0) + (intent.suspension?.dependencies?.length ?? 0);
      if (intent.parentIntentId) parentLinks++;
    }
    if (resident) lengths.push(pending); else pendingNonresidents += pending;
  }
  lengths.sort((a, b) => a - b);
  const percentile = (p: number) => lengths.length ? lengths[Math.ceil(p * lengths.length) - 1]! : 0;
  const pendingResidents = lengths.reduce((sum, count) => sum + count, 0);
  return { residents, storedQueues, storedIntents, pendingResidents, pendingNonresidents, suspended, dependencies, parentLinks,
    byState, byType, bySuspensionReason, queueJsonBytes: measureJson ? bytes : null,
    lengths: { count: lengths.length, mean: lengths.length ? pendingResidents / lengths.length : 0,
      median: percentile(.5), p95: percentile(.95), max: lengths.at(-1) ?? 0 } };
}

function numericActionMetrics(sim: Simulation): Record<string, number> | null {
  const metrics = sim.actions?.metrics();
  return metrics ? Object.fromEntries(Object.entries(metrics)
    .filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isFinite(entry[1]))) : null;
}

export function attachPhase12Observer(sim: Simulation) {
  const base = attachPhase11Observer(sim), { world } = sim;
  let previousMetrics = numericActionMetrics(sim);
  let physicalStarts = 0;
  const physicallyStarted = new Map<string, number>();
  // A resumed journey that already has positive progress must not be counted
  // as a second departure when it next advances or arrives.
  for (const journey of Object.values(world.mobility?.journeys ?? {})) {
    if (journey.progressMeters > 0) physicallyStarted.set(journey.actorId, journey.sequence);
  }
  const off = sim.bus.on('world.changed', event => {
    if (!event.commands.includes('mobility.progress') && !event.commands.includes('mobility.arrive')) return;
    for (const actorId of event.actorIds ?? []) {
      const journey = world.mobility?.journeys[actorId];
      if (!journey || journey.lastProgressAt !== event.at || journey.progressMeters <= 0
        || journey.sequence <= (physicallyStarted.get(actorId) ?? 0)) continue;
      physicallyStarted.set(actorId, journey.sequence);
      physicalStarts++;
    }
  });
  return {
    interval() {
      const current = numericActionMetrics(sim);
      const counters = current && previousMetrics
        ? Object.fromEntries(Object.entries(current).map(([key, value]) => [key, value - (previousMetrics![key] ?? 0)])) : null;
      previousMetrics = current;
      const startedMovement = physicalStarts; physicalStarts = 0;
      return { ...base.interval() as object, actions: { counters, queues: actionQueueCensus(world) },
        movement: { startedMovement } };
    },
    boundary(complete: boolean) {
      return { ...base.boundary(complete) as object, actions: { metrics: sim.actions?.metrics() ?? null, queues: actionQueueCensus(world, true) } };
    },
    dispose() { off(); base.dispose(); },
  };
}
