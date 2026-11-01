import { describe, expect, it } from 'vitest';
import { EventBus, RandomStreams, StateResolver, WorldScheduler, assertWorldIntegrity, migrateDevelopment, getReputation, type WorldCommand } from '@blackwater/core';
import { createWorld } from '../world';
import { initializeLife } from '../life';
import { PopulationEngine } from './engine';
import { CollectiveFullBrain, CollectiveSimpleBrain, IndividualBrain, regionalContext } from './brains';

function fixture(count = 1) {
  const rng = new RandomStreams('population-development');
  const world = createWorld('population-development', count, rng);
  initializeLife(world); migrateDevelopment(world);
  world.time = 600;
  const bus = new EventBus(), resolver = new StateResolver(world, bus), scheduler = new WorldScheduler(world.time);
  const context = { world, rng, bus, resolver, scheduler };
  const population = new PopulationEngine(context);
  const apply = (commands: WorldCommand[]) => {
    const result = resolver.resolve([{ id: `test:${world.revision}`, source: 'test', priority: 100, commands }]);
    expect(result.rejected).toEqual([]);
  };
  const advance = (minutes: number) => scheduler.advanceTo(world.time + minutes, { onTime: at => { world.time = at; } });
  return { ...context, population, apply, advance };
}

describe('population development integration', () => {
  it('records actual shift-overlap practice and observed successful work once', () => {
    const { world, population, apply, advance } = fixture();
    const citizen = world.citizens['npc-00001']!, contract = world.life!.jobs[citizen.id]!;
    apply([
      { type: 'job.assign', actorId: citizen.id, contract: { ...contract, startMinute: 600, endMinute: 605 } },
      { type: 'citizen.update', citizenId: citizen.id, patch: { needs: { hunger: 0, energy: 100, social: 100, safety: 100 }, lastUpdateAt: 600, nextDecisionAt: 610, activity: { kind: 'working', startedAt: 600, until: 610, targetId: contract.workplaceId } } },
    ]);
    population.install(); advance(10);
    const pending = world.life!.development!.pending;
    expect(pending.find(e => e.kind === 'practice' && e.targetId === 'service')?.minutes).toBe(5);
    const social = pending.find(e => e.kind === 'social.support');
    expect(social?.communityId).toBe(citizen.position.regionId);
    expect(social?.institutionId).toBe(contract.workplaceId);
    expect(pending.some(e => e.kind === 'personality.support' && e.targetId === 'diligent')).toBe(true);
    advance(0);
    expect(world.life!.development!.pending.filter(e => e.kind === 'practice' && e.targetId === 'service')).toHaveLength(1);
    assertWorldIntegrity(world);
  });

  it('awards only completed work time during weather interruption without reputational punishment', () => {
    const { world, population, apply, advance, bus } = fixture();
    const citizen = world.citizens['npc-00001']!;
    apply([{ type: 'citizen.update', citizenId: citizen.id, patch: { lastUpdateAt: 590, nextDecisionAt: 600, activity: { kind: 'working', startedAt: 590, until: 620, targetId: citizen.workplaceId } } },
      { type: 'region.update', regionId: citizen.position.regionId, patch: { weather: { ...world.regions[citizen.position.regionId]!.weather, condition: 'storm', stormUntil: 720 } } },
    ]);
    population.install(); advance(0);
    expect(world.life!.development!.pending.find(e => e.kind === 'practice' && e.targetId === 'service')?.minutes).toBe(10);
    expect(world.life!.development!.pending.some(e => e.kind === 'social.contradict' || e.kind === 'personality.contradict')).toBe(false);
    expect(bus.errors).toEqual([]);
    assertWorldIntegrity(world);
  });

  it('records a completed real conversation without treating companionship as proof of reliability', () => {
    const { world, population, apply, advance } = fixture(2);
    const [actor, other] = Object.values(world.citizens);
    apply([
      { type: 'citizen.update', citizenId: actor!.id, patch: { lastUpdateAt: 571, nextDecisionAt: 601, activity: { kind: 'socializing', startedAt: 571, until: 601, targetId: other!.id } } },
      { type: 'citizen.update', citizenId: other!.id, patch: { nextDecisionAt: 720, activity: { kind: 'idle', startedAt: 600, until: 720 } } },
    ]);
    population.install(); advance(1);
    const evidence = world.life!.development!.pending.filter(e => e.actorId === actor!.id);
    expect(evidence.find(e => e.kind === 'practice' && e.targetId === 'communication')?.minutes).toBe(30);
    expect(evidence.some(e => e.kind === 'personality.support' && e.targetId === 'outgoing')).toBe(true);
    expect(evidence.some(e => e.kind.startsWith('social.'))).toBe(false);
    assertWorldIntegrity(world);
  });

  it('preserves actual conversation practice when a storm interrupts without claiming a completed social habit', () => {
    const { world, population, apply, advance } = fixture(2);
    const [actor, other] = Object.values(world.citizens);
    apply([
      { type: 'citizen.update', citizenId: actor!.id, patch: { lastUpdateAt: 590, nextDecisionAt: 600, activity: { kind: 'socializing', startedAt: 590, until: 620, targetId: other!.id } } },
      { type: 'citizen.update', citizenId: other!.id, patch: { nextDecisionAt: 720, activity: { kind: 'sleeping', startedAt: 590, until: 720 } } },
      { type: 'region.update', regionId: actor!.position.regionId, patch: { weather: { ...world.regions[actor!.position.regionId]!.weather, condition: 'storm', stormUntil: 720 } } },
    ]);
    const relationship = structuredClone(actor!.relationships);
    population.install(); advance(0);
    const evidence = world.life!.development!.pending.filter(e => e.actorId === actor!.id);
    expect(evidence).toEqual([expect.objectContaining({ kind: 'practice', targetId: 'communication', minutes: 10 })]);
    expect(world.citizens[actor!.id]!.relationships).toEqual(relationship);
    advance(1);
    expect(world.life!.development!.pending.filter(e => e.actorId === actor!.id)).toHaveLength(1);
    assertWorldIntegrity(world);
  });

  it('both detailed brains consult local collective reputation without rewriting personal affinity', () => {
    const { world } = fixture(3);
    const [actor, first, reliable] = Object.values(world.citizens);
    actor!.needs = { hunger: 0, energy: 100, social: 0, safety: 100 };
    actor!.position = { ...first!.position };
    reliable!.position = { ...first!.position };
    first!.activity = reliable!.activity = { kind: 'idle', startedAt: 600, until: 700 };
    actor!.relationships[first!.id] = { affinity: 20, trust: 20, lastInteraction: 600 };
    actor!.relationships[reliable!.id] = { affinity: 20, trust: 20, lastInteraction: 600 };
    const before = structuredClone(actor!.relationships);
    const community = actor!.position.regionId;
    world.life!.development!.reputations[community] = { [reliable!.id]: { reliable: { id: 'reliable', active: true, acquiredAt: 420, supportDays: 5, lastSupportDay: 0, recoveryDays: 0, source: 'gameplay' } } };
    const base = regionalContext(world, world.regions[community]!, [first!, reliable!]);
    const context = { ...base, isWorkTime: false, isNight: false };
    expect(new IndividualBrain().decide(actor!, context).targetId).toBe(reliable!.id);
    expect(new CollectiveFullBrain().decide(actor!, context).targetId).toBe(reliable!.id);
    expect(actor!.relationships).toEqual(before);
    expect(getReputation(world, 'forest', reliable!.id)).toEqual({});
  });

  it('the simple brain uses a bounded reputation modifier without searching individual partners', () => {
    const { world } = fixture();
    const actor = world.citizens['npc-00001']!;
    actor.needs = { hunger: 0, energy: 100, social: 36, safety: 100 };
    const context = { ...regionalContext(world, world.regions.coast!, []), isWorkTime: false, isNight: false };
    expect(new CollectiveSimpleBrain().decide(actor, context).kind).toBe('idle');
    expect(new CollectiveSimpleBrain().decide(actor, { ...context, selfReliable: true }).kind).toBe('socialize');
  });
});
