/**
 * Phase 15.5 injury, rest and clinic care (opt-in, headless). One simple persistent injury per actor, measured
 * in logical minutes of recovery work. Rest (sleeping) recovers faster; a completed clinic service (15.4) gives
 * one fixed credit. Nothing here owns money or reservations: treatment is a side effect of the 15.4 booking
 * completing, in the same resolver transaction as its single charge.
 */
export type InjuryStatus = 'open' | 'healed' | 'closed';
export interface Injury {
  id: string;
  actorId: string;
  severity: 1 | 2 | 3;
  startedAt: number;
  /** Health the actor had when injured and how much the injury took off; both fixed at the start. */
  healthBefore: number;
  lostHealth: number;
  /** Recovery work needed in minutes; progress reaches it when healed. */
  needMinutes: number;
  progressMinutes: number;
  /** Minutes of progress that were earned asleep (the part that rest sped up). */
  restedMinutes: number;
  /** Logical minute up to which progress has been credited. */
  lastAt: number;
  status: InjuryStatus;
  /** Set once, by the completed clinic booking that treated it. */
  treatedAt?: number;
  treatedBy?: string;
  endedAt?: number;
}
export interface CareStats { injured: number; healed: number; closed: number; treated: number }
export interface CareState { version: 1; injuries: Record<string, Injury>; stats: CareStats }
export type CareCommand =
  | { type: 'care.injure'; actorId: string; severity: 1 | 2 | 3 }
  | { type: 'care.settle'; injuryId: string };
