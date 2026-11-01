import type { Tick } from './model';
import type { AcquiredTrait } from './life-model';

export type PersonalityId = 'diligent' | 'curious' | 'patient' | 'outgoing' | 'resourceful' | 'resilient' | 'determined' | 'independent' | string;
export type SkillId = 'service' | 'communication' | 'study' | string;
export type EvidenceKind = 'practice' | 'personality.support' | 'personality.contradict' | 'social.support' | 'social.contradict';
export type InterruptionCause = 'voluntary' | 'weather' | 'movement' | 'system';
export interface PersonalityState {
  id: string; active: boolean; intensity: number; source: AcquiredTrait['source']; acquiredAt: Tick;
  supportDays: number; contradictionDays: number; lastSupportDay: number; lastContradictionDay: number;
}
export interface SkillState { id: string; xp: number; learnedAt?: Tick; lastPracticedAt: Tick; lastSettledAt: Tick }
export interface Milestone { id: string; source: AcquiredTrait['source']; at: Tick }
export interface ActorDevelopment {
  actorId: string; personality: Record<string, PersonalityState>; skills: Record<string, SkillState>;
  backgrounds: string[]; backgroundOrigins?: Record<string, AcquiredTrait>; milestones: Milestone[]; legacyTraits: AcquiredTrait[]; legacySkills?: Record<string, number>;
}
export interface SocialState {
  id: string; active: boolean; acquiredAt?: Tick; supportDays: number; lastSupportDay: number;
  lostAt?: Tick; recoveryDays: number; lastContradictionAt?: Tick; source: AcquiredTrait['source'];
}
export interface DevelopmentEvidence {
  id: string; actorId: string; kind: EvidenceKind; targetId: string; at: Tick;
  minutes?: number; communityId?: string; witnessIds?: string[]; institutionId?: string;
  cause?: InterruptionCause;
}
export interface QueuedEvidence extends DevelopmentEvidence { sequence: number }
/** Exact IDs grouped by their final ':' separator; no hashes or probabilistic membership. */
export interface ReceiptArchive {
  version: 1; count: number;
  blocks: { prefix: string; suffixes: string[] }[];
}
export interface DevelopmentState {
  version: 1 | 2; actors: Record<string, ActorDevelopment>;
  reputations: Record<string, Record<string, Record<string, SocialState>>>;
  pending: QueuedEvidence[]; nextSequence: number; processedSequence: number;
  /** Deduplication receipts are persisted independently of the presentation log. */
  receipts: Record<string, true>;
  /** Version 2 consolidates only processed receipts here; pending receipts remain hot. */
  receiptArchive?: ReceiptArchive;
  stats: { evidenceRecorded: number; evidenceProcessed: number; personalityChanges: number; skillChanges: number; reputationChanges: number };
}
export type DevelopmentCommand =
  | { type: 'development.record'; evidence: DevelopmentEvidence }
  | { type: 'development.actor'; actor: ActorDevelopment }
  | { type: 'development.social'; communityId: string; actorId: string; state: SocialState }
  | { type: 'development.consume'; throughSequence: number }
  | { type: 'development.stats'; key: keyof DevelopmentState['stats']; delta: number };
