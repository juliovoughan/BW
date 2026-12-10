/**
 * Phase 15.0 logical spaces. A space is a named, capacity-bounded part of an
 * existing building; there are no interior graphics or interior coordinates.
 * The canonical location inside a building is `occupants[actorId] = spaceId`.
 * An actor absent from `occupants` is on the building's exterior side (or
 * anywhere else in the world). Occupancy counts are derived from this map.
 */
export type SpaceAccess = 'public' | 'resident' | 'worker';
/** Ordered refusal reasons. Evaluation stops at the first failing rule. */
export type SpaceRefusal = 'unknown' | 'absent' | 'closed' | 'access' | 'capacity';
/** Why an occupant left without an explicit passage. */
export type SpaceRelease = 'departure' | 'death' | 'residency';
export interface SpaceDefinition { id: string; buildingId: string; name: string; capacity: number; access: SpaceAccess[] }
/** A transition between `from` (null = building exterior) and `to`. Passing toward `to` or toward a `from` space is an admission. */
export interface SpaceEntrance { id: string; buildingId: string; from: string | null; to: string; open: boolean }
export interface SpaceStats {
  admissions: number; exits: number; doorChanges: number;
  refusals: Record<SpaceRefusal, number>;
  releases: Record<SpaceRelease, number>;
}
export interface SpaceState {
  version: 1;
  spaces: Record<string, SpaceDefinition>;
  entrances: Record<string, SpaceEntrance>;
  /** Canonical source of truth for interior location. */
  occupants: Record<string, string>;
  stats: SpaceStats;
}
/**
 * `space.pass` is strict: a refused passage rejects its whole proposal and counts nothing.
 * `space.attempt` must be the only command of its proposal: the resolver either applies the
 * passage or, at that same decision point, counts the canonical refusal reason once.
 * `space.exit` is explicit egress: a current occupant leaves the building in one step along the
 * deterministic egress route; it never admits anyone or occupies the spaces it crosses.
 */
export type SpaceCommand =
  | { type: 'space.pass'; actorId: string; entranceId: string }
  | { type: 'space.attempt'; actorId: string; entranceId: string }
  | { type: 'space.exit'; actorId: string }
  | { type: 'space.door'; entranceId: string; open: boolean }
  | { type: 'space.release'; actorId: string; reason: SpaceRelease };
export type SpacePassage = { ok: true; from: string | null; to: string | null } | { ok: false; reason: SpaceRefusal };
export type SpaceEgress = { ok: true; from: string; route: string[] } | { ok: false; reason: SpaceRefusal };
/** Emitted only when a `space.attempt` refusal is committed. */
export interface SpaceRefusalEvent { actorId: string; entranceId: string; reason: SpaceRefusal; at: number }
