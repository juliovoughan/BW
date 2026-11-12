import { describe, expect, it } from 'vitest';
import type { ActionFailure, RecoveryActor, RecoveryContext, RecoveryOption } from '../packages/core/src/recovery/model';
import { createRecoveryState, DEFAULT_RECOVERY_SETTINGS } from '../packages/core/src/recovery/model';
import { classifyRecoveryFailure, mayRetryRecoveryAction, planRecovery, reactivateRecovery, recordRecoveryFailure } from '../packages/core/src/recovery/planning';
import { assertRecoveryIntegrity, validateRecoveryActor, validateRecoverySettings } from '../packages/core/src/recovery/validation';
import { fixtureWorld } from '../packages/core/src/test-fixture';

function option(id: string, kind: RecoveryOption['kind'], overrides: Partial<RecoveryOption> = {}): RecoveryOption {
  return { id, kind, estimatedMinutes: 20, confidence: 1, risk: 0, observedAt: 420, source: 'observation', ...overrides };
}
function context(overrides: Partial<RecoveryContext> = {}): RecoveryContext {
  return { at: 420, actorId: 'bob', regionId: 'coast', needs: { hunger: 98, energy: 50, social: 50 }, personality: { sociability: 0.5, diligence: 0.5, courage: 0.5, curiosity: 0.5 }, cashCents: 0, ownedFood: [], employment: { employed: false }, options: [], signals: { knowledge: 'none', route: 'none', environment: 'clear' }, ...overrides };
}
function failure(overrides: Partial<ActionFailure> = {}): ActionFailure {
  return { id: 'failure:1', actorId: 'bob', at: 420, action: 'eat', level: 5, priority: 'CRITICAL', trueReason: 'INSUFFICIENT_FUNDS', perceivedReason: 'INSUFFICIENT_FUNDS', observableByActor: true, ...overrides };
}
function recorded(ctx = context(), problem = failure()): RecoveryActor { return recordRecoveryFailure(undefined, problem, ctx)!.actor; }

describe('Phase09 bounded causal recovery core', () => {
  it('reacts only to important/vital actual failures, never social levels even marked critical', () => {
    for (const level of [1, 2, 3] as const) expect(recordRecoveryFailure(undefined, failure({ level }), context())).toBeUndefined();
    expect(recordRecoveryFailure(undefined, failure({ level: 4, priority: 'HIGH' }), context())?.changed).toBe(true);
    expect(recordRecoveryFailure(undefined, failure({ level: 5 }), context())?.changed).toBe(true);
    expect(recordRecoveryFailure(undefined, failure({ priority: 'NORMAL' }), context())).toBeUndefined();
    const existing = recorded();
    expect(recordRecoveryFailure(existing, failure({ id: 'social', level: 3 }), context())).toEqual({ actor: existing, stats: {}, changed: false });
  });

  it('keeps urgent food and medium employment distinct for an unemployed penniless citizen', () => {
    const ctx = context({ options: [option('bread', 'buy-known', { knownPriceCents: 100, targetId: 'shop' }), option('entry', 'seek-known-job', { targetId: 'shop', estimatedMinutes: 60 })] });
    const result = planRecovery(recorded(ctx), ctx);
    expect(result.actor.subgoals.map(goal => [goal.horizon, goal.purpose, goal.status])).toEqual([['immediate', 'food', 'blocked'], ['medium', 'income', 'ready']]);
    expect(result.actor.subgoals[1]?.route?.kind).toBe('seek-known-job');
    expect(ctx.cashCents).toBe(0); expect(ctx.ownedFood).toEqual([]);
  });

  it('recognizes employed pending wages and unpaid work without inventing unemployment', () => {
    const ctx = context({ employment: { employed: true, workplaceId: 'shop', expectedPaymentAt: 480, unpaidWagesCents: 250 }, options: [option('payday', 'wait-payment', { estimatedMinutes: 60 })] });
    expect(classifyRecoveryFailure('INSUFFICIENT_FUNDS', ctx).blocker).toBe('unpaid-work');
    const result = planRecovery(recorded(ctx), ctx);
    expect(result.actor.subgoals[0]?.status).toBe('blocked');
    expect(result.actor.subgoals[1]?.reason).toBe('earned-wages-unpaid');
    expect(result.actor.subgoals[1]?.route?.kind).toBe('wait-payment');
  });

  it('does not replace an unresolved vital meal with unnecessary sleep or hide known payday', () => {
    const ctx = context({ needs: { hunger: 100, energy: 100, social: 50 }, options: [option('sleep', 'rest')] });
    expect(planRecovery(recorded(ctx), ctx).actor.subgoals[0]?.status).toBe('blocked');
    const employed = { ...ctx, needs: { ...ctx.needs, energy: 10 }, employment: { employed: true, expectedPaymentAt: 480 }, options: [...ctx.options, option('pay', 'wait-payment', { estimatedMinutes: 60 })] };
    const planned = planRecovery(recorded(employed), employed).actor;
    expect(planned.subgoals[0]?.route).toBeUndefined();
    expect(planned.subgoals[1]?.route?.kind).toBe('wait-payment');
  });

  it('uses the actual 0–100 personality scale in risk-sensitive known-route selection', () => {
    const options = [option('quick-risky', 'buy-known', { targetId: 'risky', knownPriceCents: 1, estimatedMinutes: 20, risk: 20 }), option('slow-safe', 'buy-known', { targetId: 'safe', knownPriceCents: 1, estimatedMinutes: 55, risk: 0 })];
    const cautious = context({ cashCents: 2, personality: { sociability: 50, diligence: 50, courage: 10, curiosity: 50 }, options });
    const courageous = { ...cautious, personality: { ...cautious.personality, courage: 95 } };
    expect(planRecovery(recorded(cautious), cautious).actor.subgoals[0]?.route?.targetId).toBe('safe');
    expect(planRecovery(recorded(courageous), courageous).actor.subgoals[0]?.route?.targetId).toBe('risky');
  });

  it('permits real owned food after a funds failure and chooses the private consumption route', () => {
    const ctx = context({ options: [option('bread', 'buy-known', { knownPriceCents: 100 })] });
    const actor = recorded(ctx);
    const withFood = { ...ctx, at: 421, ownedFood: [{ goodId: 'bread', quantity: 1, nutrition: 35 }], options: [option('pantry', 'consume-owned', { goodId: 'bread', source: 'self' })] };
    expect(mayRetryRecoveryAction(actor, withFood, 'eat')).toBe(true);
    const awake = reactivateRecovery(actor, withFood);
    expect(awake.changed).toBe(true);
    expect(planRecovery(awake.actor, withFood).actor.subgoals[0]?.route?.kind).toBe('consume-owned');
  });

  it('uses only known affordable providers and does not rewrite a stale stock belief with world truth', () => {
    const ctx = context({ cashCents: 200, options: [option('expensive', 'buy-known', { targetId: 'luxury', knownPriceCents: 500 }), option('known', 'buy-known', { targetId: 'shop', knownPriceCents: 100, source: 'belief' })] });
    const actor = recorded(ctx, failure({ trueReason: 'ITEM_UNAVAILABLE', perceivedReason: 'UNKNOWN_FAILURE', observableByActor: false }));
    const planned = planRecovery(actor, ctx).actor;
    expect(planned.subgoals[0]?.route?.targetId).toBe('shop');
    expect(planned.failures[0]?.reason).toBe('UNKNOWN_FAILURE');
    expect(planned.subgoals[0]?.route?.source).toBe('belief');
  });

  it('technical causes and unobserved targets cannot leak into canonical recovery', () => {
    const ctx = context();
    const first = failure({ trueReason: 'ITEM_UNAVAILABLE', perceivedReason: 'UNKNOWN_FAILURE', observableByActor: false, perceivedTargetId: 'secret-shop' });
    const second = failure({ trueReason: 'ROUTE_BLOCKED', perceivedReason: 'WEATHER_UNSAFE', observableByActor: false, perceivedTargetId: 'secret-route' });
    expect(planRecovery(recorded(ctx, first), ctx)).toEqual(planRecovery(recorded(ctx, second), ctx));
    expect(JSON.stringify(planRecovery(recorded(ctx, first), ctx))).not.toContain('secret-shop');
  });

  it('rejects circular preconditions while retaining only compact conclusions', () => {
    const options = [option('a', 'buy-known', { knownPriceCents: 100, requirements: [{ key: 'access-a', satisfied: false, alternatives: ['b'] }] }), option('b', 'buy-known', { knownPriceCents: 100, requirements: [{ key: 'access-b', satisfied: false, alternatives: ['a'] }] })];
    const ctx = context({ cashCents: 200, options });
    const result = planRecovery(recorded(ctx), ctx);
    expect(result.stats.cycles).toBeGreaterThan(0);
    expect(result.actor.subgoals[0]?.status).toBe('blocked');
    expect(JSON.stringify(result.actor)).not.toContain('requirements');
    expect(result.actor.lastDecision!.nodes).toBeLessThanOrEqual(DEFAULT_RECOVERY_SETTINGS.maxNodes);
  });

  it('enforces depth/node/logical budgets deterministically instead of using CPU cutoffs', () => {
    const options = Array.from({ length: 12 }, (_, index) => option(`node:${index}`, 'buy-known', { knownPriceCents: 1, requirements: index === 11 ? [] : [{ key: 'prerequisite', satisfied: false, alternatives: [`node:${index + 1}`] }] }));
    const ctx = context({ cashCents: 10, options });
    const settings = { ...DEFAULT_RECOVERY_SETTINGS, maxDepth: 2, maxNodes: 3, maxLogicalMinutes: 30, immediateMinutes: 20 };
    const result = planRecovery(recorded(ctx), ctx, settings);
    expect(result.actor.lastDecision!.nodes).toBeLessThanOrEqual(3);
    expect(result.actor.lastDecision!.depth).toBeLessThanOrEqual(2);
    expect(result.stats.budgetStops).toBe(1);
    expect(result).toEqual(planRecovery(recorded(ctx), ctx, settings));
  });

  it('does not call a prerequisite job an immediate meal', () => {
    const ctx = context({ cashCents: 100, options: [option('bread', 'buy-known', { knownPriceCents: 50, requirements: [{ key: 'qualification', satisfied: false, alternatives: ['job'] }] }), option('job', 'seek-known-job')] });
    const result = planRecovery(recorded(ctx), ctx);
    expect(result.actor.subgoals[0]?.status).toBe('blocked');
    expect(result.actor.subgoals[1]?.route?.kind).toBe('seek-known-job');
  });

  it('backs off repeated impossibility but never authorizes cashless buying on timer expiry', () => {
    let ctx = context({ options: [option('bread', 'buy-known', { knownPriceCents: 100, targetId: 'shop' })] });
    let actor = recorded(ctx, failure({ perceivedTargetId: 'shop' }));
    const originalDelay = actor.failures[0]!.retryAt - ctx.at;
    ctx = { ...ctx, at: 421 };
    actor = recordRecoveryFailure(actor, failure({ id: 'failure:2', at: 421, perceivedTargetId: 'shop' }), ctx)!.actor;
    expect(actor.failures[1]!.retryAt - ctx.at).toBe(originalDelay * 2);
    expect(mayRetryRecoveryAction(actor, { ...ctx, at: 100000 }, 'eat', 'shop')).toBe(false);
    expect(mayRetryRecoveryAction(actor, { ...ctx, at: 100000 }, 'eat', 'another-shop')).toBe(false);
    expect(mayRetryRecoveryAction(actor, { ...ctx, cashCents: 100 }, 'eat', 'shop')).toBe(true);
    expect(mayRetryRecoveryAction(actor, { ...ctx, cashCents: 50, options: [option('cheaper', 'buy-known', { targetId: 'another-shop', knownPriceCents: 50 })] }, 'eat', 'another-shop')).toBe(true);
    const funded = { ...ctx, cashCents: 100 };
    expect(mayRetryRecoveryAction(reactivateRecovery(actor, funded).actor, funded, 'eat', 'shop')).toBe(true);
  });

  it('wakes structural plans only for private/perceived relevant changes', () => {
    const ctx = context(), actor = planRecovery(recorded(ctx), ctx).actor;
    expect(reactivateRecovery(actor, { ...ctx, at: 421, needs: { ...ctx.needs, hunger: 99 } }).changed).toBe(false);
    expect(reactivateRecovery(actor, { ...ctx, at: 421, cashCents: 100 }).changed).toBe(true);
    expect(reactivateRecovery(actor, { ...ctx, at: 421, employment: { employed: true } }).changed).toBe(true);
    expect(reactivateRecovery(actor, { ...ctx, at: 421, signals: { ...ctx.signals, knowledge: 'heard-provider' } }).changed).toBe(true);
  });

  it('keeps bounded memory/receipts, ignores duplicates and rejects clock rollback', () => {
    let actor = recorded();
    for (let index = 1; index <= 40; index += 1) {
      const ctx = context({ at: 420 + index });
      actor = recordRecoveryFailure(actor, failure({ id: `failure:${index + 1}`, at: ctx.at }), ctx)!.actor;
      actor = planRecovery(actor, ctx).actor;
    }
    expect(actor.failures).toHaveLength(6); expect(actor.recentFailureIds).toHaveLength(8); expect(actor.subgoals.length).toBeLessThanOrEqual(3);
    const duplicate = recordRecoveryFailure(actor, failure({ id: 'failure:41', at: 460 }), context({ at: 460 }))!;
    expect(duplicate.changed).toBe(false); expect(duplicate.actor).toBe(actor);
    expect(recordRecoveryFailure(actor, failure(), context())!.changed).toBe(false);
  });

  it('preserves all inputs and JSON roundtrip planning continuity', () => {
    const ctx = context({ cashCents: 300, options: [option('bread', 'buy-known', { knownPriceCents: 100 })] });
    const actor = recorded(ctx), before = JSON.stringify({ actor, ctx });
    const direct = planRecovery(actor, ctx);
    expect(JSON.stringify({ actor, ctx })).toBe(before);
    expect(direct).toEqual(planRecovery(JSON.parse(JSON.stringify(actor)) as RecoveryActor, JSON.parse(JSON.stringify(ctx)) as RecoveryContext));
    const world = fixtureWorld(); world.time = ctx.at;
    validateRecoveryActor(direct.actor, world);
  });

  it('validates compact state and refuses oversize memories or retained dependency graphs', () => {
    const world = fixtureWorld(), ctx = context({ cashCents: 100, options: [option('bread', 'buy-known', { knownPriceCents: 100 })] });
    const actor = planRecovery(recorded(ctx), ctx).actor;
    expect(() => validateRecoveryActor(actor, world)).not.toThrow();
    expect(() => validateRecoveryActor({ ...actor, failures: Array(7).fill(actor.failures[0]) }, world)).toThrow();
    const unsafe = structuredClone(actor); unsafe.subgoals[0]!.route!.requirements = [{ key: 'tree', satisfied: true }];
    expect(() => validateRecoveryActor(unsafe, world)).toThrow('search graph');
    expect(() => validateRecoverySettings({ ...DEFAULT_RECOVERY_SETTINGS, maxNodes: 1000000 })).toThrow('hard limit');
    const state = createRecoveryState(420); state.actors.bob = actor;
    expect(() => assertRecoveryIntegrity(Object.assign(world, { recovery: state }))).not.toThrow();
  });

  it('disabled recovery performs no preparation or mutation', () => {
    const settings = { ...DEFAULT_RECOVERY_SETTINGS, enabled: false }, ctx = context();
    expect(recordRecoveryFailure(undefined, failure(), ctx, settings)).toBeUndefined();
    const actor = recorded();
    expect(planRecovery(actor, ctx, settings)).toEqual({ actor, stats: {}, changed: false });
    expect(reactivateRecovery(actor, { ...ctx, cashCents: 10 }, settings)).toEqual({ actor, stats: {}, changed: false });
  });
});
