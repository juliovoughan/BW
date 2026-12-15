import { describe, expect, it } from 'vitest';
import {
  EventBus, RandomStreams, StateResolver, WorldScheduler, assertWorldIntegrity, createSave,
  migrateDevelopment, parseSave, serializeSave, xpForLevel,
  type DevelopmentEvidence, type WorldCommand, type WorldState,
} from '@blackwater/core';
import { fixtureWorld } from '../../../core/src/test-fixture';
import { initializeLife } from '../life';
import { CharacterDevelopmentEngine } from './engine';

const DAY = 1440;
function harness(source?: ReturnType<typeof createSave>) {
  let world: WorldState, rng: RandomStreams, scheduler: WorldScheduler;
  if (source) { world = structuredClone(source.world); rng = RandomStreams.fromSnapshot(source.rng); scheduler = WorldScheduler.fromSnapshot(source.scheduler); }
  else {
    world = fixtureWorld();
    world.regions.forest = { ...structuredClone(world.regions.coast!), id: 'forest', name: 'Forest', biome: 'forest', center: { x: 5000, y: 0, regionId: 'forest' } };
    world.buildings['forest-shop'] = { ...structuredClone(world.buildings.shop!), id: 'forest-shop', accountId: 'account:forest-shop', employees: [], position: { x: 5000, y: 0, regionId: 'forest' } };
    world.accounts['account:forest-shop'] = { id: 'account:forest-shop', ownerId: 'forest-shop', balanceCents: 1000 };
    initializeLife(world); migrateDevelopment(world);
    rng = new RandomStreams(world.seed); scheduler = new WorldScheduler(world.time);
  }
  const bus = new EventBus(), resolver = new StateResolver(world, bus);
  const ctx = { world, rng, scheduler, bus, resolver }, engine = new CharacterDevelopmentEngine(ctx);
  engine.install();
  let serial = 0;
  const advance = (minutes: number) => scheduler.advanceTo(world.time + minutes, { onTime: at => { world.time = at; } });
  const commit = (commands: WorldCommand[]) => {
    const result = resolver.resolve([{ id: `fixture:${++serial}:${world.revision}`, source: 'test', priority: 100, commands }]);
    expect(result.rejected).toEqual([]); return result;
  };
  const record = (kind: DevelopmentEvidence['kind'], targetId: string, extras: Partial<DevelopmentEvidence> = {}) => {
    const evidence: DevelopmentEvidence = { id: `event:${++serial}:${world.time}:${world.revision}`, actorId: 'player', kind, targetId, at: world.time, ...extras };
    const result = engine.record(evidence); expect(result.ok, result.reason).toBe(true); return evidence;
  };
  const save = () => createSave(world, rng, scheduler);
  return { ...ctx, engine, advance, commit, record, save };
}

describe('persistent character development', () => {
  it('does not grant personality or skills by simply waiting', () => {
    const h = harness(); h.advance(100 * DAY);
    expect(h.engine.personality('player')).toEqual({});
    expect(h.engine.skill('player', 'study').learned).toBe(false);
    expect(h.world.life!.development!.stats.evidenceRecorded).toBe(0);
    expect(h.scheduler.pending.some(t => t.kind === 'development.process')).toBe(false);
  });
  it('requires seven distinct days, caps same-day repetition and reinforces gradually', () => {
    const h = harness();
    for (let i = 0; i < 100; i++) h.record('personality.support', 'curious');
    h.advance(0);
    expect(h.engine.personality('player').curious!.supportDays).toBe(1);
    expect(h.engine.personality('player').curious!.active).toBe(false);
    for (let i = 0; i < 6; i++) { h.advance(DAY); h.record('personality.support', 'curious'); h.advance(0); }
    const acquired = h.engine.personality('player').curious!;
    expect(acquired.active).toBe(true); expect(acquired.intensity).toBe(50); expect(acquired.acquiredAt).toBe(h.world.time);
    h.advance(DAY); h.record('personality.support', 'curious'); h.advance(0);
    expect(h.engine.personality('player').curious!.intensity).toBe(51);
    assertWorldIntegrity(h.world);
  });
  it('does not remove personality before thirty contradictory days and ignores forced interruptions', () => {
    const h = harness(); h.commit([{ type: 'trait.acquire', actorId: 'player', traitId: 'diligent' }]);
    for (const cause of ['weather', 'movement', 'system'] as const) h.record('personality.contradict', 'diligent', { cause });
    h.advance(0); expect(h.engine.personality('player').diligent!.intensity).toBe(50);
    for (let day = 0; day < 30; day++) {
      if (day) h.advance(DAY);
      h.record('personality.contradict', 'diligent', { cause: 'voluntary' }); h.advance(0);
      expect(h.engine.personality('player').diligent!.active).toBe(day < 29);
    }
    expect(h.engine.personality('player').diligent!.intensity).toBe(0);
    assertWorldIntegrity(h.world);
  });
  it('learns at one XP per practiced minute regardless of personality and caps XP', () => {
    const h = harness();
    h.record('practice', 'study', { minutes: 29 }); h.advance(0);
    expect(h.engine.skill('player', 'study')).toMatchObject({ learned: false, level: 0, xp: 29 });
    h.record('practice', 'study', { minutes: 1 }); h.advance(0);
    expect(h.engine.skill('player', 'study')).toMatchObject({ learned: true, level: 1, xp: 30 });
    h.record('practice', 'study', { minutes: 100 }); h.advance(0);
    expect(h.engine.skill('player', 'study').level).toBe(2);
    h.commit([{ type: 'trait.acquire', actorId: 'player', traitId: 'curious' }]);
    h.record('practice', 'study', { minutes: 100 }); h.advance(0);
    expect(h.engine.skill('player', 'study').xp).toBe(230);
    h.record('practice', 'study', { minutes: 525600 }); h.advance(0);
    expect(h.engine.skill('player', 'study')).toMatchObject({ level: 10, xp: xpForLevel(10) });
    assertWorldIntegrity(h.world);
  });
  it('preserves acquired skills through long inactivity but lowers their level to the permanent floor', () => {
    const h = harness(); h.record('practice', 'study', { minutes: 500 }); h.advance(0);
    const before = h.engine.skill('player', 'study');
    h.advance(7 * DAY);
    expect(h.engine.skill('player', 'study').xp).toBe(before.xp);
    h.advance(DAY);
    expect(h.engine.skill('player', 'study').xp).toBe(before.xp - 10);
    h.advance(1000 * DAY);
    expect(h.engine.skill('player', 'study')).toMatchObject({ learned: true, level: 1, xp: 30 });
    expect(h.engine.skill('player', 'study').nextDecayAt).toBeUndefined();
    assertWorldIntegrity(h.world);
  });
  it('makes social acquisition harder than loss, retains it indefinitely, and requires new recovery days', () => {
    const h = harness();
    const proof = { communityId: 'coast', institutionId: 'shop' };
    for (let i = 0; i < 5; i++) {
      if (i) h.advance(DAY);
      h.record('social.support', 'reliable', proof); h.advance(0);
      expect(h.engine.reputation('player', 'coast').reliable!.active).toBe(i === 4);
    }
    h.advance(100 * DAY); expect(h.engine.reputation('player', 'coast').reliable!.active).toBe(true);
    h.record('social.contradict', 'reliable', { ...proof, cause: 'weather' }); h.advance(0);
    expect(h.engine.reputation('player', 'coast').reliable!.active).toBe(true);
    h.record('social.contradict', 'reliable', { ...proof, cause: 'voluntary' }); h.advance(0);
    expect(h.engine.reputation('player', 'coast').reliable!.active).toBe(false);
    h.record('social.support', 'reliable', proof); h.advance(0);
    expect(h.engine.reputation('player', 'coast').reliable!.recoveryDays).toBe(0);
    for (let i = 0; i < 3; i++) { h.advance(DAY); h.record('social.support', 'reliable', proof); h.advance(0); }
    expect(h.engine.reputation('player', 'coast').reliable!.active).toBe(true);
    expect(h.engine.reputation('player', 'forest')).toEqual({});
    assertWorldIntegrity(h.world);
  });
  it('rejects remote or private social evidence and keeps community evaluations separate', () => {
    const h = harness();
    expect(h.engine.record({ id: 'unseen', actorId: 'player', kind: 'social.support', targetId: 'reliable', at: h.world.time, communityId: 'coast' }).ok).toBe(false);
    expect(h.engine.record({ id: 'remote', actorId: 'player', kind: 'social.support', targetId: 'reliable', at: h.world.time, communityId: 'forest', institutionId: 'forest-shop' }).ok).toBe(false);
    h.record('social.support', 'reliable', { communityId: 'coast', witnessIds: ['alice'] }); h.advance(0);
    h.commit([{ type: 'entity.move', actorId: 'player', to: { x: 5000, y: 0, regionId: 'forest' }, reason: 'travel fixture' }]);
    h.record('social.support', 'reliable', { communityId: 'forest', institutionId: 'forest-shop' }); h.advance(0);
    expect(h.engine.reputation('player', 'coast').reliable!.supportDays).toBe(1);
    expect(h.engine.reputation('player', 'forest').reliable!.supportDays).toBe(1);
    assertWorldIntegrity(h.world);
  });
  it('deduplicates source IDs before and after processing and does not alter state during inspection', () => {
    const h = harness(); const event = h.record('practice', 'study', { minutes: 30 });
    expect(h.engine.record(event).ok).toBe(true); h.advance(0);
    expect(h.engine.record(event).ok).toBe(true); h.advance(0);
    expect(h.world.life!.development!.stats).toMatchObject({ evidenceRecorded: 1, evidenceProcessed: 1 });
    expect(h.engine.skill('player', 'study').xp).toBe(30);
    const before = serializeSave(h.save());
    const view = h.engine.inspect('player'); view.skills.study!.xp = 9999; view.backgrounds.push('fake');
    h.engine.personality('player'); h.engine.reputation('player', 'coast');
    expect(serializeSave(h.save())).toBe(before);
  });
  it('restores pending evidence, personality candidates and scheduled decay byte-for-byte', () => {
    const h = harness(); h.record('practice', 'study', { minutes: 200 }); h.record('personality.support', 'curious');
    const original = serializeSave(h.save()); const loaded = harness(parseSave(original));
    expect(serializeSave(loaded.save())).toBe(original);
    h.advance(0); loaded.advance(0);
    h.advance(20 * DAY); loaded.advance(20 * DAY);
    expect(serializeSave(loaded.save())).toBe(serializeSave(h.save()));
    expect(h.bus.errors).toEqual([]); expect(loaded.bus.errors).toEqual([]);
  });
  it('resumes a partly decayed skill after reload and leaves an earlier snapshot detached', () => {
    const h = harness(); const practicedAt = h.world.time;
    h.record('practice', 'study', { minutes: 500 }); h.advance(0); h.advance(9 * DAY);
    const held = h.save(), bytes = serializeSave(held);
    const loaded = harness(parseSave(bytes));
    for (const x of [h, loaded]) expect(x.engine.skill('player', 'study')).toMatchObject({ xp: 480, nextDecayAt: practicedAt + 10 * DAY });
    h.advance(3 * DAY);
    expect(loaded.engine.skill('player', 'study').xp).toBe(480);
    loaded.advance(3 * DAY);
    expect(h.engine.skill('player', 'study')).toMatchObject({ xp: 450, nextDecayAt: practicedAt + 13 * DAY });
    expect(serializeSave(loaded.save())).toBe(serializeSave(h.save()));
    expect(serializeSave(held)).toBe(bytes);
    assertWorldIntegrity(h.world); assertWorldIntegrity(loaded.world);
    expect(h.bus.errors).toEqual([]); expect(loaded.bus.errors).toEqual([]);
  });
  it('produces the same final save regardless of time-advance chunk sizes', () => {
    const a = harness(); a.record('practice', 'study', { minutes: 1000 }); a.advance(0);
    const b = harness(parseSave(serializeSave(a.save())));
    a.advance(60 * DAY);
    for (let i = 0; i < 120; i++) b.advance(DAY / 2);
    expect(serializeSave(a.save())).toBe(serializeSave(b.save()));
  });
  it('retains learned knowledge but stops decay and further evidence when a citizen dies', () => {
    const h = harness(); h.record('practice', 'study', { actorId: 'alice', minutes: 300 }); h.advance(0);
    h.advance(9 * DAY);
    h.commit([{ type: 'citizen.die', citizenId: 'alice', cause: 'fixture', pendingConsequences: ['inheritance'] }]);
    const dead = structuredClone(h.world.life!.development!.actors.alice);
    const level = h.engine.skill('alice', 'study');
    expect(h.engine.record({ id: 'dead-practice', actorId: 'alice', kind: 'practice', targetId: 'study', minutes: 100, at: h.world.time }).ok).toBe(false);
    h.advance(100 * DAY);
    expect(h.world.life!.development!.actors.alice).toEqual(dead);
    expect(h.engine.skill('alice', 'study')).toEqual(level);
    expect(h.world.archives.alice!.pendingConsequences).toEqual(['inheritance']);
    assertWorldIntegrity(h.world);
  });
  it('uses bounded processing batches and at most one decay task per cohort', () => {
    const h = harness();
    for (let i = 0; i < 300; i++) h.record('practice', 'study', { minutes: 1 });
    expect(h.scheduler.pending.filter(t => t.kind === 'development.process')).toHaveLength(1);
    const result = h.advance(0);
    expect(result.executed).toBe(3);
    expect(h.world.life!.development!.stats.evidenceProcessed).toBe(300);
    expect(h.scheduler.pending.filter(t => t.kind === 'development.decay')).toHaveLength(1);
    expect(h.world.life!.development!.pending).toEqual([]);
    assertWorldIntegrity(h.world);
  });
  it('rolls back evidence receipts and development updates when any command fails', () => {
    const h = harness();
    const before = serializeSave(h.save());
    const evidence: DevelopmentEvidence = { id: 'failed-record', actorId: 'player', kind: 'practice', targetId: 'study', minutes: 30, at: h.world.time };
    const result = h.resolver.resolve([{ id: 'atomic-failure', source: 'test', priority: 100, commands: [
      { type: 'development.record', evidence },
      { type: 'money.transfer', from: 'account:player', to: 'account:shop', amountCents: 1000000, reason: 'reject' },
    ] }]);
    expect(result.rejected).toHaveLength(1);
    expect(serializeSave(h.save())).toBe(before);
    expect(h.engine.record(evidence).ok).toBe(true); h.advance(0);
    expect(h.engine.skill('player', 'study').xp).toBe(30);
    assertWorldIntegrity(h.world);
  });
  it('preserves background, milestone and quarantined provenance across actor updates', () => {
    const h = harness();
    h.commit([{ type: 'trait.acquire', actorId: 'player', traitId: 'working-class' }, { type: 'trait.acquire', actorId: 'player', traitId: 'first-earner' }]);
    const actor = h.world.life!.development!.actors.player!;
    h.commit([{ type: 'development.actor', actor: { ...structuredClone(actor), legacyTraits: [{ id: 'legacy-custom', source: 'gameplay', acquiredAt: h.world.time }], legacySkills: { custom: 70 } } }]);
    const changes = [
      { backgrounds: [] }, { backgroundOrigins: {} }, { milestones: [] }, { legacyTraits: [] }, { legacySkills: {} },
    ];
    for (const change of changes) {
      const before = serializeSave(h.save());
      const next = { ...structuredClone(h.world.life!.development!.actors.player!), ...change };
      const result = h.resolver.resolve([{ id: 'erase', source: 'test', priority: 100, commands: [{ type: 'development.actor', actor: next }] }]);
      expect(result.rejected).toHaveLength(1);
      expect(serializeSave(h.save())).toBe(before);
    }
    h.record('practice', 'study', { minutes: 30 }); h.advance(0);
    expect(h.engine.skill('player', 'study').level).toBe(1);
    assertWorldIntegrity(h.world);
  });
  it('rejects corrupted journal counts and impossible skill chronology on load', () => {
    const h = harness(); h.record('practice', 'study', { minutes: 30 }); h.advance(0);
    const corruptReceipt = h.save(); corruptReceipt.world.life!.development!.receipts['unrecorded'] = true;
    expect(() => parseSave(JSON.stringify(corruptReceipt))).toThrow(/receipt/i);
    const corruptClock = h.save(); const state = corruptClock.world.life!.development!.actors.player!.skills.study!;
    state.lastPracticedAt = state.learnedAt! - 1;
    expect(() => parseSave(JSON.stringify(corruptClock))).toThrow(/clock/i);
  });
});
