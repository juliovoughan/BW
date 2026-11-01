import { describe, expect, it } from 'vitest';
import { migrateDevelopment, personalityDefinition, RandomStreams, assertWorldIntegrity } from '@blackwater/core';
import { createWorld } from '../world';
import { initializeLife } from '../life';
import { creationCatalog, creationCatalogSchema, DEFAULT_CREATION_OPTIONS, type CreationOptions } from './index';

describe('typed creation categories', () => {
  it('offers only the eight personality traits as the single free choice', () => {
    expect(creationCatalog.creationTraits).toHaveLength(8);
    expect(creationCatalog.creationTraits.every(id => !!personalityDefinition(id))).toBe(true);
    const bad = structuredClone(creationCatalog); bad.creationTraits.push('well-connected');
    expect(creationCatalogSchema.safeParse(bad).success).toBe(false);
  });
  it.each(['newcomer', 'working-class', 'privileged', 'well-connected', 'first-earner', 'self-reliant', 'service'])('rejects %s as a free personality choice', id => {
    const world = createWorld('invalid-personality-choice', 10);
    expect(() => initializeLife(world, { ...DEFAULT_CREATION_OPTIONS, extraTraitId: id })).toThrow(/personality/);
  });
  it('separates scenario background, personality and local social image without changing funds', () => {
    const rng = new RandomStreams('categories'); const world = createWorld('categories', 30, rng);
    initializeLife(world, { ...DEFAULT_CREATION_OPTIONS, scenarioId: 'heir', extraTraitId: 'independent' }); migrateDevelopment(world);
    const actor = world.life!.development!.actors.player!;
    expect(actor.backgrounds).toContain('privileged');
    expect(actor.personality.independent?.active).toBe(true);
    expect(actor.personality.independent?.source).toBe('creation');
    expect(world.life!.development!.reputations.coast?.player?.['well-connected']?.active).toBe(true);
    expect(world.life!.development!.reputations.forest?.player).toBeUndefined();
    expect(world.life!.profiles.player!.traits.map(t => t.id)).toEqual(['independent']);
    expect(world.accounts[world.player.accountId]!.balanceCents).toBe(500000000);
    assertWorldIntegrity(world);
  });
  it('keeps challenge characters fixed and rewards classified as milestones', () => {
    for (const challenge of creationCatalog.challenges.filter(c => c.available)) expect(['first-earner', 'self-reliant']).toContain(challenge.rewardTraitId);
    const input = { mode: 'challenge', challengeId: 'first-paycheck', extraTraitId: 'patient' } as unknown as CreationOptions;
    const world = createWorld('locked-preset', 10);
    expect(() => initializeLife(world, input)).toThrow();
  });
});
