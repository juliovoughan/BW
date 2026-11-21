import assert from 'node:assert/strict';
import { assertWorldIntegrity, mayRetryRecoveryAction, reactivateRecovery, recordRecoveryFailure } from '../../../packages/core/src/index.ts';
import { Simulation } from '../../../packages/simulation/src/index.ts';
import { regionalContext } from '../../../packages/simulation/src/population/brains.ts';

const report = value => console.log(JSON.stringify(value));
const advance = (sim, minutes) => sim.advance(minutes, { interruptible: false });
function resolve(sim, commands) {
  const result = sim.resolver.resolve([{ id: `requirements-audit:${sim.world.revision}`, source: 'requirements-audit', priority: 100, commands }]);
  assert.deepEqual(result.rejected, []);
  assertWorldIntegrity(sim.world);
}

for (const workload of [undefined, 'phase05', 'phase06', 'phase09', 'phase10', 'phase11']) {
  const sim = Simulation.create({ seed: 'requirement-audit-smoke', population: 10, ...(workload ? { workload } : {}) });
  try {
    const { world } = sim;
    advance(sim, 60);
    assertWorldIntegrity(world);
    assert.deepEqual(sim.bus.errors, []);
    report({ case: 'workload-smoke', requested: workload ?? 'default', active: world.simulationConfig.workload,
      time: world.time, urban: !!world.economics, industry: !!world.industry, property: !!world.property,
      recovery: sim.recovery.enabled, foodExpiry: sim.foodExpiryMetrics() !== undefined, causal: !!sim.causal });
  } finally { sim.dispose(); }
}

{
  const sim = Simulation.create({ seed: 'requirement-audit-stock', workload: 'phase11', population: 100 });
  try {
    advance(sim, 61);
    const { world } = sim, id = 'npc-00001', market = 'work-coast-0001', shop = world.buildings[market].position;
    assert.equal(world.life.jobs[id].workplaceId, market);
    const personalFood = Object.entries(world.life.inventories[id] ?? {})
      .filter(([goodId, quantity]) => quantity > 0 && world.life.goods[goodId].nutrition >= 10)
      .map(([goodId, quantity]) => ({ type: 'food.transfer', fromId: id, toId: 'world', goodId, quantity }));
    resolve(sim, [...personalFood, { type: 'entity.move', actorId: id, to: { ...shop, x: shop.x + 300 }, reason: 'Audit distance' }]);
    const current = { ...world.citizens[id], needs: { hunger: 96, energy: 95, social: 100, safety: 100 } };
    const context = { ...regionalContext(world, world.regions.coast, []), storm: false, isNight: false };
    const before = sim.population.foodProductionOpportunity(current, context);
    const quantity = world.life.inventories[market].bread, perceptions = JSON.stringify(world.society.actors[id]);
    assert(quantity > 0);
    resolve(sim, [{ type: 'food.transfer', fromId: market, toId: 'world', goodId: 'bread', quantity }]);
    const after = sim.population.foodProductionOpportunity(current, context);
    assert.equal(JSON.stringify(world.society.actors[id]), perceptions);
    assert.deepEqual([before, after], [false, true]);
    report({ case: 'remote-stock-changes-work-opportunity', minute: world.time, id, market, distanceMetres: 300,
      observationRadius: world.society.settings.interactionRadius, breadBefore: quantity, breadAfter: world.life.inventories[market].bread,
      socialPerceptionUnchanged: true, opportunityBefore: before, opportunityAfter: after });
  } finally { sim.dispose(); }
}

{
  const sim = Simulation.create({ seed: 'personal-goal-action-levels', workload: 'phase11', population: 10 });
  try {
    const id = 'npc-00003', now = sim.world.time;
    assert(sim.autonomy.assignGoal(id, 'maintain-contact', { id: 'eligible-social', priority: 100 }).ok);
    assert(sim.autonomy.assignGoal(id, 'learn-service', { id: 'deferred-workplace', priority: 1 }).ok);
    const actor = structuredClone(sim.world.autonomy.actors[id]);
    actor.goals['deferred-workplace'].retryAt = now + 360;
    actor.nextAt = now;
    resolve(sim, [{ type: 'autonomy.actor', actor }]);
    advance(sim, 1);
    const selected = sim.autonomy.inspect(id).lastDecision;
    assert(selected.at < now + 360 && selected.goalId === 'deferred-workplace' && selected.outcome === 'travel-started');
    report({ case: 'personal-goal-selected-before-retry-deadline', originalRetryAt: now + 360, otherGoal: 'eligible-social', selected });
  } finally { sim.dispose(); }
}

{
  const sim = Simulation.create({ seed: 'audit-autonomy-food-range', workload: 'phase11', population: 10, recovery: false });
  try {
    const { world } = sim, id = 'npc-00003', market = 'work-coast-0001', shop = world.buildings[market].position;
    const quantity = world.life.inventories[id]?.bread ?? 0;
    const commands = [{ type: 'entity.move', actorId: id, to: { ...shop, x: shop.x + 20 }, reason: 'Audit distance' }];
    if (quantity) commands.push({ type: 'food.transfer', fromId: id, toId: 'world', goodId: 'bread', quantity });
    resolve(sim, commands);
    assert(sim.autonomy.assignGoal(id, 'provision').ok);
    advance(sim, 0);
    const decision = sim.autonomy.inspect(id).lastDecision;
    assert(world.life.inventories[market].bread > 0);
    assert.equal(decision.outcome, 'purchase-blocked');
    assert.equal(world.mobility.journeys[id], undefined);
    report({ case: 'personal-provision-blocked-between-route-and-counter-radii', distanceMetres: 20,
      breadAtMarket: world.life.inventories[market].bread, cashCents: world.accounts[world.citizens[id].accountId].balanceCents,
      journeyStarted: false, decision });
  } finally { sim.dispose(); }
}

{
  const sim = Simulation.create({ seed: 'personal-goal-action-levels', workload: 'phase11', population: 10, recovery: false });
  try {
    const { world } = sim, id = 'npc-00003', market = 'work-coast-0001', shop = world.buildings[market].position;
    const citizen = world.citizens[id], cash = world.accounts[citizen.accountId].balanceCents;
    const quantity = world.life.inventories[id]?.bread ?? 0;
    const commands = [
      { type: 'entity.move', actorId: id, to: { ...shop, x: shop.x + 2 }, reason: 'Audit at counter' },
      { type: 'expense.update', expense: { id: `audit-bill:${id}`, actorId: id, payeeAccountId: 'treasury',
        amountCents: cash, periodMinutes: 30 * 1440, nextDueAt: world.time + 60, arrearsCents: 0 } },
    ];
    if (quantity) commands.push({ type: 'food.transfer', fromId: id, toId: 'world', goodId: 'bread', quantity });
    resolve(sim, commands);
    const budget = sim.householdBudget.plan(world.citizens[id], { knownMealPriceCents: world.life.markets[market].prices.bread,
      mealNutrition: world.life.goods.bread.nutrition, ownedNutrition: 0 });
    assert.equal(budget.foodBudgetCents, 0);
    assert(sim.autonomy.assignGoal(id, 'provision').ok);
    advance(sim, 0);
    const spent = cash - world.accounts[citizen.accountId].balanceCents;
    assert(spent > 0);
    assert.equal(world.life.inventories[id].bread, 3);
    assertWorldIntegrity(world);
    report({ case: 'personal-provision-spends-committed-cash', billCents: cash, foodBudgetCents: budget.foodBudgetCents,
      disposableCents: budget.disposableCents, spentCents: spent, purchasedBread: world.life.inventories[id].bread,
      decision: sim.autonomy.inspect(id).lastDecision });
  } finally { sim.dispose(); }
}

{
  const context = { at: 100, actorId: 'audit-actor', regionId: 'coast', needs: { hunger: 95, energy: 70, social: 80 },
    personality: { sociability: 50, diligence: 50, courage: 50, curiosity: 50 }, cashCents: 500, ownedFood: [],
    employment: { employed: false }, options: [], signals: { knowledge: 'no-food-news', route: 'same-place', environment: 'clear' } };
  const market = 'work-coast-0001';
  const failure = { id: 'audit-stockout', actorId: context.actorId, at: context.at, action: 'eat', level: 5, priority: 'CRITICAL',
    trueReason: 'ITEM_UNAVAILABLE', perceivedReason: 'ITEM_UNAVAILABLE', perceivedTargetId: market, observableByActor: true };
  const actor = recordRecoveryFailure(undefined, failure, context).actor;
  const unchanged = { ...context, at: 102 };
  const unrelated = { ...unchanged, signals: { ...context.signals, knowledge: 'no-food-news:unrelated-meeting' } };
  const before = mayRetryRecoveryAction(actor, unchanged, 'eat', market);
  const after = mayRetryRecoveryAction(actor, unrelated, 'eat', market);
  const reactivated = reactivateRecovery(actor, unrelated).changed;
  assert.deepEqual([before, after, reactivated], [false, true, true]);
  report({ case: 'unrelated-knowledge-reopens-arp-eligibility', deadline: actor.objective.retryAt, checkedAt: unchanged.at,
    eligibleBefore: before, eligibleAfter: after, reactivated, foodEvidenceChanged: false });
}
