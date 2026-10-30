import { describe, expect, it } from 'vitest';
import { EventBus } from './events';
import { StateResolver } from './resolver';
import { assertWorldIntegrity } from './validation';
import { fixtureWorld } from './test-fixture';
import type { WorldCommand } from './model';
import type { LifeAction } from './life-model';

function setup() {
  const world = fixtureWorld();
  world.life = {
    version: 1, profiles: { player: { actorId: 'player', appearance: { gender: 'nonbinary', face: 'round', hairStyle: 'short', skin: 1, hair: 2, shirt: 3 }, traits: [{ id: 'practical', source: 'scenario', acquiredAt: 420 }, { id: 'curious', source: 'creation', acquiredAt: 420 }] } },
    goods: { meal: { id: 'meal', name: 'Meal', basePriceCents: 100, nutrition: 40 } },
    inventories: { shop: { meal: 2 }, player: { meal: 0 } },
    markets: { shop: { buildingId: 'shop', prices: { meal: 100 }, opensAt: 0, closesAt: 1440 } },
    objectDefinitions: { bed: { id: 'bed', name: 'Bed', actions: [{ id: 'sleep', label: 'Sleep', kind: 'rest', durationMinutes: 10, needDeltas: { energy: 30 }, goodsCost: {}, feeCents: 0, ownerOnly: false }] } },
    objects: { bed: { id: 'bed', definitionId: 'bed', name: 'Bed', position: { x: 0, y: 0, regionId: 'coast' }, condition: 1 } },
    activeActions: {}, jobs: { alice: { actorId: 'alice', workplaceId: 'shop', wageCentsPerMinute: 25, startMinute: 480, endMinute: 960, experience: 0 } }, expenses: {}, lastNeedsAt: 420,
    stats: { produced: 0, consumed: 0, trades: 0, wagesCents: 0, expensesCents: 0, defaultsCents: 0 },
  };
  const bus = new EventBus(); const resolver = new StateResolver(world, bus);
  const resolve = (commands: WorldCommand[], id = 'proposal') => resolver.resolve([{ id, source: 'test', priority: 1, commands }]);
  const action = (actorId = 'player'): LifeAction => ({ id: `action:${actorId}`, actorId, objectId: 'bed', affordanceId: 'sleep', kind: 'rest', startedAt: 420, endsAt: 430 });
  const start = (actorId = 'player') => resolve([{ type: 'object.reserve', actorId, objectId: 'bed', until: 430 }, { type: 'action.start', action: action(actorId) }]);
  assertWorldIntegrity(world);
  return { world, bus, resolver, resolve, action, start };
}

describe('life transactions and invariants', () => {
  it('atomically transfers money and goods and rolls back a failed later condition', () => {
    const { world, resolve } = setup();
    const commands: WorldCommand[] = [
      { type: 'money.transfer', from: 'account:player', to: 'account:shop', amountCents: 100, reason: 'meal purchase' },
      { type: 'goods.adjust', ownerId: 'shop', goodId: 'meal', delta: -1, reason: 'sale' },
      { type: 'goods.adjust', ownerId: 'player', goodId: 'meal', delta: 1, reason: 'purchase' },
    ];
    const before = structuredClone(world);
    expect(resolve([...commands, { type: 'goods.adjust', ownerId: 'shop', goodId: 'meal', delta: -5, reason: 'invalid' }]).rejected).toHaveLength(1);
    expect(world).toEqual(before);
    expect(resolve(commands).accepted).toHaveLength(1);
    expect(world.life!.inventories.shop!.meal).toBe(1); expect(world.life!.inventories.player!.meal).toBe(1);
    expect(world.accounts['account:player']!.balanceCents).toBe(900);
    assertWorldIntegrity(world);
  });
  it('serializes additive stock proposals without overselling', () => {
    const { world, resolver } = setup();
    const result = resolver.resolve(['a', 'b', 'c'].map(id => ({ id, source: 'sale', priority: 1, commands: [{ type: 'goods.adjust' as const, ownerId: 'shop', goodId: 'meal', delta: -1, reason: 'sale' }] })));
    expect(result.accepted).toEqual(['a', 'b']); expect(result.rejected).toHaveLength(1); expect(world.life!.inventories.shop!.meal).toBe(0);
  });
  it('resolves object reservation races by proposal priority and forbids stealing pending completion', () => {
    const { resolver, world, start, resolve } = setup();
    const result = resolver.resolve([
      { id: 'first', source: 'alice', priority: 1, commands: [{ type: 'object.reserve', actorId: 'alice', objectId: 'bed', until: 430 }] },
      { id: 'preferred', source: 'player', priority: 2, commands: [{ type: 'object.reserve', actorId: 'player', objectId: 'bed', until: 430 }] },
    ]);
    expect(result.accepted).toEqual(['preferred']); expect(world.life!.objects.bed!.reservedBy).toBe('player');
    expect(resolve([{ type: 'object.release', actorId: 'alice', objectId: 'bed' }]).rejected).toHaveLength(1);
    resolve([{ type: 'object.release', actorId: 'player', objectId: 'bed' }]);
    expect(start().accepted).toHaveLength(1); world.time = 430;
    expect(resolve([{ type: 'object.reserve', actorId: 'alice', objectId: 'bed', until: 440 }]).rejected).toHaveLength(1);
    expect(world.life!.activeActions.player).toBeDefined();
  });
  it('requires reservation and duration, prevents early/double completion and releases atomically', () => {
    const { world, resolve, action, start } = setup();
    expect(resolve([{ type: 'action.start', action: action() }]).rejected).toHaveLength(1);
    expect(start().accepted).toHaveLength(1);
    const before = structuredClone(world);
    expect(resolve([{ type: 'player.needs', needs: { ...world.player.needs, energy: 100 } }, { type: 'action.finish', actorId: 'player', actionId: 'action:player', status: 'completed' }]).rejected).toHaveLength(1);
    expect(world).toEqual(before);
    world.time = 430;
    expect(resolve([{ type: 'action.finish', actorId: 'player', actionId: 'action:player', status: 'completed' }]).accepted).toHaveLength(1);
    expect(world.life!.activeActions.player).toBeUndefined(); expect(world.life!.objects.bed!.reservedBy).toBeUndefined();
    expect(resolve([{ type: 'action.finish', actorId: 'player', actionId: 'action:player', status: 'completed' }]).rejected).toHaveLength(1);
    assertWorldIntegrity(world);
  });
  it('death releases an object, cancels its action and removes employment without erasing profiles/stocks', () => {
    const { world, resolve, start } = setup(); start('alice');
    expect(resolve([{ type: 'citizen.die', citizenId: 'alice', cause: 'test' }]).accepted).toHaveLength(1);
    expect(world.life!.activeActions.alice).toBeUndefined(); expect(world.life!.jobs.alice).toBeUndefined(); expect(world.life!.objects.bed!.reservedBy).toBeUndefined();
    expect(resolve([{ type: 'object.reserve', objectId: 'bed', actorId: 'alice', until: 440 }]).rejected).toHaveLength(1);
    assertWorldIntegrity(world);
  });
  it('updates job links and treats the player as a real vacancy consumer', () => {
    const { world, resolve } = setup();
    const contract = { actorId: 'player', workplaceId: 'shop', wageCentsPerMinute: 25, startMinute: 480, endMinute: 960, experience: 0 };
    expect(resolve([{ type: 'job.assign', actorId: 'player', contract }]).rejected).toHaveLength(1);
    expect(resolve([{ type: 'job.assign', actorId: 'alice', contract: null }, { type: 'job.assign', actorId: 'player', contract }]).accepted).toHaveLength(1);
    expect(world.citizens.alice!.workplaceId).toBeUndefined(); expect(world.buildings.shop!.employees).toEqual([]);
    expect(resolve([{ type: 'job.assign', actorId: 'bob', contract: { ...contract, actorId: 'bob' } }]).rejected).toHaveLength(1);
    assertWorldIntegrity(world);
  });
  it('refuses employer changes during work until the old routine is settled', () => {
    const { world, resolve } = setup(); world.citizens.alice!.activity = { kind: 'working', startedAt: 400, until: 450 };
    expect(resolve([{ type: 'job.assign', actorId: 'alice', contract: null }]).rejected).toHaveLength(1);
    expect(resolve([{ type: 'citizen.update', citizenId: 'alice', patch: { activity: { kind: 'idle', startedAt: 420, until: 420 } } }, { type: 'job.assign', actorId: 'alice', contract: null }]).accepted).toHaveLength(1);
    assertWorldIntegrity(world);
  });
  it('acquires gameplay traits without allowing a second creation trait or duplicate acquisition', () => {
    const { world, resolve } = setup();
    expect(resolve([{ type: 'trait.acquire', actorId: 'player', traitId: 'well-read' }]).accepted).toHaveLength(1);
    expect(world.life!.profiles.player!.traits.at(-1)?.source).toBe('gameplay');
    expect(resolve([{ type: 'trait.acquire', actorId: 'player', traitId: 'well-read' }]).rejected).toHaveLength(1);
    world.life!.profiles.player!.traits.push({ id: 'other', source: 'creation', acquiredAt: 420 });
    expect(() => assertWorldIntegrity(world)).toThrow(/one extra/);
  });
  it('rejects malformed extension saves, future needs, negative stock and unknown references', () => {
    for (const mutate of [
      (w: ReturnType<typeof fixtureWorld>) => { w.life!.inventories.shop!.meal = NaN; },
      (w: ReturnType<typeof fixtureWorld>) => { w.life!.objects.bed!.reservedBy = 'missing'; w.life!.objects.bed!.reservedUntil = 430; },
      (w: ReturnType<typeof fixtureWorld>) => { w.life!.goods.meal!.basePriceCents = -1; },
      (w: ReturnType<typeof fixtureWorld>) => { w.life!.lastNeedsAt = 500; },
    ]) { const { world } = setup(); mutate(world); expect(() => assertWorldIntegrity(world)).toThrow(); }
    const { world, resolve } = setup();
    expect(resolve([{ type: 'player.needs', needs: world.player.needs, lastNeedsAt: 500 }]).rejected).toHaveLength(1);
    expect(resolve([{ type: 'goods.adjust', ownerId: '__proto__', goodId: 'meal', delta: 1, reason: 'bad' }]).rejected).toHaveLength(1);
  });
  it('preserves recurring expense identities and monotonic challenge progress', () => {
    const { world, resolve } = setup();
    const expense = { id: 'rent', actorId: 'player', payeeAccountId: 'account:home', amountCents: 100, periodMinutes: 1440, nextDueAt: 500, arrearsCents: 0 };
    expect(resolve([{ type: 'expense.update', expense }]).accepted).toHaveLength(1);
    expect(resolve([{ type: 'expense.update', expense: { ...expense, nextDueAt: 400 } }]).rejected).toHaveLength(1);
    const challenge = { definitionId: 'survive', startedAt: 420, progress: { meals: 1 } };
    expect(resolve([{ type: 'challenge.update', challenge }]).accepted).toHaveLength(1);
    expect(resolve([{ type: 'challenge.update', challenge: { ...challenge, progress: { meals: 0 } } }]).rejected).toHaveLength(1);
    assertWorldIntegrity(world);
  });
});
