import { describe, expect, it } from 'vitest';
import { EventBus, StateResolver, WorldScheduler, migrateDevelopment, xpForLevel, assertWorldIntegrity, type WorldCommand } from '@blackwater/core';
import { fixtureWorld } from '../../../core/src/test-fixture';
import { initializeEconomy, EmploymentEngine } from '../economy';
import { initializeObjects } from './catalog';
import { ObjectEngine } from './engine';
import { NarrativeEngine } from '@blackwater/content';
import { RandomStreams } from '@blackwater/core';

function harness() {
  const world = fixtureWorld();
  world.life = { version: 1, profiles: {}, goods: {}, inventories: {}, markets: {}, objectDefinitions: {}, objects: {}, activeActions: {}, jobs: {}, expenses: {}, lastNeedsAt: world.time, stats: { produced: 0, consumed: 0, trades: 0, wagesCents: 0, expensesCents: 0, defaultsCents: 0 } };
  initializeEconomy(world); initializeObjects(world); migrateDevelopment(world);
  const bus = new EventBus(), resolver = new StateResolver(world, bus), scheduler = new WorldScheduler(world.time), rng = new RandomStreams(world.seed);
  const context = { world, bus, resolver, scheduler, rng };
  const objects = new ObjectEngine(context), employment = new EmploymentEngine(context), narrative = new NarrativeEngine(context);
  objects.install();
  const commit = (commands: WorldCommand[]) => resolver.resolve([{ id: `test:${world.revision}`, source: 'test', priority: 100, commands }]);
  const advance = (minutes: number) => scheduler.advanceTo(world.time + minutes, { onTime: at => { world.time = at; } });
  const approach = (id: string) => commit([{ type: 'entity.move', actorId: 'player', to: world.life!.objects[id]!.position, reason: 'test approach' }]);
  const money = () => Object.values(world.accounts).reduce((sum, account) => sum + account.balanceCents, 0);
  return { ...context, objects, employment, narrative, commit, advance, approach, money };
}

describe('object and employment development integration', () => {
  it('records actual practice and institutional commitment alongside completed work without minting money', () => {
    const h = harness();
    expect(h.employment.apply('player', 'shop').ok).toBe(true);
    h.approach('object:shop:workstation'); h.advance(60);
    const total = h.money();
    const action = h.objects.use('player', 'object:shop:workstation', 'work'); expect(action.ok, action.reason).toBe(true);
    h.advance(action.durationMinutes!);
    const pending = h.world.life!.development!.pending;
    expect(pending).toHaveLength(3);
    expect(pending).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: `${action.actionId}:practice`, kind: 'practice', targetId: 'service', minutes: 60 }),
      expect.objectContaining({ kind: 'personality.support', targetId: 'diligent' }),
      expect.objectContaining({ kind: 'social.support', targetId: 'reliable', institutionId: 'shop', communityId: 'coast' }),
    ]));
    expect(h.money()).toBe(total);
    expect(h.objects.cancel('player').ok).toBe(false);
    expect(h.world.life!.development!.pending).toHaveLength(3);
    assertWorldIntegrity(h.world);
  });

  it.each(['weather', 'movement', 'system'] as const)('credits partial practice without blame for %s interruptions', cause => {
    const h = harness(); h.employment.apply('player', 'shop'); h.approach('object:shop:workstation'); h.advance(60);
    const action = h.objects.use('player', 'object:shop:workstation', 'work'); expect(action.ok).toBe(true);
    h.advance(17);
    expect(h.objects.cancel('player', cause).ok).toBe(true);
    expect(h.world.life!.development!.pending).toEqual([expect.objectContaining({ kind: 'practice', minutes: 17, cause })]);
    expect(h.world.transactions.filter(t => t.reason.startsWith('Wage:')).map(t => t.amountCents)).toEqual([425]);
    h.advance(60); expect(h.world.life!.development!.pending).toHaveLength(1);
  });

  it('records contradiction only for voluntary work abandonment, with a stable institution proof', () => {
    const h = harness(); h.employment.apply('player', 'shop'); h.approach('object:shop:workstation'); h.advance(60);
    h.objects.use('player', 'object:shop:workstation', 'work'); h.advance(10);
    expect(h.objects.cancel('player', 'voluntary').ok).toBe(true);
    const pending = h.world.life!.development!.pending;
    expect(pending).toHaveLength(3);
    expect(pending).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'personality.contradict', targetId: 'diligent', cause: 'voluntary' }),
      expect.objectContaining({ kind: 'social.contradict', targetId: 'reliable', cause: 'voluntary', institutionId: 'shop' }),
    ]));
    assertWorldIntegrity(h.world);
  });

  it('replaces instant curiosity grants with study practice and a daily habit evidence', () => {
    const h = harness(); h.approach('object:public:bookshelf');
    for (let i = 0; i < 3; i++) {
      expect(h.objects.use('player', 'object:public:bookshelf', 'read').ok).toBe(true); h.advance(45);
    }
    expect(h.world.life!.development!.pending.filter(e => e.kind === 'practice').map(e => e.minutes)).toEqual([45, 45, 45]);
    expect(h.world.life!.development!.pending.filter(e => e.targetId === 'curious')).toHaveLength(3);
    expect(h.world.life!.development!.actors.player!.personality.curious).toBeUndefined();
  });

  it('requires level 2 for qualified hiring and preserves the contract after later skill decay', () => {
    const h = harness();
    expect(h.employment.apply('player', 'shop', 'qualified-service').reason).toContain('level 2');
    expect(h.world.life!.jobs.player).toBeUndefined();
    h.world.life!.development!.actors.player!.skills.service = { id: 'service', xp: xpForLevel(2), learnedAt: h.world.time, lastPracticedAt: h.world.time, lastSettledAt: h.world.time };
    expect(h.employment.apply('player', 'shop', 'qualified-service').ok).toBe(true);
    expect(h.world.life!.jobs.player!.roleId).toBe('qualified-service');
    const total = h.money(); h.advance(1440 * 40);
    expect(h.world.life!.jobs.player!.roleId).toBe('qualified-service');
    expect(h.money()).toBe(total);
    assertWorldIntegrity(h.world);
  });
});

describe('conversation development evidence', () => {
  it('credits both nearby greeting participants without granting collective reliability', () => {
    const h = harness(); const greeting = h.narrative.trigger('neighbour-greeting', 'alice'); expect(greeting.occurred).toBe(true);
    expect(h.narrative.choose(greeting.occurrenceId!, 'introduce').ok).toBe(true);
    const pending = h.world.life!.development!.pending;
    expect(pending.filter(e => e.kind === 'practice')).toEqual(expect.arrayContaining([
      expect.objectContaining({ actorId: 'alice', targetId: 'communication', minutes: 1 }),
      expect.objectContaining({ actorId: 'player', targetId: 'communication', minutes: 1 }),
    ]));
    expect(pending.filter(e => e.kind.startsWith('social.'))).toHaveLength(0);
    expect(h.narrative.choose(greeting.occurrenceId!, 'introduce').ok).toBe(false);
    expect(h.world.life!.development!.pending).toHaveLength(4);
    assertWorldIntegrity(h.world);
  });
  it('does not credit skipped conversations or late choices after participants separate', () => {
    const h = harness(); const greeting = h.narrative.trigger('neighbour-greeting', 'alice');
    expect(h.narrative.skip(greeting.occurrenceId!).ok).toBe(true);
    expect(h.world.life!.development!.pending).toHaveLength(0);
    h.advance(180);
    const next = h.narrative.trigger('neighbour-greeting', 'alice'); expect(next.occurred).toBe(true);
    h.commit([{ type: 'entity.move', actorId: 'player', to: { x: 900, y: 0, regionId: 'coast' }, reason: 'test leaving' }]);
    expect(h.narrative.choose(next.occurrenceId!, 'introduce').ok).toBe(true);
    expect(h.world.life!.development!.pending).toHaveLength(0);
  });
});
