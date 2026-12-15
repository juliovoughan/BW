import type { Tick } from '../model';

export type EncounterKind = 'conversation' | 'career' | 'help' | 'conflict';
export type FactClaim =
  | { type: 'training-advice'; workplaceId: string; skillId: 'service'; method: 'paid-practice' }
  | { type: 'job-requirement'; workplaceId: string; roleId: string; skillId: string; minimumLevel: number }
  | { type: 'encounter'; a: string; b: string; kind: EncounterKind }
  | { type: 'incident'; subjectId: string; label: string };
export interface WorldFact {
  id: string; at: Tick; regionId: string; entityIds: string[]; claim: FactClaim;
  origin: 'observation' | 'institution'; institutionId?: string;
  importance: number; disclosure: 'public' | 'private' | 'secret'; transmissions: number;
}
export interface InformationSource { kind: 'witness' | 'institution' | 'person' | 'legacy'; id?: string }
/** Information received is a record of its source, not access to objective truth. */
export interface CharacterKnowledge {
  factId: string; learnedAt: Tick; source: InformationSource; certainty: number;
  receivedClaim: FactClaim; hops: number; lastSharedDay: number;
}
export interface CharacterBelief {
  factId: string; claim: FactClaim; confidence: number; source: InformationSource; updatedAt: Tick;
}
/** One revisable belief per place (Phase 15.7, opt-in). */
export interface PlaceBelief {
  placeId: string; open: boolean;
  /** When the witness saw it (event time). */
  observedAt: Tick;
  /** When the holder got it (delivery time). Never used to rank evidence. */
  receivedAt: Tick;
  /** Who saw it, and who delivered it to the holder. Both are the holder for own observations. */
  witnessId: string; sourceId: string; hops: number; confidence: number;
}
export interface SocialMemory {
  id: string; at: Tick; kind: 'meeting' | 'information' | 'conflict' | 'bond';
  actorIds: string[]; factId?: string; importance: number; protected: boolean;
}
export interface SocialInteraction { at: Tick; kind: EncounterKind; factId?: string; affinityDelta: number; trustDelta: number }
export interface SocialContact {
  actorId: string; familiarity: number; affinity: number; trust: number; respect: number;
  friendship: number; rivalry: number; emotionalCloseness: number; lastInteraction: Tick;
  history: SocialInteraction[];
}
export interface FormalBond {
  id: string; a: string; b: string; kind: 'siblings' | 'marriage'; establishedAt: Tick;
}
export interface SocialActor {
  actorId: string; contacts: Record<string, SocialContact>;
  knowledge: Record<string, CharacterKnowledge>; beliefs: Record<string, CharacterBelief>; memories: SocialMemory[];
  encounterDay: number; encountersToday: number; lastEncounterAt: Tick; updates: number;
  lastDecision?: { at: Tick; targetId: string; kind: EncounterKind; reason: string };
  placeBeliefs?: Record<string, PlaceBelief>;
}
export interface SocietySettings {
  interactionRadius: number; intervalMinutes: number; minimumEncounterInterval: number;
  maxEncountersPerDay: number; maxContacts: number; maxKnowledge: number;
  maxRumorHops: number; maxFactTransmissions: number; distortionChance: number;
}
export interface SocietyState {
  version: 1; initializedAt: Tick; actors: Record<string, SocialActor>; facts: Record<string, WorldFact>;
  bonds: Record<string, FormalBond>; nextEncounterSequence: number; settings: SocietySettings;
  stats: { encounters: number; conflicts: number; transmissions: number; distortedTransmissions: number; facts: number };
  /** Absent in worlds that never opted in. */
  beliefRevision?: { version: 1; observations: number; reports: number; corrections: number };
}
export interface SocialTransmission { from: string; to: string; factId: string; claim: FactClaim; confidence: number; distorted: boolean }
export type SocietyCommand =
  | { type: 'social.relationship'; a: string; b: string; affinity: number; trust: number }
  | { type: 'social.advice'; sequence: number; learnerId: string; mentorId: string; workplaceId: string }
  | { type: 'social.encounter'; sequence: number; a: string; b: string; kind: EncounterKind; reason: string; transmissions: SocialTransmission[] }
  | { type: 'social.discover-job'; actorId: string; workplaceId: string; roleId: string; skillId: string; minimumLevel: number }
  | { type: 'social.fact'; fact: WorldFact; witnessIds: string[] }
  /** The observed status is read from the world, never supplied by the caller. */
  | { type: 'social.observe-place'; placeId: string; witnessIds: string[] }
  | { type: 'social.bond'; bond: FormalBond; consentIds: string[] };

export const DEFAULT_SOCIETY_SETTINGS: SocietySettings = {
  interactionRadius: 80, intervalMinutes: 60, minimumEncounterInterval: 180, maxEncountersPerDay: 3,
  maxContacts: 32, maxKnowledge: 64, maxRumorHops: 3, maxFactTransmissions: 12, distortionChance: 0.08,
};
export function jobFactId(workplaceId: string, roleId = 'qualified-service'): string { return `job:${workplaceId}:${roleId}`; }
