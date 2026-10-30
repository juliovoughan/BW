import { describe, expect, it } from 'vitest';
import { EventBus } from './events';
import type { CommandProposal, NarrativeOccurrence, WorldCommand } from './model';
import { StateResolver } from './resolver';
import { fixtureWorld } from './test-fixture';
import { assertWorldIntegrity } from './validation';

const proposal = (id: string, commands: WorldCommand[], priority = 0): CommandProposal => ({ id, commands, priority, source: 'test' });
describe('atomic deterministic world resolver', () => {
  it('resolves position conflicts by priority then stable ID regardless of insertion order', () => {
    const world = fixtureWorld(), resolver = new StateResolver(world, new EventBus());
    const result = resolver.resolve([
      proposal('later', [{ type: 'entity.move', actorId: 'alice', to: { x: 100, y: 10, regionId: 'coast' }, reason: 'a' }]),
      proposal('earlier', [{ type: 'entity.move', actorId: 'alice', to: { x: 50, y: 10, regionId: 'coast' }, reason: 'b' }]),
    ]);
    expect(result.accepted).toEqual(['earlier']); expect(result.rejected).toHaveLength(1);
    expect(world.citizens.alice?.position.x).toBe(50); assertWorldIntegrity(world);
  });
  it('merges independent citizen fields and preserves goals/memories on brain switches', () => {
    const world = fixtureWorld(), resolver = new StateResolver(world, new EventBus()), original = structuredClone(world.citizens.alice!);
    expect(resolver.resolve([
      proposal('brain', [{ type: 'citizen.update', citizenId: 'alice', patch: { brain: 'simple' } }]),
      proposal('needs', [{ type: 'citizen.update', citizenId: 'alice', patch: { needs: { ...original.needs, hunger: 40 } } }]),
    ]).accepted).toHaveLength(2);
    expect(world.citizens.alice?.brain).toBe('simple'); expect(world.citizens.alice?.needs.hunger).toBe(40);
    expect(world.citizens.alice?.goals).toEqual(original.goals); expect(world.citizens.alice?.memories).toEqual(original.memories);
    expect(world.citizens.bob).toBeDefined(); assertWorldIntegrity(world);
  });
  it('rolls back every command when a later command in a proposal fails', () => {
    const world = fixtureWorld(), resolver = new StateResolver(world, new EventBus()), original = structuredClone(world);
    const result = resolver.resolve([proposal('atomic', [
      { type: 'money.transfer', from: 'account:alice', to: 'account:bob', amountCents: 500, reason: 'gift' },
      { type: 'entity.move', actorId: 'alice', to: { x: NaN, y: 0, regionId: 'coast' }, reason: 'invalid' },
    ])]);
    expect(result.accepted).toEqual([]); expect(result.rejected).toHaveLength(1); expect(world).toEqual(original);
  });
  it('rejects two owners for one unique item and conserves funds across transactions', () => {
    const world = fixtureWorld(), resolver = new StateResolver(world, new EventBus());
    const moneyBefore = Object.values(world.accounts).reduce((n, a) => n + a.balanceCents, 0);
    const result = resolver.resolve([
      proposal('first', [{ type: 'item.transfer', itemId: 'key', from: 'alice', to: 'bob' }]),
      proposal('second', [{ type: 'item.transfer', itemId: 'key', from: 'alice', to: 'player' }]),
      proposal('pay', [{ type: 'money.transfer', from: 'account:shop', to: 'account:alice', amountCents: 400, reason: 'wage' }]),
      proposal('overdraft', [{ type: 'money.transfer', from: 'account:shop', to: 'account:bob', amountCents: 2000, reason: 'overdraft' }]),
    ]);
    expect(result.accepted).toEqual(['first', 'pay']); expect(result.rejected).toHaveLength(2);
    expect(world.items.key?.ownerId).toBe('bob'); expect(world.citizens.alice?.inventory).toEqual([]); expect(world.citizens.bob?.inventory).toEqual(['key']);
    expect(Object.values(world.accounts).reduce((n, a) => n + a.balanceCents, 0)).toBe(moneyBefore); assertWorldIntegrity(world);
  });
  it('rejects manual-brain demotion and invalid need changes', () => {
    const world = fixtureWorld(), resolver = new StateResolver(world, new EventBus()); world.citizens.alice!.origin = 'manual';
    expect(resolver.resolve([proposal('demote', [{ type: 'citizen.update', citizenId: 'alice', patch: { brain: 'batch' } }])]).accepted).toEqual([]);
    expect(resolver.resolve([proposal('bad-need', [{ type: 'citizen.update', citizenId: 'alice', patch: { needs: { hunger: 101, energy: 50, social: 50, safety: 50 } } }])]).accepted).toEqual([]);
    expect(world.citizens.alice?.brain).toBe('individual'); assertWorldIntegrity(world);
  });
  it('rejects memories outside the normalized importance scale without altering biography', () => {
    const world = fixtureWorld(), resolver = new StateResolver(world, new EventBus()), memories = structuredClone(world.citizens.alice!.memories);
    for (const importance of [-0.1, 1.1, NaN, Infinity]) {
      const result = resolver.resolve([proposal(`invalid-memory:${importance}`, [{ type: 'citizen.update', citizenId: 'alice', patch: { memories: [...memories, { id: 'invalid', at: world.time, kind: 'biography', summary: 'Invalid importance', importance }] } }])]);
      expect(result.accepted).toEqual([]); expect(result.rejected[0]?.reason).toContain('memory.importance');
      expect(world.citizens.alice!.memories).toEqual(memories);
    }
    assertWorldIntegrity(world);
  });
  it('archives deaths with pending consequences and prevents post-death routines', () => {
    const world = fixtureWorld(), bus = new EventBus(), resolver = new StateResolver(world, bus), dead: string[] = [];
    bus.on('citizen.died', event => dead.push(event.citizenId));
    resolver.resolve([proposal('death', [{ type: 'citizen.die', citizenId: 'alice', cause: 'test accident', pendingConsequences: ['inheritance:key', 'investigation:1'] }])]);
    expect(dead).toEqual(['alice']); expect(world.citizens.alice?.alive).toBe(false); expect(world.citizens.alice?.activity.kind).toBe('idle');
    expect(world.archives.alice?.pendingConsequences).toEqual(['inheritance:key', 'investigation:1']); expect(world.archives.alice?.biography).toHaveLength(1);
    expect(world.buildings.home?.residents).toEqual(['bob']); expect(world.buildings.shop?.employees).toEqual([]);
    expect(resolver.resolve([proposal('routine', [{ type: 'citizen.update', citizenId: 'alice', patch: { activity: { kind: 'working', startedAt: 420, until: 500 } } }])]).accepted).toEqual([]);
    expect(resolver.resolve([proposal('inheritance', [{ type: 'item.transfer', itemId: 'key', from: 'alice', to: 'bob' }])]).accepted).toEqual(['inheritance']);
    assertWorldIntegrity(world);
  });
  it('keeps symmetric citizen relationships and persistent citizen→player relationships', () => {
    const world = fixtureWorld(), resolver = new StateResolver(world, new EventBus());
    resolver.resolve([proposal('friendship', [{ type: 'relationship.change', a: 'alice', b: 'bob', affinity: 10, trust: 5 }]), proposal('greeting', [{ type: 'relationship.change', a: 'player', b: 'alice', affinity: 3, trust: 2 }])]);
    expect(world.citizens.alice?.relationships.bob).toEqual(world.citizens.bob?.relationships.alice);
    expect(world.citizens.alice?.relationships.player?.affinity).toBe(3); assertWorldIntegrity(world);
  });
  it('emits committed changes and isolates subscriber exceptions', () => {
    const world = fixtureWorld(), bus = new EventBus(), resolver = new StateResolver(world, bus);
    bus.on('entity.moved', () => { throw new Error('UI failed'); });
    expect(resolver.resolve([proposal('move', [{ type: 'entity.move', actorId: 'player', to: { x: 3, y: 4, regionId: 'coast' }, reason: 'input' }])]).accepted).toEqual(['move']);
    expect(world.player.position.x).toBe(3); expect(bus.errors).toHaveLength(1);
  });
  it('does not reserve resources or emit changes for rejected atomic proposals', () => {
    const world = fixtureWorld(), bus = new EventBus(), resolver = new StateResolver(world, bus), moved: string[] = [];
    bus.on('entity.moved', event => moved.push(event.actorId));
    const result = resolver.resolve([
      proposal('invalid-high-priority', [{ type: 'entity.move', actorId: 'alice', to: { x: 30, y: 30, regionId: 'coast' }, reason: 'attempt' }, { type: 'money.transfer', from: 'account:alice', to: 'account:bob', amountCents: 99999, reason: 'impossible' }], 100),
      proposal('valid-lower-priority', [{ type: 'entity.move', actorId: 'alice', to: { x: 40, y: 40, regionId: 'coast' }, reason: 'fallback' }], 10),
    ]);
    expect(result.accepted).toEqual(['valid-lower-priority']); expect(moved).toEqual(['alice']); expect(world.citizens.alice?.position.x).toBe(40); assertWorldIntegrity(world);
  });
  it('rejects malformed data-bearing narrative commands before committing any consequences', () => {
    const world = fixtureWorld(), resolver = new StateResolver(world, new EventBus()), before = structuredClone(world);
    const occurrence = { id: 'bad', eventId: 'bad-event', at: world.time, actorIds: ['alice'], textId: 'text', text: 'text', choices: ['a'] } as NarrativeOccurrence;
    expect(resolver.resolve([proposal('invalid-narrative', [{ type: 'flag.set', flag: 'must-not-commit', value: true }, { type: 'narrative.record', occurrence, cooldownUntil: world.time + 5 }])]).accepted).toEqual([]);
    expect(world).toEqual(before);
  });
});
