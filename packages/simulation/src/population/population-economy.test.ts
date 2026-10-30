import { describe, expect, it } from 'vitest';
import { EventBus, RandomStreams, StateResolver, WorldScheduler, assertWorldIntegrity, type WorldCommand } from '@blackwater/core';
import { createWorld } from '../world';
import { initializeLife } from '../life';
import { ObjectEngine } from '../objects';
import { PopulationEngine } from './engine';

function setup() {
  const rng = new RandomStreams('population-commerce');
  const world = createWorld('population-commerce', 1, rng);
  initializeLife(world);
  world.time = 600; // Markets are open. Construction finishes before services are installed.
  const bus = new EventBus();
  const resolver = new StateResolver(world, bus);
  const scheduler = new WorldScheduler(world.time);
  const context = { world, rng, bus, resolver, scheduler };
  const engine = new PopulationEngine(context);
  const objects = new ObjectEngine(context);
  const citizen = world.citizens['npc-00001']!;
  const apply = (commands: WorldCommand[]) => {
    const resolution = resolver.resolve([{ id: `test:${world.revision}`, source: 'test', priority: 100, commands }]);
    expect(resolution.rejected).toEqual([]);
  };
  const advance = (minutes: number) => scheduler.advanceTo(world.time + minutes, { onTime: time => { world.time = time; } });
  const eating = () => apply([{ type: 'citizen.update', citizenId: citizen.id, patch: {
    needs: { hunger: 90, energy: 95, social: 90, safety: 100 }, lastUpdateAt: world.time,
    activity: { kind: 'eating', startedAt: world.time, until: world.time + 1 }, nextDecisionAt: world.time + 1,
  } }]);
  return { ...context, engine, objects, citizen, apply, advance, eating };
}

describe('persistent population economic integration', () => {
  it('consumes actual pantry food instead of creating a free meal', () => {
    const { world, engine, citizen, eating, advance } = setup();
    const initial = world.life!.inventories[citizen.id]!.bread!;
    expect(initial).toBeGreaterThan(0);
    const balance = world.accounts[citizen.accountId]!.balanceCents;
    eating(); engine.install(); advance(1);
    expect(world.life!.inventories[citizen.id]!.bread).toBe(initial - 1);
    expect(world.life!.stats.consumed).toBe(1);
    expect(world.citizens[citizen.id]!.needs.hunger).toBeCloseTo(90.07 - world.life!.goods.bread!.nutrition, 2);
    expect(world.accounts[citizen.accountId]!.balanceCents).toBe(balance);
    assertWorldIntegrity(world);
  });

  it('does not restore hunger when neither pantry nor market can supply food', () => {
    const { world, engine, citizen, apply, eating, advance, bus } = setup();
    const commands: WorldCommand[] = [];
    for (const [ownerId, goods] of Object.entries(world.life!.inventories)) {
      if ((goods.bread ?? 0) > 0) commands.push({ type: 'goods.adjust', ownerId, goodId: 'bread', delta: -goods.bread!, reason: 'fixture exhaustion' });
    }
    apply(commands); eating(); engine.install(); advance(1);
    expect(world.citizens[citizen.id]!.needs.hunger).toBeGreaterThanOrEqual(90);
    expect(world.life!.stats.consumed).toBe(0);
    expect(bus.errors).toEqual([]);
    assertWorldIntegrity(world);
  });

  it('purchases a regional meal atomically and conserves money and physical stock', () => {
    const { world, engine, citizen, apply, eating, advance } = setup();
    const pantry = world.life!.inventories[citizen.id]!.bread ?? 0;
    if (pantry) apply([{ type: 'goods.adjust', ownerId: citizen.id, goodId: 'bread', delta: -pantry, reason: 'fixture empty pantry' }]);
    const totalMoney = () => Object.values(world.accounts).reduce((sum, account) => sum + account.balanceCents, 0);
    const totalBread = () => Object.values(world.life!.inventories).reduce((sum, goods) => sum + (goods.bread ?? 0), 0);
    const beforeMoney = totalMoney(), beforeBread = totalBread();
    const balance = world.accounts[citizen.accountId]!.balanceCents;
    eating(); engine.install(); advance(1);
    expect(world.citizens[citizen.id]!.needs.hunger).toBeLessThan(90);
    expect(world.accounts[citizen.accountId]!.balanceCents).toBeLessThan(balance);
    expect(totalMoney()).toBe(beforeMoney);
    expect(totalBread()).toBe(beforeBread - 1);
    expect(world.life!.stats.trades).toBe(1);
    expect(world.life!.stats.consumed).toBe(1);
    assertWorldIntegrity(world);
  });

  it('pays only contract shift overlap at the configured wage and never pays twice', () => {
    const { world, engine, citizen, apply, advance } = setup();
    const contract = world.life!.jobs[citizen.id]!;
    apply([{ type: 'job.assign', actorId: citizen.id, contract: { ...contract, wageCentsPerMinute: 40, startMinute: 600, endMinute: 605 } },
      { type: 'citizen.update', citizenId: citizen.id, patch: {
        needs: { hunger: 0, energy: 100, social: 100, safety: 100 }, lastUpdateAt: world.time,
        activity: { kind: 'working', startedAt: world.time, until: world.time + 10, targetId: contract.workplaceId }, nextDecisionAt: world.time + 10,
      } }]);
    const before = world.accounts[citizen.accountId]!.balanceCents;
    engine.install(); advance(10);
    expect(world.accounts[citizen.accountId]!.balanceCents).toBe(before + 200);
    expect(world.stats.wagesPaidCents).toBe(200);
    expect(world.life!.stats.wagesCents).toBe(200);
    advance(0);
    expect(world.accounts[citizen.accountId]!.balanceCents).toBe(before + 200);
    assertWorldIntegrity(world);
  });

  it('pauses routines while an NPC owns a timed object action, then resumes once', () => {
    const { world, engine, objects, citizen, apply, advance, bus } = setup();
    const bench = Object.values(world.life!.objects).find(object => object.definitionId === 'bench')!;
    expect(bench).toBeDefined();
    const affordance = world.life!.objectDefinitions[bench.definitionId]!.actions.find(action => action.kind === 'rest')!;
    apply([{ type: 'entity.move', actorId: citizen.id, to: bench.position, reason: 'fixture nearby object' },
      { type: 'citizen.update', citizenId: citizen.id, patch: {
        needs: { hunger: 20, energy: 35, social: 80, safety: 100 }, lastUpdateAt: world.time,
        activity: { kind: 'idle', startedAt: world.time, until: world.time }, nextDecisionAt: world.time,
      } }]);
    objects.install(); engine.install();
    const started = objects.use(citizen.id, bench.id, affordance.id);
    expect(started.ok).toBe(true);
    const balance = world.accounts[citizen.accountId]!.balanceCents;
    advance(started.durationMinutes! - 1);
    expect(world.life!.activeActions[citizen.id]?.id).toBe(started.actionId);
    expect(world.stats.decisions).toBe(0);
    expect(world.accounts[citizen.accountId]!.balanceCents).toBe(balance);
    advance(1);
    expect(world.life!.activeActions[citizen.id]).toBeUndefined();
    expect(world.citizens[citizen.id]!.lastUpdateAt).toBe(world.time);
    expect(world.citizens[citizen.id]!.needs.energy).toBeGreaterThan(35);
    expect(bus.errors).toEqual([]);
    assertWorldIntegrity(world);
  });
});
