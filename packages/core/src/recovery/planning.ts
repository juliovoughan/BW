import type { ActionFailure, FailureReason, RecoveryActionKind, RecoveryActor, RecoveryBlocker, RecoveryContext, RecoveryFailureMemory, RecoveryFingerprint, RecoveryOption, RecoveryResult, RecoverySettings, RecoverySubgoal, RetryClass } from './model';
import { DEFAULT_RECOVERY_SETTINGS, RECOVERY_LIMITS } from './model';
import { isRecoveryActionLevel } from '../action-priority';

/** No clock/RNG/world access: identical perceptions always produce identical recovery. */
function settingsWithBounds(settings: RecoverySettings): RecoverySettings {
  return { ...settings, maxFailures: Math.max(1, Math.min(RECOVERY_LIMITS.failures, settings.maxFailures)), maxSubgoals: Math.max(1, Math.min(RECOVERY_LIMITS.subgoals, settings.maxSubgoals)), maxReceipts: Math.max(1, Math.min(RECOVERY_LIMITS.receipts, settings.maxReceipts)), maxOptions: Math.max(1, Math.min(RECOVERY_LIMITS.options, settings.maxOptions)), maxNodes: Math.max(1, Math.min(RECOVERY_LIMITS.nodes, settings.maxNodes)), maxDepth: Math.max(1, Math.min(RECOVERY_LIMITS.depth, settings.maxDepth)) };
}
function compareId(left: string, right: string): number { return left < right ? -1 : left > right ? 1 : 0; }
export function recoveryFingerprint(context: RecoveryContext): RecoveryFingerprint {
  return {
    cashCents: context.cashCents,
    food: JSON.stringify(context.ownedFood.filter(food => food.quantity > 0).map(food => [food.goodId, food.quantity, food.nutrition]).sort((a, b) => compareId(String(a[0]), String(b[0])))),
    employment: JSON.stringify(context.employment), regionId: context.regionId,
    knowledge: context.signals.knowledge, route: context.signals.route, environment: context.signals.environment,
  };
}
export function classifyRecoveryFailure(reason: FailureReason, context: RecoveryContext): { retryClass: RetryClass; blocker: RecoveryBlocker } {
  switch (reason) {
    case 'INSUFFICIENT_FUNDS': return { retryClass: 'STRUCTURAL', blocker: context.employment.employed ? (context.employment.unpaidWagesCents ?? 0) > 0 ? 'unpaid-work' : 'money' : 'employment' };
    case 'EMPLOYMENT_REQUIRED': return { retryClass: 'STRUCTURAL', blocker: 'employment' };
    case 'PAYMENT_UNPAID': return { retryClass: 'STRUCTURAL', blocker: 'unpaid-work' };
    case 'ITEM_UNAVAILABLE': return { retryClass: 'ALTERNATIVE_AVAILABLE', blocker: 'supply' };
    case 'NO_KNOWN_PROVIDER': return { retryClass: 'STRUCTURAL', blocker: 'supply' };
    case 'SHOP_CLOSED': return { retryClass: 'TRANSIENT', blocker: 'opening-hours' };
    case 'ROUTE_BLOCKED': return { retryClass: 'TRANSIENT', blocker: 'route' };
    case 'WEATHER_UNSAFE': return { retryClass: 'TRANSIENT', blocker: 'safety' };
    case 'ACCESS_DENIED': return { retryClass: 'STRUCTURAL', blocker: 'access' };
    case 'NO_CAPACITY': case 'RESOURCE_RESERVED': return { retryClass: 'TRANSIENT', blocker: 'capacity' };
    default: return { retryClass: 'TRANSIENT', blocker: 'unknown' };
  }
}
function backoff(retryClass: RetryClass, repetitions: number, settings: RecoverySettings): number {
  const base = retryClass === 'STRUCTURAL' ? settings.structuralBackoffMinutes : retryClass === 'ALTERNATIVE_AVAILABLE' ? settings.alternativeBackoffMinutes : settings.transientBackoffMinutes;
  return Math.max(1, Math.min(settings.maxBackoffMinutes, base * 2 ** Math.min(10, repetitions - 1)));
}
function newActor(context: RecoveryContext): RecoveryActor {
  return { actorId: context.actorId, failures: [], subgoals: [], recentFailureIds: [], createdAt: context.at, updatedAt: context.at, nextAt: context.at, fingerprint: recoveryFingerprint(context), updates: 0 };
}
function conditionSignature(memory: Pick<RecoveryFailureMemory, 'action' | 'blocker'>, context: RecoveryContext): string {
  const parts: unknown[] = [context.regionId, context.signals.knowledge];
  if (memory.action === 'eat') parts.push(context.ownedFood.map(food => [food.goodId, food.quantity, food.nutrition]));
  if (memory.blocker === 'money' || memory.blocker === 'employment' || memory.blocker === 'unpaid-work') {
    const job = context.employment;
    parts.push(context.cashCents, job.employed, job.workplaceId, job.expectedPaymentAt, job.unpaidWagesCents);
  }
  if (memory.blocker === 'route') parts.push(context.signals.route);
  if (memory.blocker === 'safety') parts.push(context.signals.environment);
  const text = JSON.stringify(parts); let first = 2166136261, second = 5381;
  for (let index = 0; index < text.length; index++) { const code = text.charCodeAt(index); first = Math.imul(first ^ code, 16777619); second = Math.imul(second, 33) ^ code; }
  return `${(first >>> 0).toString(16).padStart(8, '0')}${(second >>> 0).toString(16).padStart(8, '0')}`;
}
function failureConditionChanged(actor: RecoveryActor, context: RecoveryContext, memory: RecoveryFailureMemory): boolean {
  return memory.condition === undefined ? changedCondition(actor.fingerprint, context, memory) : memory.condition !== conditionSignature(memory, context);
}
/** Only important, actually perceived failures enter persistent cognitive memory. */
export function recordRecoveryFailure(previous: RecoveryActor | undefined, failure: ActionFailure, context: RecoveryContext, settings: RecoverySettings = DEFAULT_RECOVERY_SETTINGS): RecoveryResult | undefined {
  if (failure.actorId !== context.actorId || failure.at !== context.at) throw new Error('Recovery failure/context identity or clock mismatch');
  if (!settings.enabled || !isRecoveryActionLevel(failure.level) || failure.priority !== 'CRITICAL' && failure.priority !== 'HIGH') return previous === undefined ? undefined : { actor: previous, stats: {}, changed: false };
  if (previous !== undefined && (previous.actorId !== context.actorId || failure.at < previous.updatedAt || previous.recentFailureIds.includes(failure.id))) return { actor: previous, stats: {}, changed: false };
  const config = settingsWithBounds(settings);
  const actor = previous ?? newActor(context);
  const reason = failure.observableByActor ? failure.perceivedReason : 'UNKNOWN_FAILURE';
  const targetId = failure.observableByActor ? failure.perceivedTargetId : undefined;
  // Backoff measures an unresolved streak, not lifetime failures. A real
  // successful action terminates its streak while retaining the history.
  const unresolved = actor.subgoals.length === 0 || actor.subgoals.some(goal => goal.status !== 'completed' && goal.status !== 'abandoned');
  const same = unresolved ? [...actor.failures].reverse().find(memory => memory.action === failure.action && memory.reason === reason && memory.targetId === targetId) : undefined;
  const repetitions = Math.min(1000000, (same?.repetitions ?? 0) + 1);
  const classification = classifyRecoveryFailure(reason, context);
  const prices = context.options.filter(option => option.kind === 'buy-known' && option.knownPriceCents !== undefined && (targetId === undefined || option.targetId === targetId)).map(option => option.knownPriceCents!);
  const memory: RecoveryFailureMemory = { id: failure.id, at: failure.at, action: failure.action, level: failure.level, priority: failure.priority, reason, ...classification, condition: conditionSignature({ action: failure.action, blocker: classification.blocker }, context), repetitions, retryAt: context.at + backoff(classification.retryClass, repetitions, config), ...(targetId === undefined ? {} : { targetId }), ...(failure.sourceGoalId === undefined ? {} : { sourceGoalId: failure.sourceGoalId }), ...(reason === 'INSUFFICIENT_FUNDS' && prices.length > 0 ? { requiredCents: Math.min(...prices) } : {}) };
  const failures = [...actor.failures.filter(item => context.at - item.at <= config.memoryMinutes), memory].slice(-config.maxFailures);
  const objective = failure.sourceGoalId === undefined ? memory : actor.objective ?? latest(actor) ?? memory;
  return { actor: { ...actor, objective, subgoals: failure.sourceGoalId === undefined ? [] : actor.subgoals, failures, recentFailureIds: [...actor.recentFailureIds, failure.id].slice(-config.maxReceipts), updatedAt: context.at, nextAt: context.at, fingerprint: recoveryFingerprint(context) }, stats: { failures: 1, ...(same === undefined ? {} : { repeated: 1 }) }, changed: true };
}
function latest(actor: RecoveryActor): RecoveryFailureMemory | undefined { return actor.failures[actor.failures.length - 1]; }
function changedCondition(previous: RecoveryFingerprint, context: RecoveryContext, memory: RecoveryFailureMemory): boolean {
  const current = recoveryFingerprint(context);
  if (previous.regionId !== current.regionId || previous.knowledge !== current.knowledge) return true;
  if (memory.action === 'eat' && previous.food !== current.food) return true;
  switch (memory.blocker) {
    case 'money': case 'employment': case 'unpaid-work': return previous.cashCents !== current.cashCents || previous.employment !== current.employment;
    case 'route': return previous.route !== current.route;
    case 'safety': return previous.environment !== current.environment;
    default: return false;
  }
}
/** Waking reconsideration does not assert that a physical prerequisite became true. */
export function reactivateRecovery(actor: RecoveryActor, context: RecoveryContext, settings: RecoverySettings = DEFAULT_RECOVERY_SETTINGS): RecoveryResult {
  const memory = latest(actor);
  const root = actor.objective ?? memory;
  if (!settings.enabled || root === undefined || context.actorId !== actor.actorId || context.at < actor.updatedAt || !changedCondition(actor.fingerprint, context, root) && (memory === undefined || !changedCondition(actor.fingerprint, context, memory))) return { actor, stats: {}, changed: false };
  return { actor: { ...actor, nextAt: context.at, updatedAt: context.at, fingerprint: recoveryFingerprint(context) }, stats: { reactivated: 1 }, changed: true };
}
/** Backoff expiry permits reconsideration, not repetition of a known impossible purchase. */
export function mayRetryRecoveryAction(actor: RecoveryActor, context: RecoveryContext, action?: RecoveryActionKind, targetId?: string): boolean {
  const matches = (item: RecoveryFailureMemory) => (action === undefined || item.action === action) && (targetId === undefined || item.targetId === undefined || item.targetId === targetId || item.reason === 'INSUFFICIENT_FUNDS');
  const memory = [...actor.failures].reverse().find(matches) ?? (actor.objective && matches(actor.objective) ? actor.objective : undefined);
  if (memory === undefined) return true;
  if (context.at < actor.updatedAt) return false;
  if (memory.action === 'eat' && context.ownedFood.some(food => food.quantity > 0 && food.nutrition > 0)) return true;
  // An unexplained failure of a funded routine meal does not establish that
  // every food route is impossible. Leave the ordinary timed attempt eligible.
  if (action === 'eat' && targetId === undefined && memory.reason === 'UNKNOWN_FAILURE' && context.cashCents > 0) return true;
  if (memory.reason === 'INSUFFICIENT_FUNDS') {
    const prices = context.options.filter(option => option.kind === 'buy-known' && option.knownPriceCents !== undefined && (targetId === undefined || option.targetId === targetId)).map(option => option.knownPriceCents!);
    const price = prices.length > 0 ? Math.min(...prices) : memory.requiredCents;
    if (price === undefined ? context.cashCents <= 0 : context.cashCents < price) return false;
    return true;
  }
  if (memory.reason === 'EMPLOYMENT_REQUIRED') return context.employment.employed;
  return context.at >= memory.retryAt || failureConditionChanged(actor, context, memory);
}
function compactOption(option: RecoveryOption): RecoveryOption {
  const { requirements: _requirements, ...copy } = option;
  return copy;
}
function optionScore(option: RecoveryOption, context: RecoveryContext, failedTarget?: string): number {
  const caution = Math.max(0, Math.min(1, 1 - context.personality.courage / 100));
  return option.estimatedMinutes + option.risk * (1 + caution) + (1 - option.confidence) * 60 + (failedTarget !== undefined && option.targetId === failedTarget ? 20 : 0);
}
interface RouteSearch { first: RecoveryOption; minutes: number }
interface SearchMetrics { nodes: number; depth: number; cycles: number; budget: boolean }
function searchOptions(context: RecoveryContext, config: RecoverySettings, failedTarget?: string): { candidates: { option: RecoveryOption; result: RouteSearch }[]; metrics: SearchMetrics } {
  const metrics: SearchMetrics = { nodes: 0, depth: 0, cycles: 0, budget: false };
  const options = [...context.options].sort((a, b) => optionScore(a, context, failedTarget) - optionScore(b, context, failedTarget) || compareId(a.id, b.id)).slice(0, config.maxOptions);
  const byId = new Map(options.map(option => [option.id, option]));
  function visit(option: RecoveryOption, path: Set<string>, depth: number, spent: number): RouteSearch | undefined {
    if (path.has(option.id)) { metrics.cycles += 1; return undefined; }
    if (depth > config.maxDepth || metrics.nodes >= config.maxNodes || spent + option.estimatedMinutes > config.maxLogicalMinutes) { metrics.budget = true; return undefined; }
    metrics.nodes += 1; metrics.depth = Math.max(metrics.depth, depth);
    if (!Number.isFinite(option.estimatedMinutes) || option.estimatedMinutes < 0 || option.observedAt > context.at || (option.requirements?.length ?? 0) > 8) return undefined;
    if (option.kind === 'consume-owned' && !context.ownedFood.some(food => food.quantity > 0 && food.nutrition > 0 && (option.goodId === undefined || food.goodId === option.goodId))) return undefined;
    if (option.kind === 'buy-known' && (option.knownPriceCents === undefined || option.knownPriceCents > context.cashCents)) return undefined;
    if (option.kind === 'seek-known-job' && context.employment.employed) return undefined;
    if (option.kind === 'wait-payment' && (!context.employment.employed || context.employment.expectedPaymentAt === undefined)) return undefined;
    const nextPath = new Set(path); nextPath.add(option.id);
    let first = option, minutes = option.estimatedMinutes;
    for (const requirement of (option.requirements ?? []).slice(0, 8)) {
      if (requirement.satisfied) continue;
      let alternative: RouteSearch | undefined;
      for (const id of (requirement.alternatives ?? []).slice(0, 8)) {
        const candidate = byId.get(id); if (candidate === undefined) continue;
        const result = visit(candidate, nextPath, depth + 1, spent + minutes);
        if (result !== undefined && (alternative === undefined || result.minutes < alternative.minutes)) alternative = result;
      }
      if (alternative === undefined) return undefined;
      if (first === option) first = alternative.first;
      minutes += alternative.minutes;
    }
    if (spent + minutes > config.maxLogicalMinutes) { metrics.budget = true; return undefined; }
    return { first, minutes };
  }
  const candidates: { option: RecoveryOption; result: RouteSearch }[] = [];
  for (const option of options) { const result = visit(option, new Set(), 1, 0); if (result !== undefined) candidates.push({ option, result }); }
  return { candidates, metrics };
}
function purpose(action: RecoveryActionKind): RecoverySubgoal['purpose'] { return action === 'eat' ? 'food' : action === 'income' ? 'income' : action === 'travel' ? 'travel' : action === 'rest' ? 'rest' : 'safety'; }
function permittedRoute(action: RecoveryActionKind, kind: RecoveryOption['kind']): boolean {
  if (action === 'eat') return kind === 'consume-owned' || kind === 'buy-known';
  if (action === 'income') return kind === 'seek-known-job' || kind === 'wait-payment';
  if (action === 'rest') return kind === 'rest';
  if (action === 'shelter') return kind === 'wait-safe' || kind === 'rest';
  return kind === 'wait-route';
}
export function planRecovery(actor: RecoveryActor, context: RecoveryContext, settings: RecoverySettings = DEFAULT_RECOVERY_SETTINGS): RecoveryResult {
  if (!settings.enabled || actor.actorId !== context.actorId || context.at < actor.updatedAt || context.at < actor.nextAt) return { actor, stats: {}, changed: false };
  const memory = actor.objective ?? latest(actor); if (memory === undefined) return { actor, stats: {}, changed: false };
  const config = settingsWithBounds(settings);
  // Recent observed child failures constrain the corresponding known route.
  // A denied job cannot be retried every planning pass, while other targets
  // remain available and the vital parent objective is retained.
  const eligibleOptions = context.options.filter(option => !actor.failures.some(failed => {
    if (!failed.targetId || option.targetId !== failed.targetId || context.at >= failed.retryAt || failureConditionChanged(actor, context, failed)) return false;
    if (failed.action === 'income') return option.kind === 'seek-known-job';
    if (failed.action === 'travel') return option.kind === 'seek-known-job' || option.kind === 'buy-known' || option.kind === 'rest';
    if (failed.action === 'eat' && (failed.reason === 'ITEM_UNAVAILABLE' || failed.reason === 'SHOP_CLOSED' || failed.reason === 'TARGET_UNAVAILABLE' || failed.reason === 'RESOURCE_RESERVED')) return option.kind === 'buy-known';
    return false;
  }));
  const { candidates, metrics } = searchOptions({ ...context, options: eligibleOptions }, config, memory.targetId);
  const urgentBudget = memory.priority === 'CRITICAL' ? config.immediateMinutes : Math.min(config.maxLogicalMinutes, config.immediateMinutes * 2);
  const immediate = candidates.filter(candidate => permittedRoute(memory.action, candidate.option.kind) && permittedRoute(memory.action, candidate.result.first.kind) && candidate.result.minutes <= urgentBudget).sort((a, b) => optionScore(a.result.first, context, memory.targetId) - optionScore(b.result.first, context, memory.targetId) || compareId(a.option.id, b.option.id))[0];
  const financialBlocker = memory.blocker === 'money' || memory.blocker === 'employment' || memory.blocker === 'unpaid-work' || context.cashCents === 0 && !context.ownedFood.some(food => food.quantity > 0 && food.nutrition > 0) && context.options.some(option => option.kind === 'buy-known' && (option.knownPriceCents ?? 0) > 0);
  const knownPayment = memory.action === 'eat' && financialBlocker && context.employment.employed && candidates.some(candidate => candidate.option.kind === 'wait-payment' && candidate.result.first.kind === 'wait-payment');
  const fallback = candidates.find(candidate => {
    const kind = candidate.option.kind;
    if (knownPayment) return false;
    if (kind === 'rest' && memory.action !== 'rest' && memory.action !== 'shelter' && context.needs.energy >= 25) return false;
    if (kind === 'wait-route' && memory.action !== 'travel' && memory.blocker !== 'route') return false;
    if (kind === 'wait-safe' && memory.action !== 'shelter' && memory.blocker !== 'safety') return false;
    return ['wait-provider', 'wait-route', 'wait-safe', 'rest', 'wait'].includes(kind) && candidate.result.first.id === candidate.option.id && candidate.result.minutes <= urgentBudget;
  });
  const route = immediate?.result.first ?? fallback?.result.first;
  const retryAt = context.at + backoff(memory.retryClass, memory.repetitions, config);
  const subgoals: RecoverySubgoal[] = [{ id: `${memory.id}:immediate`, horizon: 'immediate', purpose: purpose(memory.action), status: immediate !== undefined ? 'ready' : route !== undefined ? 'waiting' : 'blocked', ...(route === undefined ? {} : { route: compactOption(route) }), reason: immediate !== undefined ? 'known-feasible-route' : route !== undefined ? 'no-immediate-solution-wait' : 'no-known-feasible-immediate-route', createdAt: context.at, updatedAt: context.at, retryAt, ...(memory.sourceGoalId === undefined ? {} : { sourceGoalId: memory.sourceGoalId }) }];
  if (memory.action === 'eat' && financialBlocker) {
    const income = candidates.find(candidate => candidate.option.kind === (context.employment.employed ? 'wait-payment' : 'seek-known-job') && candidate.result.first.kind === candidate.option.kind);
    subgoals.push({ id: `${memory.id}:income`, horizon: 'medium', purpose: 'income', status: income === undefined ? 'blocked' : income.option.kind === 'wait-payment' ? 'waiting' : 'ready', ...(income === undefined ? {} : { route: compactOption(income.result.first) }), reason: context.employment.employed ? (context.employment.unpaidWagesCents ?? 0) > 0 ? 'earned-wages-unpaid' : 'await-known-payment' : 'employment-required-for-income', createdAt: context.at, updatedAt: context.at, retryAt, ...(memory.sourceGoalId === undefined ? {} : { sourceGoalId: memory.sourceGoalId }) });
  }
  const outcome = immediate !== undefined ? 'ready' : route !== undefined ? 'waiting' : metrics.budget ? 'budget' : 'blocked';
  return { actor: { ...actor, subgoals: subgoals.slice(0, config.maxSubgoals), updatedAt: context.at, nextAt: retryAt, fingerprint: recoveryFingerprint(context), updates: actor.updates + 1, lastDecision: { at: context.at, failureId: memory.id, outcome, ...(route === undefined ? {} : { routeId: route.id }), reason: subgoals[0]!.reason, nodes: metrics.nodes, depth: metrics.depth, cycles: metrics.cycles } }, stats: { plans: 1, nodes: metrics.nodes, cycles: metrics.cycles, ...(immediate === undefined ? { blocked: 1 } : { ready: 1 }), ...(metrics.budget ? { budgetStops: 1 } : {}) }, changed: true };
}
