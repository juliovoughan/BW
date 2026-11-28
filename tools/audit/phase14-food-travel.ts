import {
  actionTerminal, freshFoodQuantity, nextFoodExpiry, pantryInventoryId,
  type ActionIntent, type ActionQueue, type ActionRequest, type Citizen, type CommandProposal,
  type PersonJourney, type Resolution, type WorldCommand,
} from '@blackwater/core';
import type { Simulation } from '@blackwater/simulation';
import { KnowledgeView } from '../../packages/simulation/src/actions/knowledge';

type Fields = Record<string, unknown>;
type AnyMethod = (this: unknown, ...args: unknown[]) => unknown;
type Provenance = 'ACTUAL_ARGUMENT' | 'ACTUAL_RETURN' | 'ACCEPTED_COMMAND' | 'CANONICAL_PHYSICAL_EVENT' | 'READONLY_DERIVED' | 'UNAVAILABLE';
interface Scope { operationId: string; actorId: string; intentId?: string; parentIntentId?: string; marketId?: string; stage: string; purchases: number; quoteQuantity?: number; quoteGoodId?: string; suspensionReason?: string; finishedWithoutPurchase?: boolean }
interface Leg { id: string; sequence: number; actorId: string; purpose: string; intentId: string | null; parentIntentId: string | null; intentSource: string | null; priorityTier: number | null; parentSource: string | null; parentType: string | null; carryIn: boolean }
const delta = (current: Readonly<Record<string, number>>, previous: Readonly<Record<string, number>>) =>
  Object.fromEntries(Object.entries(current).map(([key, value]) => [key, value - (previous[key] ?? 0)]));
const obj = (value: unknown): Fields | undefined => value && typeof value === 'object' ? value as Fields : undefined;
const actor = (value: unknown): Citizen | undefined => { const item = obj(value); return typeof item?.id === 'string' && item.needs ? value as Citizen : undefined; };
const intentInfo = (intent: ActionIntent | ActionRequest | undefined) => intent ? {
  ...('id' in intent ? { intentId: intent.id, state: intent.state, attempts: intent.attempts } : {}),
  type: intent.type, source: intent.source, targetId: intent.targetId ?? null, parentIntentId: intent.parentIntentId ?? null,
  dependsOn: [...(intent.dependsOn ?? [])], priorityTier: intent.priorityTier, utilityScore: intent.utilityScore,
  goodId: intent.goodId ?? null, requestedQuantity: intent.quantity ?? null, earliestStart: intent.earliestStart ?? null,
  deadline: intent.deadline ?? null, expectedDuration: intent.expectedDuration ?? null,
} : null;

/** Instance-local, observational wrappers. All gameplay methods run exactly once.
 * No forecasts, budgets, routes or quotes are recomputed by this tool.
 */
export function attachPhase14FoodTravel(sim: Simulation, emit: (channel: string, row: object) => void, detailedActors: ReadonlySet<string>) {
  const { world } = sim, disposers: (() => void)[] = [], scopes: Scope[] = [];
  const counts: Record<string, number> = {}, hookCoverage: Record<string, boolean> = {}, faults: Fields[] = [];
  const activeLegs = new Map<string, Leg>(), physicalSequence = new Map<string, number>();
  let sequence = 0, prior: Record<string, number> = {}, disposed = false;
  const increment = (key: string, amount = 1) => { counts[key] = (counts[key] ?? 0) + amount; };
  const captureFault = (where: string, error: unknown) => {
    increment('observerFaults'); if (faults.length < 8) faults.push({ at: world.time, where, message: error instanceof Error ? error.message : String(error) });
  };
  const safe = <T>(where: string, callback: () => T): T | undefined => { try { return callback(); } catch (error) { captureFault(where, error); return undefined; } };
  const row = (channel: string, fields: Fields, provenance: Provenance) => safe(`emit:${channel}`, () => emit(channel, {
    at: world.time, provenance, ...fields,
  }));
  const operationId = (kind: string, actorId: string) => `${kind}:${world.time}:${actorId}:${++sequence}`;
  const currentScope = (actorId: string) => [...scopes].reverse().find(scope => scope.actorId === actorId);
  const popScope = (scope: Scope | undefined) => { if (!scope) return; const at = scopes.lastIndexOf(scope); if (at >= 0) scopes.splice(at, 1); };
  const pushScope = (kind: string, citizen: Citizen, intent?: ActionIntent): Scope => {
    const scope: Scope = { operationId: operationId(kind, citizen.id), actorId: citizen.id, stage: kind,
      ...(intent ? { intentId: intent.id, ...(intent.parentIntentId ? { parentIntentId: intent.parentIntentId } : {}), ...(intent.targetId ? { marketId: intent.targetId } : {}) } : {}), purchases: 0 };
    scopes.push(scope); return scope;
  };
  function patch(target: object | undefined, name: string, callbacks: {
    before?: (args: unknown[]) => unknown; after?: (args: unknown[], result: unknown, token: unknown) => void;
    error?: (args: unknown[], error: unknown, token: unknown) => void;
  }) {
    const method = target && Reflect.get(target, name); hookCoverage[name] = typeof method === 'function';
    if (!target || typeof method !== 'function') return;
    const own = Object.getOwnPropertyDescriptor(target, name), original = method as AnyMethod;
    const wrapped: AnyMethod = function(...args) {
      const token = safe(`before:${name}`, () => callbacks.before?.(args));
      let result: unknown;
      try { result = Reflect.apply(original, this, args); }
      catch (error) { safe(`error:${name}`, () => callbacks.error?.(args, error, token)); throw error; }
      safe(`after:${name}`, () => callbacks.after?.(args, result, token)); return result;
    };
    Object.defineProperty(target, name, { configurable: true, enumerable: own?.enumerable ?? false, writable: true, value: wrapped });
    disposers.push(() => {
      // The runner disposes ARP first, then this observer. Do not erase another
      // still-installed wrapper if a caller violates that order.
      if (Reflect.get(target, name) !== wrapped) { captureFault(`restore:${name}`, Error('Non-LIFO observer disposal')); return; }
      if (own) Object.defineProperty(target, name, own); else Reflect.deleteProperty(target, name);
    });
  }
  function privateFood(citizen: Citizen) {
    const pantryId = pantryInventoryId(citizen.id, citizen.homeId);
    const holdings = (ownerId: string) => Object.entries(world.life?.inventories[ownerId] ?? {}).filter(([id]) => (world.life?.goods[id]?.nutrition ?? 0) >= 10)
      .map(([goodId, units]) => ({ goodId, units, freshUnits: freshFoodQuantity(world, ownerId, goodId), firstExpiryAt: nextFoodExpiry(world, ownerId, goodId) ?? null }));
    return { carried: holdings(citizen.id), pantry: holdings(pantryId), pantryId };
  }
  function planningEvidence(citizen: Citizen, marketId?: string) {
    const actor = world.society?.actors[citizen.id], view = new KnowledgeView(world, citizen);
    const market = marketId ? world.life?.markets[marketId] : undefined;
    const marketReports = marketId && actor ? Object.values(actor.knowledge).filter(known => {
      const claim = known.receivedClaim;
      return claim.type === 'incident' && (claim.label.startsWith(`market-restocked:${marketId}:`)
        || claim.label.startsWith(`market-stockout:${marketId}:`));
    }).map(known => ({
      factId: known.factId, learnedAt: known.learnedAt, certainty: known.certainty, receivedClaim: known.receivedClaim,
      belief: actor.beliefs[known.factId] ?? null, source: known.source,
    })) : [];
    return {
      provenance: 'READONLY_DERIVED',
      knownMarket: marketId ? view.knowsMarket(marketId) : null,
      knownHours: marketId ? view.marketHours(marketId) ?? null : null,
      locallyObservedOffers: marketId && market ? Object.keys(market.prices).flatMap(goodId => {
        const observation = view.marketOffer(marketId, goodId);
        return observation ? [{ goodId, observation }] : [];
      }) : [],
      receivedMarketReports: marketReports,
      plannedPurchases: citizen.actionQueue?.intents.filter(intent => intent.type === 'buy-food' && !actionTerminal(intent))
        .map(intent => ({ intentId: intent.id, state: intent.state, quantity: intent.quantity ?? null })) ?? [],
    };
  }
  function checkoutEvidence(citizen: Citizen, marketId: string | undefined) {
    const market = marketId && world.life?.markets[marketId], building = marketId && world.buildings[marketId];
    return { evidenceProvenance: 'READONLY_DERIVED', position: { ...citizen.position }, privateCashCents: world.accounts[citizen.accountId]?.balanceCents ?? null,
      ownedFood: privateFood(citizen), planningEvidence: planningEvidence(citizen, marketId), marketId: marketId ?? null,
      distanceMetres: building ? citizen.position.regionId === building.position.regionId ? Math.hypot(citizen.position.x - building.position.x, citizen.position.y - building.position.y) : null : null,
      market: market && building ? { position: { ...building.position }, opensAt: market.opensAt, closesAt: market.closesAt,
        businessStatus: world.economics?.businesses[building.id]?.status ?? null,
        goods: Object.entries(market.prices).filter(([id]) => (world.life?.goods[id]?.nutrition ?? 0) >= 10).map(([goodId, priceCents]) => ({
          goodId, priceCents, physicalUnits: world.life?.inventories[building.id]?.[goodId] ?? 0,
          freshUnits: freshFoodQuantity(world, building.id, goodId), firstExpiryAt: nextFoodExpiry(world, building.id, goodId) ?? null,
        })) } : null };
  }
  const queueIntent = (queue: ActionQueue | null | undefined, id?: string, type?: string) => id ? queue?.intents.find(x => x.id === id) : queue?.intents.find(x => x.state === 'active' && (!type || x.type === type));
  function legInfo(journey: PersonJourney, commands: readonly WorldCommand[] = [], carryIn = false): Leg {
    const queued = commands.find((command): command is Extract<WorldCommand, { type: 'action.queue' }> => command.type === 'action.queue' && command.actorId === journey.actorId)?.queue;
    const queue = queued ?? world.citizens[journey.actorId]?.actionQueue;
    const travel = queueIntent(queue, undefined, 'travel'), parent = queueIntent(queue, travel?.parentIntentId);
    return { id: journey.id, sequence: journey.sequence, actorId: journey.actorId, purpose: journey.purpose,
      intentId: travel?.id ?? null, parentIntentId: travel?.parentIntentId ?? null, intentSource: travel?.source ?? null, priorityTier: travel?.priorityTier ?? null, parentSource: parent?.source ?? null, parentType: parent?.type ?? null, carryIn };
  }
  for (const journey of Object.values(world.mobility?.journeys ?? {})) {
    if (journey.status === 'in-transit') activeLegs.set(journey.actorId, legInfo(journey, [], true));
    if (journey.progressMeters > 0) physicalSequence.set(journey.actorId, journey.sequence);
  }

  // PNS returned provisioning arguments, without inventing a quantity that is
  // intentionally left open until point-of-sale execution.
  patch(sim.population, 'prepareActions', {
    before(args) {
      increment('pnsPreparationCalls'); const citizen = actor(args[0]);
      if (!citizen || !detailedActors.has(citizen.id)) return undefined;
      const provision = obj(args[2]), context = obj(args[3]);
      return { operationId: operationId('pns', citizen.id), actorId: citizen.id, brain: citizen.brain, regionId: citizen.position.regionId,
        projectedActorNeeds: { ...citizen.needs }, intention: args[1],
        provision: provision ? { kind: provision.kind, targetId: provision.targetId ?? null, immediate: provision.immediate ?? null,
          earliestStart: provision.earliestStart ?? null, quotedQuantity: provision.quantity ?? null, forecast: provision.forecast ?? null } : null,
        context: context ? { isWorkTime: context.isWorkTime, isNight: context.isNight, storm: context.storm, shelteredAtHome: context.shelteredAtHome ?? null } : null,
        ownedFoodEvidence: privateFood(citizen), planningEvidence: planningEvidence(citizen, typeof provision?.targetId === 'string' ? provision.targetId : undefined),
        internalForecastInputs: null,
        quantityStatus: provision && provision.quantity === undefined ? 'NOT_QUOTED_AT_PNS' : 'ACTUAL_PROVISION_RESULT' };
    },
    after(_args, result, token) { if (token) row('food-pns', { ...token as Fields, requests: (result as ActionRequest[]).map(intentInfo) }, 'ACTUAL_ARGUMENT'); },
  });
  if (sim.actions) {
    patch(sim.actions, 'requestMany', {
      before(args) { increment('actionRequestBatches'); return detailedActors.has(String(args[0])) ? { actorId: String(args[0]), requests: (args[1] as ActionRequest[]).map(intentInfo) } : undefined; },
      after(_args, result, token) { if (token) row('food-pns', { ...token as Fields, stage: 'request-admission', outcomes: result }, 'ACTUAL_RETURN'); },
    });
    patch(sim.actions, 'buy', {
      before(args) {
        increment('checkoutCalls'); const citizen = actor(args[0]), intent = args[2] as ActionIntent;
        if (!citizen) return undefined;
        const scope = pushScope('checkout', citizen, intent);
        if (detailedActors.has(citizen.id)) row('food-checkout', { ...scope, stage: 'before', intent: intentInfo(intent),
          evidence: checkoutEvidence(citizen, intent.targetId), forecastRevalidationPolicy: world.simulationConfig?.workload === 'phase13' && intent.source === 'pns',
          fpsInternalOffers: null, unavailableReason: 'Internal pure-function locals are not exposed by these method hooks.' }, 'ACTUAL_ARGUMENT');
        return scope;
      },
      after(args, _result, token) {
        const scope = token as Scope | undefined, citizen = actor(args[0]);
        if (scope && citizen && detailedActors.has(citizen.id)) row('food-checkout', { ...scope, stage: 'after', acceptedPurchasesDuringCall: scope.purchases,
          resultingIntent: intentInfo(queueIntent(world.citizens[citizen.id]?.actionQueue, scope.intentId)), cashAfterCents: world.accounts[citizen.accountId]?.balanceCents ?? null }, 'ACTUAL_RETURN');
        if (scope) row('food-checkout-summary', { actorId: scope.actorId, intentId: scope.intentId ?? null, operationId: scope.operationId, marketId: scope.marketId ?? null, quotedQuantity: scope.quoteQuantity ?? null, quotedGoodId: scope.quoteGoodId ?? null, acceptedPurchases: scope.purchases, suspensionReason: scope.suspensionReason ?? null, finishedWithoutPurchase: scope.finishedWithoutPurchase ?? false }, 'ACTUAL_RETURN');
        popScope(scope);
      },
      error(_args, error, token) { const scope = token as Scope | undefined; if (scope) row('food-checkout', { ...scope, stage: 'original-exception', error: error instanceof Error ? error.message : String(error) }, 'ACTUAL_RETURN'); popScope(scope); },
    });
    patch(sim.actions, 'finish', {
      before(args) {
        const id = String(args[0]), intent = args[2] as ActionIntent, commands = (args[3] as WorldCommand[] | undefined) ?? [];
        if (intent.type !== 'buy-food') return undefined;
        increment('checkoutFinishCalls');
        const purchase = commands.filter((c): c is Extract<WorldCommand, { type: 'economic.purchase' }> => c.type === 'economic.purchase');
        const household = commands.find(c => c.type === 'citizen.update' && c.citizenId === id);
        const scope = currentScope(id); if (scope) { if (purchase.length === 1) { scope.quoteQuantity = purchase[0]!.quantity; scope.quoteGoodId = purchase[0]!.goodId; } scope.finishedWithoutPurchase = purchase.length === 0; }
        const token = { actorId: id, intentId: intent.id, operationId: currentScope(id)?.operationId ?? null,
          quotedPurchases: purchase.map(c => ({ marketId: c.businessId, goodId: c.goodId, quantity: c.quantity, sequence: c.sequence })),
          householdResult: household?.type === 'citizen.update' ? household.patch.householdFood ?? null : null,
          reasonForCompletionWithoutPurchase: null };
        if (detailedActors.has(id)) row('food-checkout', { ...token, stage: 'quote-before-resolution', quoteCommandTypes: commands.map(c => c.type) }, 'ACTUAL_ARGUMENT');
        return token;
      },
      after(_args, result, token) { if (token && detailedActors.has((token as Fields).actorId as string)) row('food-checkout', { ...token as Fields, stage: 'finish-committed', accepted: result }, 'ACTUAL_RETURN'); },
    });
    patch(sim.actions, 'suspend', {
      before(args) {
        const citizen = actor(args[0]), intent = args[2] as ActionIntent;
        if (!citizen || intent.type !== 'buy-food') return undefined;
        increment(`checkoutSuspension:${String(args[3])}`); const scope = currentScope(citizen.id); if (scope) scope.suspensionReason = String(args[3]);
        return { actorId: citizen.id, intentId: intent.id, operationId: currentScope(citizen.id)?.operationId ?? null,
          parentIntentId: intent.parentIntentId ?? null, reason: args[3], retryAt: args[4] ?? null, requiredCents: args[5] ?? null };
      },
      after(_args, result, token) { if (token && detailedActors.has((token as Fields).actorId as string)) row('food-checkout', { ...token as Fields, stage: 'suspension-resolution', accepted: result }, 'ACTUAL_RETURN'); },
    });
    patch(sim.actions, 'startJourney', {
      before(args) {
        increment('quotedJourneyPlans'); const id = String(args[0]), intent = args[2] as ActionIntent, plan = obj(args[3]), journey = plan?.journey as PersonJourney | undefined;
        if (!detailedActors.has(id)) return undefined;
        return { actorId: id, ...intentInfo(intent), journeyId: journey?.id ?? null, planOk: plan?.ok,
          plannedDurationMinutes: plan?.durationMinutes ?? null, quotedRoute: journey ? { origin: { ...journey.origin }, destination: { ...journey.destination },
            purpose: journey.purpose, destinationId: journey.destinationId ?? null, eta: journey.eta, metres: journey.route.distanceMeters,
            minutes: journey.route.durationMinutes, linkIds: [...journey.route.linkIds], foodStop: journey.foodStop ? { ...journey.foodStop } : null } : null };
      },
      after(_args, result, token) { if (token) row('travel', { ...token as Fields, stage: 'quoted-leg-resolution', accepted: result }, 'ACTUAL_RETURN'); },
    });
  }
  const budget = Reflect.get(sim, 'householdBudget') as object | undefined;
  patch(budget, 'plan', {
    before(args) {
      increment('budgetPlanCalls'); const citizen = actor(args[0]);
      return citizen && detailedActors.has(citizen.id) ? { actorId: citizen.id, operationId: currentScope(citizen.id)?.operationId ?? operationId('budget', citizen.id),
        intentId: currentScope(citizen.id)?.intentId ?? null, marketId: currentScope(citizen.id)?.marketId ?? null,
        actualInput: { ...args[1] as Fields }, actorHungerAtCall: citizen.needs.hunger, cashAtCallCents: world.accounts[citizen.accountId]?.balanceCents ?? null } : undefined;
    },
    after(_args, result, token) { if (token) row('food-budget', { ...token as Fields, actualBudgetResult: result }, 'ACTUAL_RETURN'); },
  });

  // Direct accepted proposal objects are an independent admission source. A
  // quoted/attempted route never increments the accepted or physical count.
  patch(sim.resolver, 'resolve', {
    before(args) {
      const all = args[0] as readonly CommandProposal[], cursor = world.transactions.length;
      const proposals = all.filter(proposal => proposal.commands.some(command => command.type.startsWith('mobility.') || command.type === 'economic.purchase' || command.type === 'economic.consume' || command.type === 'economic.payroll' || command.type === 'money.transfer' && command.reason.startsWith('Wage:')));
      if (!proposals.length) return undefined;
      const captured = proposals.map(proposal => ({ proposal, moneyBefore: new Map<string, number>(), hungerBefore: new Map<string, number>(), priorJourneys: new Map<string, PersonJourney>() }));
      for (const entry of captured) for (const command of entry.proposal.commands) {
        if (command.type === 'economic.consume') entry.hungerBefore.set(command.actorId, world.citizens[command.actorId]?.needs.hunger ?? world.player.needs.hunger);
        if (command.type === 'economic.purchase') entry.moneyBefore.set(command.actorId, world.accounts[world.citizens[command.actorId]?.accountId ?? world.player.accountId]?.balanceCents ?? 0);
        const id = command.type === 'mobility.progress' || command.type === 'mobility.cancel' ? command.actorId
          : (command.type === 'mobility.arrive' || command.type === 'mobility.delay') && command.kind === 'person' ? command.id : undefined;
        if (id && world.mobility?.journeys[id]) entry.priorJourneys.set(id, world.mobility.journeys[id]!);
        if (command.type === 'mobility.travel') increment('journeyAdmissionProposals');
      }
      return { captured, cursor };
    },
    after(_args, returned, token) {
      const record = token as { captured: { proposal: CommandProposal; moneyBefore: Map<string, number>; hungerBefore: Map<string, number>; priorJourneys: Map<string, PersonJourney> }[]; cursor: number } | undefined;
      if (!record) return;
      const resolution = returned as Resolution, accepted = new Set(resolution.accepted);
      const transactions = world.transactions.slice(record.cursor);
      for (const entry of record.captured) {
        const { proposal } = entry, ok = accepted.has(proposal.id);
        for (const command of proposal.commands) {
          if (command.type === 'economic.purchase') {
            increment(ok ? 'purchasesAccepted' : 'purchasesRejected');
            if (!ok) continue;
            increment('unitsPurchased', command.quantity); const scope = currentScope(command.actorId); if (scope) scope.purchases++;
            const receipts = transactions.filter(tx => world.accounts[tx.from]?.ownerId === command.actorId && tx.reason === `Purchase: ${command.goodId} ×${command.quantity} from ${command.businessId}`);
            row('food-purchase', { actorId: command.actorId, intentId: scope?.intentId ?? null, parentIntentId: scope?.parentIntentId ?? null,
              operationId: scope?.operationId ?? null, source: proposal.source, proposalId: proposal.id, marketId: command.businessId,
              goodId: command.goodId, quantity: command.quantity, moneyBeforeCents: entry.moneyBefore.get(command.actorId) ?? null,
              moneyAfterCents: world.accounts[world.citizens[command.actorId]?.accountId ?? world.player.accountId]?.balanceCents ?? null,
              receipts: receipts.map(tx => ({ id: tx.id, at: tx.at, cents: tx.amountCents, from: tx.from, to: tx.to })),
              actualCostCents: receipts.length === 1 ? receipts[0]!.amountCents : null, receiptMatchStatus: receipts.length === 1 ? 'UNIQUE' : receipts.length ? 'AMBIGUOUS' : 'UNAVAILABLE' }, 'ACCEPTED_COMMAND');
          } else if (ok && command.type === 'economic.consume' && (world.life?.goods[command.goodId]?.nutrition ?? 0) >= 10) {
            increment('foodConsumptionCommands'); increment('foodUnitsConsumed', command.quantity);
            const queued = proposal.commands.find((c): c is Extract<WorldCommand, { type: 'action.queue' }> => c.type === 'action.queue' && c.actorId === command.actorId)?.queue;
            const options = queued?.intents.filter(x => x.type === 'eat' && (x.state === 'active' || x.finishedAt === world.time)) ?? [];
            const effect = options.length === 1 ? options[0] : undefined;
            row('food-consume', { actorId: command.actorId, intentId: effect?.id ?? null, intentSource: effect?.source ?? null, parentIntentId: effect?.parentIntentId ?? null,
              proposalId: proposal.id, source: proposal.source, goodId: command.goodId, quantity: command.quantity, pantry: command.pantry ?? false,
              hungerBeforeStored: entry.hungerBefore.get(command.actorId) ?? null, hungerAfterStored: world.citizens[command.actorId]?.needs.hunger ?? world.player.needs.hunger }, 'ACCEPTED_COMMAND');
          } else if (ok && (command.type === 'economic.payroll' || command.type === 'money.transfer' && command.reason.startsWith('Wage:'))) {
            increment('workPaymentCommands');
            const id = command.type === 'economic.payroll' ? command.actorId : world.accounts[command.to]?.ownerId;
            const receipts = transactions.filter(tx => tx.reason.startsWith(`Wage: ${id} `));
            row('food-work', { actorId: id ?? null, proposalId: proposal.id, source: proposal.source,
              kind: command.type, businessId: command.type === 'economic.payroll' ? command.businessId : world.accounts[command.from]?.ownerId ?? null,
              from: command.type === 'economic.payroll' ? command.from : null, to: command.type === 'economic.payroll' ? command.to : null,
              requestedWorkedMinutes: command.type === 'economic.payroll' ? command.workedMinutes : null,
              paidCents: command.type === 'money.transfer' ? command.amountCents : receipts.length === 1 ? receipts[0]!.amountCents : null,
              receipts: receipts.map(tx => ({ id: tx.id, at: tx.at, cents: tx.amountCents })) }, 'ACCEPTED_COMMAND');
          } else if (command.type === 'mobility.travel') {
            increment(ok ? 'legsAccepted' : 'legsRejected');
            if (!ok) continue;
            const j = command.journey, info = legInfo(j, proposal.commands); activeLegs.set(j.actorId, info);
            row('travel', { stage: 'accepted-leg', actorId: j.actorId, journeyId: j.id, sequence: j.sequence,
              intentId: info.intentId, parentIntentId: info.parentIntentId, intentSource: info.intentSource, priorityTier: info.priorityTier, parentSource: info.parentSource, parentType: info.parentType, source: proposal.source, proposalId: proposal.id,
              purpose: j.purpose, targetId: j.destinationId ?? null, origin: { ...j.origin }, destination: { ...j.destination },
              plannedMetres: j.route.distanceMeters, plannedMinutes: j.route.durationMinutes, eta: j.eta, resumeAt: j.resumeAt,
              consolidated: !!j.foodStop, foodStop: j.foodStop ? { ...j.foodStop } : null, carryIn: false }, 'ACCEPTED_COMMAND');
          } else if (ok && (command.type === 'mobility.cancel' || command.type === 'mobility.progress' || command.type === 'mobility.arrive' && command.kind === 'person' || command.type === 'mobility.delay' && command.kind === 'person')) {
            const id = command.type === 'mobility.cancel' || command.type === 'mobility.progress' ? command.actorId : command.id;
            const old = entry.priorJourneys.get(id), info = activeLegs.get(id), j = world.mobility?.journeys[id];
            if (command.type === 'mobility.progress') { increment('progressCommandsAccepted'); continue; }
            const stage = command.type === 'mobility.cancel' ? 'cancelled' : command.type === 'mobility.delay' ? 'delayed' : 'arrived';
            increment(`legs:${stage}`);
            row('travel', { stage, actorId: id, journeyId: old?.id ?? info?.id ?? null, sequence: old?.sequence ?? null,
              intentId: info?.intentId ?? null, parentIntentId: info?.parentIntentId ?? null, intentSource: info?.intentSource ?? null, priorityTier: info?.priorityTier ?? null, parentSource: info?.parentSource ?? null, parentType: info?.parentType ?? null, purpose: old?.purpose ?? info?.purpose ?? null,
              carryIn: info?.carryIn ?? null, atAdmission: old?.startedAt ?? null, etaBefore: old?.eta ?? null,
              etaAfter: j?.eta ?? null, resumeAtAfter: j?.resumeAt ?? null, progressMetres: j?.progressMeters ?? null,
              position: world.citizens[id] ? { ...world.citizens[id]!.position } : null }, 'ACCEPTED_COMMAND');
            if (stage !== 'delayed' && old && info?.sequence === old.sequence) activeLegs.delete(id);
          }
        }
      }
    },
  });
  const offMovement = sim.bus.on('entity.moved', event => safe('physical-movement', () => {
    const j = world.mobility?.journeys[event.actorId];
    if (!j || j.lastProgressAt !== event.at || j.progressMeters <= 0) return;
    const positiveCoordinates = event.from.x !== event.to.x || event.from.y !== event.to.y || event.from.regionId !== event.to.regionId;
    const info = activeLegs.get(event.actorId), first = j.sequence > (physicalSequence.get(event.actorId) ?? 0);
    if (first) { physicalSequence.set(event.actorId, j.sequence); increment('legsFirstPositiveProgress'); if (info?.carryIn) increment('firstProgressFromCarryIn'); }
    if (first || detailedActors.has(event.actorId)) row('travel', { stage: first ? 'first-positive-progress' : 'position-progress', actorId: event.actorId,
      journeyId: j.id, sequence: j.sequence, intentId: info?.intentId ?? null, parentIntentId: info?.parentIntentId ?? null, intentSource: info?.intentSource ?? null, priorityTier: info?.priorityTier ?? null, parentSource: info?.parentSource ?? null, parentType: info?.parentType ?? null,
      carryIn: info?.carryIn ?? null, purpose: j.purpose, startedAt: j.startedAt, eta: j.eta, resumeAt: j.resumeAt,
      progressMetres: j.progressMeters, positiveCoordinates, from: { ...event.from }, to: { ...event.to } }, 'CANONICAL_PHYSICAL_EVENT');
  }));
  disposers.push(offMovement);

  return {
    interval() {
      const current = { ...counts }, counters = delta(current, prior); prior = current;
      return { counters, cumulative: current, hookCoverage: { ...hookCoverage }, activeObservedLegs: activeLegs.size,
        observerFaults: faults.map(fault => ({ ...fault })), detailedActors: detailedActors.size,
        scope: 'Actual PNS method arguments, actual HBP inputs/results, checkout method outcomes and accepted purchase/physical leg effects. Internal FPS/forecast locals not exposed by methods remain unavailable; canonical checkout evidence is labelled derived.' };
    },
    dispose() { if (disposed) return; disposed = true; for (const dispose of disposers.reverse()) safe('dispose', dispose); },
  };
}
