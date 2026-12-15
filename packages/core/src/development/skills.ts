import type { SkillState } from '../development-model';
import { developmentCatalog } from './catalog';

const DAY = 1440;
const rules = developmentCatalog.skillRules;
function validTime(now: number): void { if (!Number.isSafeInteger(now) || now < 0) throw new RangeError('Skill time must be a nonnegative integer.'); }
export function xpForLevel(level: number): number {
  if (!Number.isInteger(level) || level < 1 || level > rules.maxLevel) throw new RangeError('Invalid skill level.');
  return rules.acquisitionXp + rules.levelFactor * (level - 1) ** 2;
}
const decayDayIndex = (at: number, firstDecayAt: number): number => Math.max(0, Math.floor((at - firstDecayAt) / DAY));
/** XP that settling at `now` would yield, with the same checks, without materialising the settled state. */
function settledXp(skill: SkillState, now: number): number {
  validTime(now);
  if (!Number.isSafeInteger(skill.xp) || skill.xp < 0 || !Number.isSafeInteger(skill.lastPracticedAt) || skill.lastPracticedAt < 0 || !Number.isSafeInteger(skill.lastSettledAt) || skill.lastSettledAt < 0 || now < skill.lastSettledAt || skill.lastPracticedAt > now) throw new Error('Invalid skill state or backwards settlement.');
  if (skill.learnedAt === undefined) return skill.xp;
  const firstDecayAt = skill.lastPracticedAt + rules.graceMinutes;
  const elapsedDays = decayDayIndex(now, firstDecayAt) - decayDayIndex(skill.lastSettledAt, firstDecayAt);
  return Math.max(rules.acquisitionXp, skill.xp - elapsedDays * rules.decayXpPerDay);
}
/** Whole-day decay is measured from the end of the grace period, never from read frequency. */
export function settleSkill(skill: SkillState, now: number): SkillState {
  const xp = settledXp(skill, now);
  return { ...skill, xp, lastSettledAt: now };
}
export function getSkillLevel(skill: SkillState | undefined, now: number): number {
  validTime(now);
  if (!skill || skill.learnedAt === undefined) return 0;
  const xp = settleSkill(skill, now).xp;
  return Math.min(rules.maxLevel, Math.max(1, Math.floor(Math.sqrt(Math.max(0, xp - rules.acquisitionXp) / rules.levelFactor)) + 1));
}
export function getSkillNextDecayAt(skill: SkillState | undefined, now: number): number | undefined {
  validTime(now);
  if (!skill || skill.learnedAt === undefined || settledXp(skill, now) <= rules.acquisitionXp) return undefined;
  const base = skill.lastPracticedAt + rules.graceMinutes;
  const next = base + (Math.max(0, Math.floor((now - base) / DAY)) + 1) * DAY;
  return Number.isSafeInteger(next) ? next : undefined;
}
