import type { WorldState } from '../model';
import { invariant } from '../validation';
import { emptyLifeCycleStats, LIFECYCLE_VERSION } from './model';
import { assertLifeCycleIntegrity } from './validation';

export * from './model';
export * from './selectors';
export * from './validation';
export { LifeCycleDraft, lifeCycleResources } from './resolver';

/**
 * Explicit opt-in. Adds an empty life cycle (no births, no dependents) to a world that
 * already has the adult components a transition needs. Nothing else in the world changes.
 */
export function initializeLifeCycle(world: WorldState): void {
  invariant(!world.lifeCycle, 'Life cycle already enabled');
  invariant(world.life?.version === 2 && world.life.development && world.society && world.autonomy, 'The life cycle requires life v2, development, society and autonomy (phase04 or newer workload)');
  world.lifeCycle = { version: LIFECYCLE_VERSION, enabledAt: world.time, nextBirthSequence: 1, nextPersonSequence: 1, births: {}, dependents: {}, stats: emptyLifeCycleStats() };
  assertLifeCycleIntegrity(world);
}
