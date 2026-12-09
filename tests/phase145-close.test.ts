import { assertWorldIntegrity, getActorSkillLevel, PANTRY_CAPACITY, pantryInventoryId, pantryUnits, parseSave, serializeSave,
  type CommandProposal, type Position, type WorldCommand } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { expect, it } from 'vitest';
import { planPurchase } from '../packages/simulation/src/economy/planning';

const create = () => Simulation.create({ workload: 'phase13', deliberateActionQueue: true, seed: 'phase06-endurance-v1', population: 30 });
const bytes = (sim: Simulation) => serializeSave(sim.snapshot());
const reopen = (sim: Simulation) => Simulation.fromSave(parseSave(bytes(sim)));
const move = (actorId: string, to: Position): WorldCommand => ({ type: 'entity.move', actorId, to, reason: 'Directed migration gate' });
const advance = (sim: Simulation, minutes: number) => sim.advance(minutes, { interruptible: false });
function fixture(sim: Simulation, ...commands: WorldCommand[]) {
  expect(sim.resolver.resolve([{ id: `phase145-close:${sim.world.revision}`, source: 'fixture', priority: 1, commands }]).rejected).toEqual([]);
}

it('revalidates a pending neighbour choice after reopen and settles a valid response or dismissal only once', () => {
  const sim = create();
  const restored: Simulation[] = [];
  try {
    const { world } = sim, npc = Object.values(world.citizens)[0]!;
    fixture(sim, move(world.player.id, npc.position));
    const opened = sim.interact(npc.id);
    expect(opened.ok, opened.reason).toBe(true);
    const occurrenceId = opened.occurrenceId!;
    const away = Object.values(world.regions).find(region => region.id !== npc.position.regionId)!.center;
    for (const response of ['introduce', '__skip']) {
      const branch = reopen(sim);
      restored.push(branch);
      fixture(branch, move(npc.id, away));
      const distant = bytes(branch);
      const rejection = branch.choose(occurrenceId, 'introduce');
      console.log(JSON.stringify({ gate: 'pending-neighbour-choice', logicalMinute: branch.world.time,
        allowedAfterDeparture: rejection.ok, snapshotChanged: bytes(branch) !== distant }));
      expect(rejection.ok).toBe(false);
      expect(bytes(branch)).toBe(distant);
      if (response === 'introduce') {
        fixture(branch, move(npc.id, { ...npc.position, x: npc.position.x + 101 }));
        const outside = bytes(branch);
        expect(branch.choose(occurrenceId, response).ok).toBe(false);
        expect(bytes(branch)).toBe(outside);
        fixture(branch, move(npc.id, { ...npc.position, x: npc.position.x + 100 }));
      }
      const settlements: number[] = [];
      branch.bus.on('world.changed', evt => { if (evt.commands.includes('narrative.resolve')) settlements.push(evt.at); });
      expect(branch.choose(occurrenceId, response).ok).toBe(true);
      const settled = bytes(branch);
      expect(branch.choose(occurrenceId, response).ok).toBe(false);
      expect(branch.choose(occurrenceId, response === 'introduce' ? '__skip' : 'introduce').ok).toBe(false);
      expect(bytes(branch)).toBe(settled);
      expect(settlements).toEqual([branch.world.time]);
      assertWorldIntegrity(branch.world);
    }
  } finally { sim.dispose(); for (const branch of restored) branch.dispose(); }
});

it('restores a learner in transit and only gives advice once after the departed mentor returns', () => {
  const sim = create();
  let restored: Simulation | undefined;
  try {
    const { world } = sim;
    const [learner, mentor] = Object.values(world.citizens).filter(actor => actor.position.regionId === 'coast');
    const learnerId = learner!.id, mentorId = mentor!.id, target = world.buildings['work-forest-0001']!;
    const away = world.regions.coast!.center;
    const staging = world.regions.wetland!.center;
    const goalId = 'mentor-approach';
    const readGoal = (branch: Simulation) => branch.world.autonomy!.actors[learnerId]!.goals[goalId]!;
    expect(getActorSkillLevel(world, mentorId, 'service')).toBeGreaterThanOrEqual(2);
    expect(sim.social!.knowsJob(mentorId, target.id)).toBe(false);
    // Keep unrelated spontaneous conversations outside the directed appointment window.
    for (const task of sim.scheduler.pending.filter(task => task.kind === 'society.region')) sim.scheduler.reschedule(task.id, world.time + 160);
    fixture(sim, ...Object.values(world.citizens).filter(actor => actor.id !== learnerId && actor.id !== mentorId)
      .map(actor => move(actor.id, staging)), move(learnerId, target.position), move(mentorId, target.position));
    for (const goal of Object.values(world.autonomy?.actors[learnerId]?.goals ?? {})) {
      if (goal.status === 'active') expect(sim.autonomy!.cancel(learnerId, goal.id).ok).toBe(true);
    }
    expect(sim.autonomy!.assignGoal(learnerId, 'learn-service', { id: goalId, targetId: target.id }).ok).toBe(true);
    advance(sim, 0);
    expect(readGoal(sim).plan[readGoal(sim).step]?.kind).toBe('seek-advice');
    fixture(sim, move(learnerId, away));
    for (let i = 0; i < 10 && world.mobility!.journeys[learnerId]?.status !== 'in-transit'; i++) advance(sim, 1);
    const approach = structuredClone(world.mobility!.journeys[learnerId]!);
    expect(approach).toMatchObject({ status: 'in-transit', destinationId: target.id, purpose: 'training' });
    expect(approach.eta).toBeGreaterThan(world.time);
    restored = reopen(sim);
    for (const branch of [sim, restored]) {
      expect(branch.world.mobility!.journeys[learnerId]).toEqual(approach);
      fixture(branch, move(mentorId, away));
      const consults: number[] = [], advice: number[] = [], practice: number[] = [];
      branch.bus.on('world.changed', evt => {
        if (evt.commands.includes('social.discover-job') && evt.actorIds?.includes(mentorId)) consults.push(evt.at);
        if (evt.commands.includes('social.advice') && evt.actorIds?.includes(learnerId)) {
          advice.push(evt.at);
          practice.push(evt.commands.filter(command => command === 'development.record').length);
        }
      });
      advance(branch, approach.eta - branch.world.time + 1);
      expect(branch.world.mobility!.journeys[learnerId]).toMatchObject({ id: approach.id, status: 'arrived' });
      expect(readGoal(branch).plan[readGoal(branch).step]?.kind).toBe('seek-advice');
      expect(branch.world.autonomy!.actors[learnerId]!.lastDecision?.outcome).toBe('waiting-mentor');
      expect(consults).toEqual([]);
      expect(advice).toEqual([]);
      expect(branch.world.society!.actors[learnerId]!.knowledge[`training:${target.id}:service`]).toBeUndefined();
      fixture(branch, move(learnerId, target.position), move(mentorId, target.position));
      expect(branch.autonomy!.suspend(learnerId, goalId).ok).toBe(true);
      expect(branch.autonomy!.resume(learnerId, goalId).ok).toBe(true);
      advance(branch, 0);
      expect(consults, JSON.stringify(branch.world.autonomy!.actors[learnerId]!.lastDecision)).toHaveLength(1);
      expect(advice).toHaveLength(1);
      expect(practice).toEqual([2]);
      expect(branch.world.society!.actors[learnerId]!.knowledge[`training:${target.id}:service`]?.source).toEqual({ kind: 'person', id: mentorId });
      const settled = bytes(branch);
      expect(branch.social!.requestAdvice(learnerId, mentorId, target.id).ok).toBe(false);
      expect(bytes(branch)).toBe(settled);
      console.log(JSON.stringify({ gate: 'mentor-approach', journey: approach.id, arrival: approach.eta, consults, advice, practice }));
      assertWorldIntegrity(branch.world);
    }
    expect(bytes(restored)).toBe(bytes(sim));
  } finally { sim.dispose(); restored?.dispose(); }
});

it('arbitrates the last paid bread lot between two actors and preserves their private pantry capacity', () => {
  const sim = create();
  const restored: Simulation[] = [];
  try {
    const { world } = sim;
    const shop = world.buildings['work-coast-0001']!;
    const buyers = Object.values(world.citizens).filter(actor => actor.position.regionId === 'coast').slice(0, 2);
    expect(buyers).toHaveLength(2);
    const life = world.life!;
    fixture(sim, ...buyers.flatMap(actor => [move(actor.id, shop.position), {
      type: 'goods.adjust' as const, ownerId: actor.id, goodId: 'bread', delta: -(life.inventories[actor.id]?.bread ?? 0), reason: 'Remove personal fixture bread',
    }]), { type: 'goods.adjust', ownerId: shop.id, goodId: 'bread', delta: 1 - (life.inventories[shop.id]?.bread ?? 0), reason: 'One remaining shop lot' });
    const sourceLot = structuredClone(life.foodShelfLife!.lots[shop.id]!.bread![0]!);
    expect(sourceLot[1]).toBe(1);
    const price = life.markets[shop.id]!.prices.bread!;
    for (const order of [buyers, [...buyers].reverse()]) {
      const branch = reopen(sim);
      restored.push(branch);
      const [winner, loser] = order;
      const funds = (id: string) => branch.world.accounts[id]!.balanceCents;
      const buyerFunds = [funds(winner!.accountId), funds(loser!.accountId)];
      const sellerFunds = funds(shop.accountId);
      const orders = order.map((actor, index): CommandProposal => {
        const plan = planPurchase(branch.world, actor.id, shop.id, 'bread', 1);
        expect(plan.ok, plan.reason).toBe(true);
        return { id: actor.id, priority: 20 - index, source: 'directed-counter', commands: plan.commands };
      });
      const trade = branch.resolver.resolve(orders);
      expect(trade.accepted).toEqual([winner!.id]);
      expect(trade.rejected.map(entry => entry.id)).toEqual([loser!.id]);
      expect(funds(winner!.accountId)).toBe(buyerFunds[0]! - price);
      expect(funds(loser!.accountId)).toBe(buyerFunds[1]);
      expect(funds(shop.accountId)).toBe(sellerFunds + price);
      const host = branch.world.life!, home = world.buildings[winner!.homeId]!, otherHome = world.buildings[loser!.homeId]!;
      const pantry = pantryInventoryId(winner!.id, home.id), otherPantry = pantryInventoryId(loser!.id, otherHome.id);
      const paidLot = structuredClone(host.foodShelfLife!.lots[winner!.id]!.bread!);
      expect(paidLot).toEqual([[sourceLot[0], 1, price]]);
      fixture(branch, move(winner!.id, home.position), move(loser!.id, otherHome.position),
        { type: 'goods.adjust', ownerId: winner!.id, goodId: 'cracker', delta: PANTRY_CAPACITY - 1, reason: 'Fill three of the four private places' },
        { type: 'pantry.store', actorId: winner!.id, goodId: 'cracker', quantity: PANTRY_CAPACITY - 1 });
      const arrivals = order.map(actor => branch.actions!.request({ type: 'store-food', source: 'pns', actorId: actor.id, targetId: actor.homeId,
        goodId: 'bread', quantity: 1, priorityTier: 5, utilityScore: 10000, earliestStart: branch.world.time + 1 }));
      expect(arrivals.map(order => order.outcome)).toEqual(['created', 'created']);
      const cityBalance = () => Object.values(branch.world.accounts).reduce((sum, account) => sum + account.balanceCents, 0);
      const conserved = cityBalance();
      const pantryCommits: (readonly string[])[] = [];
      branch.bus.on('world.changed', evt => { if (evt.commands.includes('pantry.store') && evt.actorIds?.includes(winner!.id)) pantryCommits.push(evt.commands); });
      advance(branch, 1);
      expect(branch.world.citizens[winner!.id]!.actionQueue!.intents.find(slot => slot.id === arrivals[0]!.intentId)?.state).toBe('completed');
      expect(branch.world.citizens[loser!.id]!.actionQueue!.intents.find(slot => slot.id === arrivals[1]!.intentId)?.state).toBe('failed');
      expect(pantryUnits(host.inventories[pantry])).toBe(PANTRY_CAPACITY);
      expect(host.foodShelfLife!.lots[pantry]!.bread).toEqual(paidLot);
      expect(host.foodShelfLife!.lots[otherPantry]?.bread).toBeUndefined();
      expect(host.foodShelfLife!.lots[shop.id]?.bread).toBeUndefined();
      const overfill = branch.resolver.resolve([{ id: `full:${winner!.id}`, priority: 50, source: 'directed-counter',
        commands: [{ type: 'pantry.store', actorId: winner!.id, goodId: 'cracker', quantity: 1 }] }]);
      expect(overfill.rejected[0]?.reason).toContain('capacity');
      expect(funds(winner!.accountId)).toBe(buyerFunds[0]! - price);
      expect(funds(loser!.accountId)).toBe(buyerFunds[1]);
      expect(cityBalance()).toBe(conserved);
      expect(pantryCommits).toEqual([expect.arrayContaining(['action.queue', 'pantry.store'])]);
      expect(pantryCommits[0]).toHaveLength(2);
      console.log(JSON.stringify({ gate: 'last-pantry-lot', winner: winner!.id, loser: loser!.id, price, lot: paidLot, capacity: PANTRY_CAPACITY }));
      assertWorldIntegrity(branch.world);
    }
  } finally { sim.dispose(); for (const branch of restored) branch.dispose(); }
});
