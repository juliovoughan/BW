import { describe, expect, it } from 'vitest';
import type { LifeState } from '../life-model';
import type { SkillState } from '../development-model';
import { fixtureWorld } from '../test-fixture';
import { developmentCatalog, developmentCatalogSchema, getActorSkillLevel, getEffectivePersonality, getReputation, getSkillLevel, getSkillNextDecayAt, migrateDevelopment, settleSkill, xpForLevel } from './index';

const DAY = 1440;
const skill = (xp = 430): SkillState => ({ id: 'service', xp, learnedAt: 420, lastPracticedAt: 420, lastSettledAt: 420 });
function worldWithLife() {
  const world = fixtureWorld();
  world.life = { version: 1, profiles: {}, goods: {}, inventories: {}, markets: {}, objectDefinitions: {}, objects: {}, activeActions: {}, jobs: {}, expenses: {}, lastNeedsAt: world.time, stats: { produced: 0, consumed: 0, trades: 0, wagesCents: 0, expensesCents: 0, defaultsCents: 0 } } satisfies LifeState;
  world.life.profiles.player = { actorId: 'player', appearance: { gender: 'nonbinary', hairStyle: 'short', face: 'oval', skin: 1, hair: 2, shirt: 3 }, traits: [
    { id: 'patient', source: 'creation', acquiredAt: 200 }, { id: 'working-class', source: 'scenario', acquiredAt: 200 },
    { id: 'first-earner', source: 'gameplay', acquiredAt: 300 }, { id: 'well-connected', source: 'scenario', acquiredAt: 200 },
    { id: 'author-custom', source: 'gameplay', acquiredAt: 350 },
  ] };
  world.citizens.alice!.traits = ['curious']; world.citizens.alice!.skills = { work: 100, social: 0 };
  return world;
}

describe('development data and skill math', () => {
  it('validates definitions strictly and rejects ambiguous IDs and invalid rules', () => {
    expect(developmentCatalog.personalities).toHaveLength(8);
    const copy = structuredClone(developmentCatalog); copy.social[0]!.id = 'patient';
    expect(() => developmentCatalogSchema.parse(copy)).toThrow(/unique/);
    expect(() => developmentCatalogSchema.parse({ ...developmentCatalog, unused: true })).toThrow();
    expect(() => developmentCatalogSchema.parse({ ...developmentCatalog, skillRules: { ...developmentCatalog.skillRules, decayXpPerDay: 0 } })).toThrow();
  });
  it('unlocks level1 at30XP and projects every configured threshold without mutation', () => {
    const state = skill(); const before = structuredClone(state);
    expect(getSkillLevel(undefined, 420)).toBe(0);
    expect(getSkillLevel({ ...state, xp: 29, learnedAt: undefined }, 420)).toBe(0);
    for (let level = 1; level <= 10; level++) expect(getSkillLevel({ ...state, xp: xpForLevel(level) }, 420)).toBe(level);
    expect(getSkillLevel({ ...state, xp: 100000 }, 420)).toBe(10);
    expect(state).toEqual(before);
    expect(() => xpForLevel(0)).toThrow(); expect(() => getSkillLevel(state, -1)).toThrow();
  });
  it('has seven days grace, decays completed idle days and never forgets a learned skill', () => {
    const state = skill(130);
    expect(settleSkill(state, 420 + DAY * 7).xp).toBe(130);
    expect(settleSkill(state, 420 + DAY * 8).xp).toBe(120);
    expect(getSkillLevel(state, 420 + DAY * 8)).toBe(1);
    expect(getSkillLevel(state, 420 + DAY * 1000)).toBe(1);
    expect(settleSkill(state, 420 + DAY * 1000).xp).toBe(30);
    expect(getSkillNextDecayAt(state, 420)).toBe(420 + DAY * 8);
    expect(getSkillNextDecayAt(skill(30), 420)).toBeUndefined();
  });
  it('keeps the next-decay boundaries for partially settled, floored and never-learned skills', () => {
    const state = skill(50), first = 420 + DAY * 7;
    // [now, next boundary]: 50 XP decays twice before reaching the permanent 30 XP floor.
    for (const [now, next] of [[420, first + DAY], [first, first + DAY], [first + DAY - 1, first + DAY],
      [first + DAY, first + DAY * 2], [first + DAY * 2 - 1, first + DAY * 2], [first + DAY * 2, undefined]] as const)
      expect(getSkillNextDecayAt(state, now)).toBe(next);
    // Already settled for one day: that day must not be subtracted again.
    const partial = { ...skill(40), lastSettledAt: first + DAY };
    expect(getSkillNextDecayAt(partial, first + DAY)).toBe(first + DAY * 2);
    expect(getSkillNextDecayAt(partial, first + DAY * 2)).toBeUndefined();
    expect(getSkillNextDecayAt(undefined, 420)).toBeUndefined();
    expect(getSkillNextDecayAt({ ...state, learnedAt: undefined }, 420)).toBeUndefined();
  });
  it('rejects the same inputs as before', () => {
    expect(() => getSkillNextDecayAt(undefined, -1)).toThrow(RangeError);
    expect(() => getSkillNextDecayAt(skill(), 420.5)).toThrow(RangeError);
    for (const bad of [{ xp: -1 }, { xp: 1.5 }, { lastPracticedAt: 421 }, { lastSettledAt: 421 }]) {
      expect(() => getSkillNextDecayAt({ ...skill(), ...bad }, 420)).toThrow(/Invalid skill state/);
      expect(() => settleSkill({ ...skill(), ...bad }, 420)).toThrow(/Invalid skill state/);
      expect(() => settleSkill({ ...skill(), ...bad, learnedAt: undefined }, 420)).toThrow(/Invalid skill state/);
    }
    // A never-learned skill has no decay, so its state is not inspected here.
    expect(getSkillNextDecayAt({ ...skill(), xp: -1, learnedAt: undefined }, 420)).toBeUndefined();
  });
  it('reads without mutating and always settles into a detached state with the same key order', () => {
    for (const state of [skill(130), { ...skill(10), learnedAt: undefined }]) {
      const input = Object.freeze(state), before = JSON.stringify(input);
      for (const now of [420, 420 + DAY * 8]) {
        getSkillNextDecayAt(input, now);
        const settled = settleSkill(input, now);
        expect(settled).not.toBe(input);
        expect(Object.keys(settled)).toEqual(Object.keys(input));
        settled.xp = 9999;
      }
      expect(JSON.stringify(input)).toBe(before);
    }
  });
  it('settling in batches is identical to one long advance and practice resets the inactivity horizon', () => {
    const original = skill(830);
    let split = original;
    for (let day = 1; day <= 40; day++) split = settleSkill(split, 420 + day * DAY);
    expect(split).toEqual(settleSkill(original, 420 + 40 * DAY));
    const practiced = { ...split, lastPracticedAt: 420 + DAY * 40 };
    expect(settleSkill(practiced, 420 + DAY * 47).xp).toBe(practiced.xp);
    expect(() => settleSkill(split, 0)).toThrow();
  });
});

describe('v1 development migration and pure projections', () => {
  it('separates personality, collective reputation, background, milestone and quarantined IDs', () => {
    const world = worldWithLife(); const player = structuredClone(world.player), cash = structuredClone(world.accounts);
    migrateDevelopment(world);
    const actor = world.life!.development!.actors.player!;
    expect(world.life!.version).toBe(2);
    expect(actor.personality.patient).toMatchObject({ active: true, intensity: 50, source: 'creation', acquiredAt: 200 });
    expect(actor.backgrounds).toEqual(['working-class']); expect(actor.backgroundOrigins).toEqual({ 'working-class': { id: 'working-class', source: 'scenario', acquiredAt: 200 } });
    expect(actor.milestones).toEqual([{ id: 'first-earner', source: 'gameplay', at: 300 }]);
    expect(actor.legacyTraits).toEqual([{ id: 'author-custom', source: 'gameplay', acquiredAt: 350 }]);
    expect(getReputation(world, 'coast', 'player')['well-connected']?.active).toBe(true);
    expect(getReputation(world, 'forest', 'player')).toEqual({});
    expect(world.life!.profiles.player!.traits).toEqual([{ id: 'patient', source: 'creation', acquiredAt: 200 }]);
    expect(world.player).toEqual(player); expect(world.accounts).toEqual(cash);
  });
  it('migrates old skill extremes without retroactive loss and freezes dead actor skill views', () => {
    const world = worldWithLife(); world.time = 100 * DAY;
    migrateDevelopment(world);
    const actor = world.life!.development!.actors.alice!;
    expect(getSkillLevel(actor.skills.service, world.time)).toBe(10);
    expect(getSkillLevel(actor.skills.communication, world.time)).toBe(1);
    expect(actor.skills.service!.lastPracticedAt).toBe(world.time);
    world.citizens.alice!.alive = false;
    world.archives.alice = { id: 'alice', name: 'Alice', age: 28, bornAt: -1, diedAt: world.time, cause: 'test', occupation: 'shopkeeper', relationships: {}, biography: [], pendingConsequences: [] };
    world.time += DAY * 1000;
    expect(getActorSkillLevel(world, 'alice', 'service')).toBe(10);
  });
  it('migration is idempotent and selectors do not mutate saves or expose state', () => {
    const world = worldWithLife(); migrateDevelopment(world);
    const snapshot = structuredClone(world); migrateDevelopment(world);
    const effective = getEffectivePersonality(world, 'alice');
    expect(effective.curiosity).toBeGreaterThan(world.citizens.alice!.personality.curiosity);
    effective.curiosity = 0;
    const belief = getReputation(world, 'coast', 'player'); belief['well-connected']!.active = false;
    expect(world).toEqual(snapshot);
    const absent = fixtureWorld(); migrateDevelopment(absent); expect(absent.life).toBeUndefined();
  });
  it('quarantines unknown skills, validates before committing, and freezes skills already dead at migration', () => {
    const world = worldWithLife(); world.citizens.alice!.skills.customCraft = 73;
    world.citizens.alice!.alive = false;
    world.archives.alice = { id: 'alice', name: 'Alice', age: 28, bornAt: -1, diedAt: 300, cause: 'test', occupation: 'shopkeeper', relationships: {}, biography: [], pendingConsequences: [] };
    migrateDevelopment(world);
    expect(world.life!.development!.actors.alice!.legacySkills).toEqual({ customCraft: 73 });
    expect(getActorSkillLevel(world, 'alice', 'service')).toBe(10);
    const corrupt = worldWithLife(); corrupt.citizens.bob!.skills.unknown = NaN;
    const before = structuredClone(corrupt);
    expect(() => migrateDevelopment(corrupt)).toThrow(/legacy skill/);
    expect(corrupt).toEqual(before);
  });
});
