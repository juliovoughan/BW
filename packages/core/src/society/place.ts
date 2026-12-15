import type { WorldState } from '../model';
import { invariant } from '../validation';
import type { PlaceBelief } from './model';

/** Phase 15.7: revisable beliefs about one subject, whether a shop is open. */

/** A newer report needs at least this confidence, or at least the confidence it replaces. */
export const PLACE_REPORT_FLOOR = 0.5;

const lexical = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

export function enableBeliefRevision(world: WorldState): void {
  invariant(world.society, 'Belief revision requires the social systems (phase04 or newer)');
  world.society.beliefRevision ??= { version: 1, observations: 0, reports: 0, corrections: 0 };
}

/** Objective state at the current instant. Only direct observation reads it. */
export function isPlaceOpen(world: WorldState, placeId: string): boolean {
  const market = world.life?.markets[placeId];
  invariant(market, `Unknown observable place ${placeId}`);
  if (world.economics?.businesses[placeId]?.status === 'closed') return false;
  const minute = world.time % 1440;
  return market.opensAt < market.closesAt ? minute >= market.opensAt && minute < market.closesAt : minute >= market.opensAt || minute < market.closesAt;
}

/**
 * Whether `next` replaces `current`. Evidence is ranked by event time (never by
 * delivery time), then own observation, fewer hops, higher confidence and lexical
 * provenance. An older event never wins, and a replay changes nothing.
 */
export function supersedesPlaceBelief(next: PlaceBelief, current: PlaceBelief | undefined): boolean {
  if (!current) return true;
  invariant(next.placeId === current.placeId, 'Beliefs about different places cannot be compared');
  if (next.observedAt < current.observedAt) return false;
  // A later own observation is current evidence, whatever it replaces.
  if (next.hops === 0) return next.observedAt > current.observedAt || current.hops > 0 || next.open !== current.open;
  if (next.observedAt > current.observedAt) return next.confidence >= PLACE_REPORT_FLOOR || next.confidence >= current.confidence;
  if (current.hops === 0) return false;
  return (current.hops - next.hops || next.confidence - current.confidence
    || lexical(current.witnessId, next.witnessId) || lexical(current.sourceId, next.sourceId)) > 0;
}
