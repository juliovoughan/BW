import {
  developmentCatalog, settleSkill, xpForLevel,
  type ActorDevelopment, type DevelopmentEvidence, type PersonalityState, type SocialState,
} from '@blackwater/core';

const DAY = 1440;

/** A behaviour can reinforce or contradict one trait only once per logical day. */
export function applyPersonality(actor: ActorDevelopment, evidence: DevelopmentEvidence): boolean {
  const day = Math.floor(evidence.at / DAY);
  const old = actor.personality[evidence.targetId];
  const rules = developmentCatalog.personalityRules;
  const contradiction = evidence.kind === 'personality.contradict';
  if (contradiction && (evidence.cause !== 'voluntary' || !old?.active)) return false;
  const state: PersonalityState = old ? { ...old } : {
    id: evidence.targetId, active: false, intensity: 0, source: 'gameplay', acquiredAt: evidence.at,
    supportDays: 0, contradictionDays: 0, lastSupportDay: -1, lastContradictionDay: -1,
  };
  if (contradiction) {
    if (state.lastContradictionDay === day) return false;
    state.lastContradictionDay = day; state.contradictionDays++;
    state.intensity = Math.max(0, state.intensity - rules.contradictionPerDay);
    if (state.intensity === 0 && state.contradictionDays >= rules.minimumContradictionDays) {
      state.active = false; state.supportDays = 0;
    }
  } else {
    if (state.lastSupportDay === day) return false;
    state.lastSupportDay = day; state.supportDays++;
    if (state.active) state.intensity = Math.min(100, state.intensity + rules.reinforcementPerDay);
    else if (state.supportDays >= rules.acquisitionDays) {
      state.active = true; state.intensity = rules.initialIntensity; state.acquiredAt = evidence.at;
      state.source = old?.source ?? 'gameplay'; state.contradictionDays = 0;
    }
  }
  actor.personality[evidence.targetId] = state;
  return true;
}

export function applyPractice(actor: ActorDevelopment, evidence: DevelopmentEvidence): boolean {
  const old = actor.skills[evidence.targetId];
  const skill = old ? settleSkill(old, evidence.at) : { id: evidence.targetId, xp: 0, lastPracticedAt: evidence.at, lastSettledAt: evidence.at };
  const earned = evidence.minutes! * developmentCatalog.skillRules.xpPerMinute;
  skill.xp = Math.min(xpForLevel(developmentCatalog.skillRules.maxLevel), skill.xp + earned);
  if (skill.learnedAt === undefined && skill.xp >= developmentCatalog.skillRules.acquisitionXp) skill.learnedAt = evidence.at;
  skill.lastPracticedAt = evidence.at; skill.lastSettledAt = evidence.at;
  actor.skills[evidence.targetId] = skill;
  return true;
}

/** Collective states never decay with time; only a witnessed contradiction removes one. */
export function applySocial(old: SocialState | undefined, evidence: DevelopmentEvidence): SocialState | undefined {
  const day = Math.floor(evidence.at / DAY);
  const state: SocialState = old ? { ...old } : { id: evidence.targetId, active: false, supportDays: 0, lastSupportDay: -1, recoveryDays: 0, source: 'gameplay' };
  if (evidence.kind === 'social.contradict') {
    if (evidence.cause !== 'voluntary') return undefined;
    state.active = false;
    if (state.acquiredAt !== undefined) state.lostAt = evidence.at;
    state.lastContradictionAt = evidence.at; state.recoveryDays = 0;
    if (state.acquiredAt === undefined) state.supportDays = 0;
    return state;
  }
  if (state.lastSupportDay === day || state.lastContradictionAt !== undefined && day <= Math.floor(state.lastContradictionAt / DAY)) return undefined;
  state.lastSupportDay = day; state.supportDays++;
  if (state.lostAt !== undefined && !state.active) {
    state.recoveryDays++;
    if (state.recoveryDays >= developmentCatalog.socialRules.recoveryDays) state.active = true;
  } else if (!state.active && state.supportDays >= developmentCatalog.socialRules.acquisitionDays) {
    state.active = true; state.acquiredAt = evidence.at;
  }
  return state;
}
