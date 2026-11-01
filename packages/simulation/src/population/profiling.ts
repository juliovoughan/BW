import type { BrainTier } from '@blackwater/core';

export const POPULATION_OPERATIONS = ['cohort', 'eligibility', 'context', 'state', 'needs', 'utility', 'planning', 'consequences', 'social', 'skills', 'scheduling'] as const;
export type PopulationOperation = typeof POPULATION_OPERATIONS[number];
export interface OperationCost { count: number; totalMs: number; maxMs: number }
export interface ActorCost { updates: number; decisions: number; transitions: number; totalMs: number; maxMs: number; lastMs: number }
export interface PopulationProfile {
  enabled: boolean;
  operations: Partial<Record<PopulationOperation, OperationCost>>;
  brains: Record<BrainTier, Partial<Record<PopulationOperation, OperationCost>>>;
  actors: Record<string, ActorCost>;
}
const add = (record: Partial<Record<PopulationOperation, OperationCost>>, operation: PopulationOperation, elapsed: number) => {
  const cost = record[operation] ??= { count: 0, totalMs: 0, maxMs: 0 };
  cost.count++; cost.totalMs += elapsed; cost.maxMs = Math.max(cost.maxMs, elapsed);
};

/** Optional wall-clock diagnostics. Neither measurements nor switches enter canonical world state. */
export class PopulationProfiler {
  enabled = false;
  private operations: PopulationProfile['operations'] = {};
  private brains: PopulationProfile['brains'] = { individual: {}, batch: {}, simple: {} };
  private actors: PopulationProfile['actors'] = {};
  start(): number { return this.enabled ? performance.now() : 0; }
  finish(operation: PopulationOperation, start: number, brain?: BrainTier): number {
    if (!this.enabled) return 0;
    const elapsed = performance.now() - start;
    add(this.operations, operation, elapsed);
    if (brain) add(this.brains[brain], operation, elapsed);
    return elapsed;
  }
  actor(id: string, elapsed: number, decision: boolean, transition: boolean): void {
    if (!this.enabled) return;
    const cost = this.actors[id] ??= { updates: 0, decisions: 0, transitions: 0, totalMs: 0, maxMs: 0, lastMs: 0 };
    cost.updates++; cost.decisions += Number(decision); cost.transitions += Number(transition);
    cost.totalMs += elapsed; cost.maxMs = Math.max(cost.maxMs, elapsed); cost.lastMs = elapsed;
  }
  snapshot(actorId?: string): PopulationProfile {
    return structuredClone({ enabled: this.enabled, operations: this.operations, brains: this.brains,
      actors: actorId ? (this.actors[actorId] ? { [actorId]: this.actors[actorId]! } : {}) : this.actors });
  }
  reset(): void { this.operations = {}; this.brains = { individual: {}, batch: {}, simple: {} }; this.actors = {}; }
}
