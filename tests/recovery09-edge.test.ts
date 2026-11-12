import { describe, expect, it } from 'vitest';
import {
  assertWorldIntegrity, DEFAULT_RECOVERY_SETTINGS, mayRetryRecoveryAction, planRecovery, reactivateRecovery,
  recordRecoveryFailure, serializeSave, validateRecoveryActor, planJourney, type ActionFailure, type RecoveryActor,
  type RecoveryContext, type WorldCommand,
} from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { executeRecoveryRoute } from '../packages/simulation/src/recovery/actions';
import { fixtureWorld } from '../packages/core/src/test-fixture';
import { createRecoveryScenario, observeRecoveryCitizen } from '../tools/benchmark/phase09-scenarios';
import { assertConserved } from '../tools/benchmark/phase05-common';

function context(at = 420): RecoveryContext {
  return { at, actorId: 'bob', regionId: 'coast', needs: { hunger: 100, energy: 100, social: 50 },
    personality: { sociability: 50, diligence: 50, courage: 50, curiosity: 50 }, cashCents: 0, ownedFood: [],
    employment: { employed: false }, signals: { knowledge: 'known', route: 'present', environment: 'clear' },
    options: [
      { id: 'food', kind: 'buy-known', targetId: 'shop', goodId: 'bread', knownPriceCents: 100, estimatedMinutes: 20, confidence: 1, risk: 0, source: 'observation', observedAt: 420 },
      { id: 'job-a', kind: 'seek-known-job', targetId: 'workplace-a', estimatedMinutes: 20, confidence: 1, risk: 0, source: 'knowledge', observedAt: 420 },
      { id: 'job-b', kind: 'seek-known-job', targetId: 'workplace-b', estimatedMinutes: 40, confidence: 1, risk: 0, source: 'knowledge', observedAt: 420 },
    ],
  };
}
function initialFailure(): ActionFailure {
  return { id: 'root-meal', actorId: 'bob', at: 420, action: 'eat', level: 5, priority: 'CRITICAL', trueReason: 'INSUFFICIENT_FUNDS', perceivedReason: 'INSUFFICIENT_FUNDS', observableByActor: true, perceivedTargetId: 'shop' };
}
function deniedChild(at: number, parent: string, target = 'workplace-a'): ActionFailure {
  return { id: `job-denied:${at}:${target}`, actorId: 'bob', at, action: 'income', level: 4, priority: 'HIGH', trueReason: 'NO_CAPACITY', perceivedReason: 'NO_CAPACITY', observableByActor: true, perceivedTargetId: target, sourceGoalId: parent };
}
function commit(simulation: Simulation, commands: WorldCommand[]) {
  const result = simulation.resolver.resolve([{ id: `recovery09-edge:${simulation.world.revision}`, source: 'recovery09-edge', priority: 100, commands }]);
  expect(result.rejected).toEqual([]);
}

describe('Phase09 bounded parent objectives and recovery edge cases', () => {
  it('retains vital food when a real prerequisite outcome denies an employment route and chooses another known target', () => {
    const ctx = context(), initial = recordRecoveryFailure(undefined, initialFailure(), ctx)!.actor;
    const planned = planRecovery(initial, ctx).actor, income = planned.subgoals.find(goal => goal.purpose === 'income')!;
    expect(income.route?.targetId).toBe('workplace-a');
    const nextContext = context(421);
    const denied = recordRecoveryFailure(planned, deniedChild(421, income.id), nextContext)!.actor;
    const next = planRecovery(denied, nextContext).actor;
    expect(next.objective?.action).toBe('eat');
    expect(next.lastDecision?.failureId).toBe('root-meal');
    expect(next.subgoals.some(goal => goal.purpose === 'food' && goal.status === 'blocked')).toBe(true);
    expect(next.subgoals.find(goal => goal.purpose === 'income')?.route?.targetId).toBe('workplace-b');
    expect(next.failures.at(-1)?.reason).toBe('NO_CAPACITY');
  });

  it('retains the compact root after child-history pruning and still suppresses an impossible cashless meal', () => {
    let actor: RecoveryActor = recordRecoveryFailure(undefined, initialFailure(), context())!.actor;
    for (let i = 1; i <= 20; i++) actor = recordRecoveryFailure(actor, deniedChild(420 + i, 'root-meal:income', `workplace-${i}`), context(420 + i))!.actor;
    expect(actor.failures).toHaveLength(DEFAULT_RECOVERY_SETTINGS.maxFailures);
    expect(actor.failures.some(failure => failure.id === 'root-meal')).toBe(false);
    expect(actor.objective?.id).toBe('root-meal');
    expect(mayRetryRecoveryAction(actor, context(441), 'eat')).toBe(false);
    const world = fixtureWorld(); world.time = 441;
    expect(() => validateRecoveryActor(actor, world)).not.toThrow();
    const restored = JSON.parse(JSON.stringify(actor)) as RecoveryActor;
    expect(planRecovery(restored, context(441))).toEqual(planRecovery(actor, context(441)));
    expect(actor.recentFailureIds.length).toBeLessThanOrEqual(DEFAULT_RECOVERY_SETTINGS.maxReceipts);
  });

  it('reactivates a vital root on private income even when the latest child failure concerns job capacity', () => {
    const planned = planRecovery(recordRecoveryFailure(undefined, initialFailure(), context())!.actor, context()).actor;
    const denied = recordRecoveryFailure(planned, deniedChild(421, 'root-meal:income'), context(421))!.actor;
    const blocked = planRecovery(denied, context(421)).actor;
    expect(reactivateRecovery(blocked, { ...context(422), needs: { hunger: 100, energy: 99, social: 50 } }).changed).toBe(false);
    const funded = { ...context(422), cashCents: 100 };
    const wake = reactivateRecovery(blocked, funded);
    expect(wake.changed).toBe(true);
    expect(planRecovery(wake.actor, funded).actor.subgoals.find(goal => goal.purpose === 'food')?.route?.kind).toBe('buy-known');
    expect(mayRetryRecoveryAction(wake.actor, funded, 'eat')).toBe(true);
  });

  it('opens a new top-level failure after a previous recovery finished instead of retaining terminal subgoals', () => {
    const ctx = { ...context(), cashCents: 100 }, initial = planRecovery(recordRecoveryFailure(undefined, initialFailure(), ctx)!.actor, ctx).actor;
    for (const goal of initial.subgoals) goal.status = 'completed';
    const nextContext = { ...ctx, at: 421 }, nextFailure: ActionFailure = { ...initialFailure(), id: 'new-independent-travel', at: 421,
      action: 'travel', level: 4, priority: 'HIGH', trueReason: 'ROUTE_BLOCKED', perceivedReason: 'ROUTE_BLOCKED' };
    const reopened = recordRecoveryFailure(initial, nextFailure, nextContext)!.actor;
    expect(reopened.subgoals).toEqual([]);
    expect(reopened.objective?.id).toBe('new-independent-travel');
    expect(planRecovery(reopened, nextContext).actor.subgoals[0]?.purpose).toBe('travel');
  });

  it('backs off the actually denied food provider while leaving other known alternatives eligible', () => {
    const ctx = { ...context(), cashCents: 100, options: [
      ...context().options,
      { ...context().options[0]!, id: 'other-food', targetId: 'other-shop', estimatedMinutes: 40 },
    ] };
    const parent = planRecovery(recordRecoveryFailure(undefined, initialFailure(), ctx)!.actor, ctx).actor;
    const nextContext = { ...ctx, at: 421 };
    const denied = recordRecoveryFailure(parent, { ...initialFailure(), id: 'denied-current-shop', at: 421,
      trueReason: 'ITEM_UNAVAILABLE', perceivedReason: 'ITEM_UNAVAILABLE', sourceGoalId: parent.subgoals[0]!.id }, nextContext)!.actor;
    const planned = planRecovery(denied, nextContext).actor;
    expect(planned.subgoals.find(goal => goal.purpose === 'food')?.route?.targetId).toBe('other-shop');
    const informed = { ...nextContext, at: 422, signals: { ...nextContext.signals, knowledge: 'explicit-provider-restock-observation' } };
    expect(planRecovery(reactivateRecovery(planned, informed).actor, informed).actor.subgoals.find(goal => goal.purpose === 'food')?.route?.targetId).toBe('shop');
  });

  it('does not let a real successful meal resolve an unrelated physically blocked travel objective', () => {
    const fixture = createRecoveryScenario({ scenario: 'owned-food' }), original = fixture.simulation;
    const save = original.snapshot(); original.dispose();
    // A controlled initial road closure changes no cash, goods or needs.
    for (const link of Object.values(save.world.mobility!.links)) link.closedUntil = save.world.time + 1000;
    const simulation = Simulation.fromSave(save), id = fixture.focalId;
    try {
      const at = simulation.world.time, actor = simulation.world.citizens[id]!, pantry = simulation.world.life!.inventories[id]!.bread!;
      const outcome = executeRecoveryRoute({ world: simulation.world, bus: simulation.bus, scheduler: simulation.scheduler, rng: simulation.rng, resolver: simulation.resolver }, id,
        { id: 'known-job-route', kind: 'seek-known-job', targetId: fixture.vacancyId, estimatedMinutes: 60, confidence: 1, risk: 0, source: 'knowledge', observedAt: at },
        { employment: simulation.employment, society: simulation.social });
      // The existing meal must first finish before an independent journey can
      // be attempted. Validate the actual route without interrupting that meal.
      expect(outcome.state).toBe('waiting');
      const blocked = planJourney(simulation.world, id, simulation.world.buildings[fixture.vacancyId]!.position, 'work', fixture.vacancyId);
      expect(blocked).toMatchObject({ ok: false, reason: 'No accessible route' });
      simulation.recovery.recordFailure({ id: 'actual-blocked-route', actorId: id, at, action: 'travel', level: 4, priority: 'HIGH',
        trueReason: 'ROUTE_BLOCKED', perceivedReason: 'ROUTE_BLOCKED', observableByActor: true, perceivedTargetId: fixture.vacancyId });
      simulation.advance(21, { interruptible: false });
      expect(simulation.world.life!.inventories[id]!.bread).toBe(pantry - 1);
      expect(simulation.world.citizens[id]!.needs.hunger).toBeLessThan(actor.needs.hunger);
      const recovery = simulation.recovery.actor(id)!;
      expect(recovery.objective?.action ?? recovery.failures.at(-1)?.action).toBe('travel');
      // The ordinary brain may start another valid activity after the meal;
      // recovery preserves it rather than forcing an artificial planning turn.
      expect(recovery.subgoals.some(goal => goal.status === 'completed')).toBe(false);
      expect(recovery.nextAt).toBeGreaterThan(simulation.world.time);
      expect(simulation.scheduler.pending.some(task => task.kind === 'recovery.cohort')).toBe(true);
      assertConserved(simulation.world, fixture.initialTotals); assertWorldIntegrity(simulation.world);
      expect(simulation.bus.errors).toEqual([]);
    } finally { simulation.dispose(); }
  });

  it('can restore with recovery disabled while pending recovery tasks safely drain', () => {
    const fixture = createRecoveryScenario({ scenario: 'no-vacancy' }), simulation = fixture.simulation;
    let disabled: Simulation | undefined;
    try {
      simulation.advance(21, { interruptible: false });
      const save = simulation.snapshot();
      expect(save.scheduler.tasks.some(task => task.kind === 'recovery.cohort')).toBe(true);
      disabled = Simulation.fromSave(save, { recovery: false });
      const actor = disabled.recovery.actor(fixture.focalId), stats = structuredClone(disabled.world.recovery!.stats);
      expect(() => disabled!.advance(300, { interruptible: false })).not.toThrow();
      expect(disabled.recovery.actor(fixture.focalId)).toEqual(actor);
      expect(disabled.world.recovery!.stats).toEqual(stats);
      assertWorldIntegrity(disabled.world); assertConserved(disabled.world, fixture.initialTotals);
      expect(disabled.bus.errors).toEqual([]);
    } finally { disabled?.dispose(); simulation.dispose(); }
  });

  it('keeps recovery state atomic when a real physical consequence is rejected', () => {
    const fixture = createRecoveryScenario({ scenario: 'no-vacancy' }), simulation = fixture.simulation;
    try {
      simulation.advance(20, { interruptible: false });
      const before = serializeSave(simulation.snapshot()), actor = simulation.recovery.actor(fixture.focalId)!;
      actor.updatedAt = simulation.world.time; actor.updates++;
      const result = simulation.resolver.resolve([{ id: 'recovery-and-impossible-consumption', source: 'recovery09-edge', priority: 100, commands: [
        { type: 'recovery.actor', actor }, { type: 'recovery.stats', key: 'plans', delta: 1 },
        { type: 'economic.consume', actorId: fixture.focalId, goodId: 'bread', quantity: 1 },
      ] }]);
      expect(result.accepted).toEqual([]); expect(result.rejected).toHaveLength(1);
      expect(serializeSave(simulation.snapshot())).toBe(before);
      assertWorldIntegrity(simulation.world); assertConserved(simulation.world, fixture.initialTotals);
    } finally { simulation.dispose(); }
  });

  it('automatically records an actual failed routine journey at important action level four', () => {
    const fixture = createRecoveryScenario({ scenario: 'owned-food' }), initial = fixture.simulation, save = initial.snapshot(); initial.dispose();
    const actor = save.world.citizens[fixture.focalId]!, home = save.world.buildings[actor.homeId]!;
    const remote = Object.values(save.world.regions).find(region => region.id !== home.position.regionId)!;
    actor.position = { ...remote.center }; actor.needs = { hunger: 10, energy: 10, social: 100, safety: 100 };
    actor.activity = { kind: 'idle', startedAt: save.world.time, until: save.world.time };
    actor.lastUpdateAt = save.world.time; actor.nextDecisionAt = save.world.time;
    for (const link of Object.values(save.world.mobility!.links)) link.closedUntil = save.world.time + 1000;
    const simulation = Simulation.fromSave(save), origin = { ...actor.position };
    try {
      simulation.advance(1, { interruptible: false });
      const recovery = simulation.recovery.actor(actor.id)!;
      expect(recovery.failures.some(failure => failure.action === 'travel' && failure.level === 4 && failure.reason === 'ROUTE_BLOCKED')).toBe(true);
      expect(simulation.world.citizens[actor.id]!.position).toEqual(origin);
      expect(simulation.world.mobility!.journeys[actor.id]?.status).not.toBe('in-transit');
      assertConserved(simulation.world, fixture.initialTotals); assertWorldIntegrity(simulation.world);
      expect(simulation.bus.errors).toEqual([]);
    } finally { simulation.dispose(); }
  });

  it('uses a genuine funded local vacancy, earns actual wages and then consumes real food after cash-zero failure', () => {
    const fixture = createRecoveryScenario(), simulation = fixture.simulation;
    const observations = observeRecoveryCitizen(simulation, fixture.focalId), hires: { at: number; distance: number }[] = [];
    const off = simulation.bus.on('world.changed', event => {
      if (event.source !== 'employment' || !event.commands.includes('job.assign') || !event.actorIds?.includes(fixture.focalId)) return;
      const actor = simulation.world.citizens[fixture.focalId]!, workplace = simulation.world.buildings[simulation.world.life!.jobs[actor.id]!.workplaceId]!;
      hires.push({ at: simulation.world.time, distance: Math.hypot(actor.position.x - workplace.position.x, actor.position.y - workplace.position.y) });
    });
    try {
      const now = simulation.world.time, market = simulation.world.buildings[fixture.marketId]!;
      // Existing workers resign through the real service. This creates a
      // productive vacancy without inventing a job, money, capacity or goods.
      for (const id of [...market.employees]) expect(simulation.employment.quit(id).ok).toBe(true);
      expect(market.jobs).toBeGreaterThan(0);
      expect(simulation.world.accounts[market.accountId]!.balanceCents).toBeGreaterThan(480 * 25 * 3);
      simulation.advance(120, { interruptible: false });
      const actor = simulation.world.citizens[fixture.focalId]!, observed = observations.read();
      expect(observed.firstFailureAt).toBe(now + 20);
      expect(observed.firstEmploymentAt).toBeGreaterThanOrEqual(now + 21);
      expect(observed.firstEmploymentAt).toBeLessThan(661); // Before the independent industry hiring review.
      expect(hires).toHaveLength(1); expect(hires[0]!.distance).toBeLessThanOrEqual(80);
      expect(simulation.world.life!.jobs[actor.id]?.workplaceId).toBe(fixture.marketId);
      expect(simulation.world.transactions.some(transaction => transaction.from === market.accountId && transaction.to === actor.accountId && transaction.reason.startsWith('Wage:'))).toBe(true);
      expect(observed.successfulMeals).toBeGreaterThan(0);
      expect(actor.needs.hunger).toBeLessThan(95);
      expect(simulation.world.recovery!.stats.reactivated).toBeGreaterThan(0);
      assertConserved(simulation.world, fixture.initialTotals); assertWorldIntegrity(simulation.world);
      expect(simulation.bus.errors).toEqual([]);
    } finally { off(); observations.dispose(); simulation.dispose(); }
  });

  it('learns unpaid wages only after actual work and a failed real payroll, without reading employer cash as personal knowledge', () => {
    const fixture = createRecoveryScenario(), simulation = fixture.simulation;
    try {
      const market = simulation.world.buildings[fixture.marketId]!, focal = fixture.focalId;
      for (const id of [...market.employees]) expect(simulation.employment.quit(id).ok).toBe(true);
      expect(simulation.employment.apply(focal, market.id).ok).toBe(true);
      const funds = simulation.world.accounts[market.accountId]!.balanceCents;
      const priorWageReceipts = simulation.world.transactions.filter(transaction => transaction.to === simulation.world.citizens[focal]!.accountId && transaction.reason.startsWith('Wage:')).length;
      commit(simulation, [{ type: 'money.transfer', from: market.accountId, to: 'treasury', amountCents: funds,
        reason: 'Controlled creditor settlement: existing company funds remain in the city ledger.' }]);
      simulation.advance(19, { interruptible: false });
      expect(simulation.recovery.actor(focal)?.failures.some(failure => failure.reason === 'PAYMENT_UNPAID') ?? false).toBe(false);
      simulation.advance(45, { interruptible: false });
      expect(simulation.world.economics!.businesses[market.id]!.wageArrears[focal]).toBeGreaterThan(0);
      expect(simulation.recovery.actor(focal)!.failures.some(failure => failure.action === 'income' && failure.level === 4 && failure.reason === 'PAYMENT_UNPAID' && failure.blocker === 'unpaid-work')).toBe(true);
      expect(simulation.world.transactions.filter(transaction => transaction.to === simulation.world.citizens[focal]!.accountId && transaction.reason.startsWith('Wage:'))).toHaveLength(priorWageReceipts);
      // Earlier wages belong to fixture setup settling the original contract;
      // the newly worked unfunded shift creates a claim, never minted income.
      expect(simulation.world.accounts[simulation.world.citizens[focal]!.accountId]!.balanceCents).toBe(0);
      assertConserved(simulation.world, fixture.initialTotals); assertWorldIntegrity(simulation.world);
      expect(simulation.bus.errors).toEqual([]);
    } finally { simulation.dispose(); }
  });

  it('reactivates a hungry worker when actual production awards a finite earned staff meal', () => {
    const fixture = createRecoveryScenario(), simulation = fixture.simulation;
    const receipts: { at: number; quantity: number; nextAt: number; fingerprintFood: string; actorIds: string[] }[] = [];
    let off = () => {};
    try {
      const market = simulation.world.buildings[fixture.marketId]!, focal = fixture.focalId;
      for (const id of [...market.employees]) expect(simulation.employment.quit(id).ok).toBe(true);
      expect(simulation.employment.apply(focal, market.id).ok).toBe(true);
      const funds = simulation.world.accounts[market.accountId]!.balanceCents;
      commit(simulation, [{ type: 'money.transfer', from: market.accountId, to: 'treasury', amountCents: funds,
        reason: 'Controlled creditor settlement preserves funds while the company retains finite production inputs.' }]);
      // This scenario starts with depleted retail shelves and finite existing
      // flour. Reallocate the initial finished goods to the represented
      // exterior so ordinary demand genuinely requires new production.
      const allocation: WorldCommand[] = [];
      for (const [goodId, quantity] of Object.entries(simulation.world.life!.inventories[market.id]!)) {
        if (!quantity || simulation.world.life!.goods[goodId]!.nutrition < 10) continue;
        allocation.push({ type: 'goods.adjust', ownerId: market.id, goodId, delta: -quantity, reason: 'Controlled initial finished-goods allocation' },
          { type: 'goods.adjust', ownerId: 'world', goodId, delta: quantity, reason: 'Existing finished goods remain conserved outside local retail' });
      }
      commit(simulation, allocation);
      const beforeStaffMeals = simulation.world.economics!.stats.staffMealsProvided;
      simulation.advance(20, { interruptible: false });
      expect(simulation.recovery.actor(focal)?.objective?.action).toBe('eat');
      expect(simulation.world.citizens[focal]!.activity.kind).toBe('working');
      off = simulation.bus.on('world.changed', event => {
        // Every real business operation settles accrued production first;
        // the earned meal can therefore arrive inside payroll as well as a
        // standalone production task. Follow the actual owner metadata.
        if (!event.commands.some(command => command.startsWith('economic.')) || !event.actorIds?.includes(focal)) return;
        const quantity = Object.entries(simulation.world.life!.inventories[focal]!).reduce((n, [good, units]) => n + (simulation.world.life!.goods[good]!.nutrition >= 10 ? units : 0), 0);
        const actor = simulation.recovery.actor(focal);
        if (quantity > 0 && actor) receipts.push({ at: simulation.world.time, quantity, nextAt: actor.nextAt, fingerprintFood: actor.fingerprint.food, actorIds: event.actorIds ?? [] });
      });
      simulation.advance(90, { interruptible: false });
      expect(simulation.world.economics!.stats.staffMealsProvided).toBeGreaterThan(beforeStaffMeals);
      expect(receipts.length).toBeGreaterThan(0);
      expect(receipts.some(receipt => receipt.actorIds.includes(focal) && receipt.nextAt === receipt.at && (JSON.parse(receipt.fingerprintFood) as [string, number, number][]).some(food => food[1] > 0)), JSON.stringify(receipts)).toBe(true);
      expect(simulation.world.economics!.businesses[market.id]!.totalProduced).toBeGreaterThan(0);
      assertConserved(simulation.world, fixture.initialTotals); assertWorldIntegrity(simulation.world);
      expect(simulation.bus.errors).toEqual([]);
    } finally { off(); simulation.dispose(); }
  });

  it('reactivates only the actual recipient of a validated observation, while a distant fact remains unknown', () => {
    const fixture = createRecoveryScenario({ scenario: 'no-vacancy' }), simulation = fixture.simulation;
    try {
      simulation.advance(21, { interruptible: false });
      const focal = simulation.world.citizens[fixture.focalId]!, other = Object.values(simulation.world.citizens).find(citizen => citizen.alive && citizen.position.regionId !== focal.position.regionId)!;
      const before = simulation.recovery.actor(focal.id), factId = `edge-observation:${simulation.world.time}`;
      commit(simulation, [{ type: 'social.fact', fact: { id: `${factId}:remote`, at: simulation.world.time,
        regionId: other.position.regionId, entityIds: [other.id], claim: { type: 'incident', subjectId: other.id, label: 'Observed an existing local notice.' },
        origin: 'observation', importance: 0.5, disclosure: 'public', transmissions: 0 }, witnessIds: [other.id] }]);
      expect(simulation.recovery.actor(focal.id)).toEqual(before);
      expect(simulation.world.society!.actors[focal.id]!.knowledge[`${factId}:remote`]).toBeUndefined();
      const reactivated = simulation.world.recovery!.stats.reactivated;
      commit(simulation, [{ type: 'social.fact', fact: { id: `${factId}:private`, at: simulation.world.time,
        regionId: focal.position.regionId, entityIds: [focal.id], claim: { type: 'incident', subjectId: focal.id, label: 'Observed a nearby public notice.' },
        origin: 'observation', importance: 0.5, disclosure: 'public', transmissions: 0 }, witnessIds: [focal.id] }]);
      expect(simulation.world.society!.actors[focal.id]!.knowledge[`${factId}:private`]).toBeDefined();
      expect(simulation.world.society!.actors[other.id]!.knowledge[`${factId}:private`]).toBeUndefined();
      expect(simulation.world.recovery!.stats.reactivated).toBe(reactivated + 1);
      expect(simulation.recovery.actor(focal.id)!.nextAt).toBe(simulation.world.time);
      assertConserved(simulation.world, fixture.initialTotals); assertWorldIntegrity(simulation.world);
      expect(simulation.bus.errors).toEqual([]);
    } finally { simulation.dispose(); }
  });

  it('approaches the actual home before resting and rejects a physically flooded home without changing resources', () => {
    const fixture = createRecoveryScenario({ scenario: 'owned-food' }), original = fixture.simulation, save = original.snapshot(); original.dispose();
    const actor = save.world.citizens[fixture.focalId]!, home = save.world.buildings[actor.homeId]!, region = save.world.regions[home.position.regionId]!;
    actor.activity = { kind: 'idle', startedAt: save.world.time, until: save.world.time };
    actor.position = { ...home.position, x: home.position.x + 40 };
    region.flood = 0; region.fire = 0; region.weather.condition = 'clear';
    let simulation = Simulation.fromSave(save);
    const route = { id: 'known-home-rest', kind: 'rest' as const, targetId: home.id, estimatedMinutes: 60, confidence: 1, risk: 0, source: 'self' as const, observedAt: save.world.time };
    try {
      const before = serializeSave(simulation.snapshot()), outcome = executeRecoveryRoute(simulation, actor.id, route, { employment: simulation.employment, society: simulation.social });
      expect(outcome).toMatchObject({ ok: true, startedAction: 'travel' });
      expect(outcome.commands.some(command => command.type === 'mobility.travel')).toBe(true);
      expect(outcome.commands.some(command => command.type === 'citizen.update' && command.patch.activity?.kind === 'sleeping')).toBe(false);
      expect(serializeSave(simulation.snapshot())).toBe(before);
    } finally { simulation.dispose(); }
    actor.position = { ...home.position }; region.flood = 0.7;
    simulation = Simulation.fromSave(save);
    try {
      const before = serializeSave(simulation.snapshot()), outcome = executeRecoveryRoute(simulation, actor.id, route, { employment: simulation.employment, society: simulation.social });
      expect(outcome).toMatchObject({ ok: false, failureReason: 'WEATHER_UNSAFE', failedAction: 'rest', failedLevel: 5, commands: [] });
      expect(serializeSave(simulation.snapshot())).toBe(before);
      assertConserved(simulation.world, fixture.initialTotals); assertWorldIntegrity(simulation.world);
    } finally { simulation.dispose(); }
  });

  it('denies an outdoor meal in a storm but permits the same finite owned food inside a safe real home', () => {
    const fixture = createRecoveryScenario({ scenario: 'owned-food' }), original = fixture.simulation, save = original.snapshot(); original.dispose();
    const actor = save.world.citizens[fixture.focalId]!, region = save.world.regions[actor.position.regionId]!;
    actor.activity = { kind: 'idle', startedAt: save.world.time, until: save.world.time };
    region.weather.condition = 'storm'; region.flood = 0; region.fire = 0;
    const route = { id: 'private-owned-meal', kind: 'consume-owned' as const, goodId: 'bread', estimatedMinutes: 20, confidence: 1, risk: 0, source: 'self' as const, observedAt: save.world.time };
    let simulation = Simulation.fromSave(save);
    try {
      const before = serializeSave(simulation.snapshot()), outcome = executeRecoveryRoute(simulation, actor.id, route, { employment: simulation.employment, society: simulation.social });
      expect(outcome).toMatchObject({ ok: false, failureReason: 'WEATHER_UNSAFE', failedAction: 'eat', failedLevel: 5, commands: [] });
      expect(serializeSave(simulation.snapshot())).toBe(before);
    } finally { simulation.dispose(); }
    const home = save.world.buildings[actor.homeId]!;
    actor.position = { ...home.position };
    save.world.regions[home.position.regionId]!.weather.condition = 'storm';
    save.world.regions[home.position.regionId]!.flood = 0; save.world.regions[home.position.regionId]!.fire = 0;
    simulation = Simulation.fromSave(save);
    try {
      const inventory = structuredClone(simulation.world.life!.inventories[actor.id]), hunger = simulation.world.citizens[actor.id]!.needs.hunger;
      const outcome = executeRecoveryRoute(simulation, actor.id, route, { employment: simulation.employment, society: simulation.social });
      expect(outcome).toMatchObject({ ok: true, startedAction: 'meal', nextAt: save.world.time + 20 });
      expect(outcome.commands.some(command => command.type === 'economic.consume')).toBe(false);
      expect(simulation.world.life!.inventories[actor.id]).toEqual(inventory);
      expect(simulation.world.citizens[actor.id]!.needs.hunger).toBe(hunger);
      assertConserved(simulation.world, fixture.initialTotals); assertWorldIntegrity(simulation.world);
    } finally { simulation.dispose(); }
  });
});

