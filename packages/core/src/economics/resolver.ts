import type { Account, Building, Citizen, Player, WorldCommand, WorldState } from '../model';
import type { Market } from '../life-model';
import { invariant } from '../validation';
import { isUrbanResident } from '../demography/selectors';
import { getActorSkillLevel } from '../development';
import type { BusinessState, EconomicCommand, EconomicState } from './model';
import { newBusiness } from './initialize';
import { openingCapitalRequirement, prepareProduction, shiftOverlap } from './production';
import { validateBusiness } from './validation';
import { foodShelfLifeMinutes, type FoodStrategyLabel } from '../food-shelf-life';
import { isInTransit } from '../mobility/routes';
import { isPredictiveFoodWorkload } from '../household-food';

interface Host { world: WorldState; actor(id: string, requireAlive?: boolean): Player | Citizen; citizen(id: string, requireAlive?: boolean): Citizen; building(id: string): Building; account(id: string): Account; apply(command: WorldCommand): void; consumePantry(actorId: string, goodId: string, quantity: number): void; consumeFood(actorId: string, goodId: string, quantity: number): void; inventory?(id: string): Readonly<Record<string, number>> | undefined; isTravelling?(id: string): boolean }
const integer = (n: number) => Number.isSafeInteger(n) && n >= 0;
/** Uses the existing copy-on-write world transaction; no second money/stock ledger is created. */
export class EconomicDraft {
  private next?: EconomicState;
  private readonly touched = new Map<string, BusinessState>();
  private readonly stocks = new Map<string, Record<string, number>>();
  private readonly newMarkets = new Map<string, Market>();
  constructor(private readonly host: Host) {}
  private state(): EconomicState {
    const state = this.host.world.economics; invariant(state, 'Economic extension missing');
    return this.next ??= { ...state, stats: { ...state.stats }, consumedGoods: { ...state.consumedGoods } };
  }
  private business(id: string): BusinessState {
    let b = this.touched.get(id); if (b) return b;
    const original = this.host.world.economics?.businesses[id]; invariant(original, 'Unknown economic business');
    b = { ...original, productionWorkerIds: [...original.productionWorkerIds], wageArrears: { ...original.wageArrears }, payrollThrough: { ...original.payrollThrough }, history: [...original.history], ...(original.project ? { project: { ...original.project } } : {}) };
    this.touched.set(id, b); return b;
  }
  private inventory(id: string): Record<string, number> { let s = this.stocks.get(id); if (!s) { s = { ...this.host.world.life!.inventories[id] }; this.stocks.set(id, s); } return s; }
  private goods(ownerId: string, goodId: string, delta: number, reason: string): void {
    invariant(Number.isSafeInteger(delta) && delta !== 0, 'Invalid economic goods change');
    const stock = this.inventory(ownerId);
    // The life draft may already have moved a purchase into a pantry in this proposal.
    const workload = this.host.world.simulationConfig?.workload;
    const base = isPredictiveFoodWorkload(workload) && this.host.inventory
      ? this.host.inventory(ownerId) : stock;
    const next = (base?.[goodId] ?? 0) + delta; invariant(integer(next), 'Economic stock shortage/overflow');
    stock[goodId] = next; this.host.apply({ type: 'goods.adjust', ownerId, goodId, delta, reason });
  }
  private transferFood(fromId: string, toId: string, goodId: string, quantity: number, priceCents?: number, strategy?: FoodStrategyLabel): void {
    this.host.apply({ type: 'food.transfer', fromId, toId, goodId, quantity, ...(priceCents === undefined ? {} : { priceCents }), ...(strategy === undefined ? {} : { strategy }) });
    this.inventory(fromId)[goodId] = this.host.inventory?.(fromId)?.[goodId] ?? 0;
    this.inventory(toId)[goodId] = this.host.inventory?.(toId)?.[goodId] ?? 0;
  }
  private transfer(from: string, to: string, amountCents: number, reason: string): void { if (amountCents) this.host.apply({ type: 'money.transfer', from, to, amountCents, reason }); }
  private tick(b: BusinessState): void {
    const world = this.host.world, state = this.state(), stock = this.inventory(b.id);
    const elapsed = Math.max(0, Math.min(world.time, b.rateValidUntil) - b.lastProductionAt);
    const credit = b.productionCredit + elapsed * b.rateMilliBatches;
    invariant(Number.isSafeInteger(credit), 'Production work overflow');
    const output = b.productId === 'cracker' ? 4 : 2;
    const batches = Math.max(0, Math.min(Math.floor(credit / 1000), b.inputBudget, stock.flour ?? 0, Math.floor((b.storageCapacity - (stock.bread ?? 0) - (stock.cracker ?? 0)) / output)));
    // Unusable labor time cannot be banked across a resource shortage or closure.
    b.productionCredit = credit % 1000;
    if (batches > 0) {
      this.goods(b.id, 'flour', -batches, 'Time/labor/equipment production input'); this.goods(b.id, b.productId, batches * output, 'Time/labor/equipment production output');
      this.host.apply({ type: 'life.stats', key: 'produced', delta: batches * output });
      const costs = batches * (world.transport?.externalMarket?.prices.flour ?? world.life!.goods.flour!.basePriceCents);
      b.periodInputCostCents += costs; b.totalInputCostCents += costs; b.totalProduced += batches * output;
      if (state.settings.staffMealBenefit) {
        let available = batches * output;
        for (const actorId of b.productionWorkerIds) {
          if (available < 1) break;
          const actor = actorId === world.player.id ? world.player : world.citizens[actorId]!;
          if (!actor || ('alive' in actor && !actor.alive) || !isUrbanResident(world, actorId)) continue;
          if (world.life!.activeActions[actorId]?.kind === 'eat') continue;
          if (actor.needs.hunger < 70 || Object.values(world.life!.goods).some(g => g.nutrition >= 10 && (this.inventory(actor.id)[g.id] ?? 0) > 0)) continue;
          if (world.life!.foodShelfLife) this.transferFood(b.id, actor.id, b.productId, 1);
          else {
            this.goods(b.id, b.productId, -1, 'Staff meal retention benefit from actual production');
            this.goods(actor.id, b.productId, 1, 'Earned staff meal; must still be consumed');
          }
          state.stats.staffMealsProvided++; available--;
        }
      }
    }
    prepareProduction(world, b, stock); state.stats.productionUpdates++;
  }
  private payroll(b: BusinessState, actorId: string, from: number, to: number, rate: number): void {
    const world = this.host.world, contract = world.life!.jobs[actorId];
    invariant(contract?.workplaceId === b.id && contract.wageCentsPerMinute === rate && integer(from) && integer(to) && from <= to && to <= world.time && to - from <= 525600, 'Invalid economic payroll request');
    const person = actorId === world.player.id ? world.player : world.citizens[actorId]!, action = world.life!.activeActions[actorId];
    const routine = actorId !== world.player.id && world.citizens[actorId]?.activity.kind === 'working' ? world.citizens[actorId]!.activity : undefined;
    invariant(person && ((routine && from >= routine.startedAt && to <= routine.until) || (action?.kind === 'work' && from >= action.startedAt && to <= action.endsAt)), 'Payroll requires actual work time');
    const start = Math.max(from, b.payrollThrough[actorId] ?? 0), minutes = shiftOverlap(start, to, contract.startMinute, contract.endMinute);
    const owed = minutes * rate; invariant(integer(owed), 'Wage overflow');
    if (to <= (b.payrollThrough[actorId] ?? 0)) return;
    const building = this.host.building(b.id), actor = this.host.actor(actorId), paid = Math.min(owed, this.host.account(building.accountId).balanceCents);
    this.transfer(building.accountId, actor.accountId, paid, `Wage: ${actorId} ${start}–${to}`);
    if (paid) { this.host.apply({ type: 'life.stats', key: 'wagesCents', delta: paid }); this.host.apply({ type: 'stats.add', key: 'wagesPaidCents', value: paid }); }
    b.wageArrears[actorId] = (b.wageArrears[actorId] ?? 0) + owed - paid; b.payrollThrough[actorId] = to;
    b.periodWageCostCents += owed; b.totalWageCostCents += owed;
  }
  /** System termination settles earned work and prepared resources before releasing the contract. */
  private releaseEmployee(b: BusinessState, actor: Citizen): void {
    const world = this.host.world, now = world.time, contract = world.life!.jobs[actor.id], action = world.life!.activeActions[actor.id];
    if (hasActionFoundation(world.simulationConfig?.workload) && action?.kind !== 'work'
      && actor.activity.kind !== 'working' && !(actor.activity.kind === 'walking' && actor.activity.targetId === b.id)) {
      actor.goals = actor.goals.filter(goal => goal.kind !== 'work');
      this.host.apply({ type: 'job.assign', actorId: actor.id, contract: null });
      return;
    }
    const clamp = (n: number) => Math.round(Math.max(0, Math.min(100, n)) * 1000) / 1000;
    if (action) {
      const object = world.life!.objects[action.objectId]!, affordance = world.life!.objectDefinitions[object.definitionId]!.actions.find(a => a.id === action.affordanceId)!;
      const elapsed = Math.max(0, Math.min(now, action.endsAt) - action.startedAt), fraction = elapsed / (action.endsAt - action.startedAt);
      actor.needs = { hunger: clamp(actor.needs.hunger + elapsed * .07), energy: clamp(actor.needs.energy - elapsed * .025),
        social: clamp(actor.needs.social - elapsed * .018), safety: clamp(actor.needs.safety + elapsed * .08) };
      if (action.kind !== 'eat') for (const key of Object.keys(affordance.needDeltas) as (keyof Citizen['needs'])[]) actor.needs[key] = clamp(actor.needs[key] + affordance.needDeltas[key]! * fraction);
      if (action.kind === 'eat') {
        for (const [goodId, quantity] of Object.entries(affordance.goodsCost)) if (quantity > 0 && !(world.life!.foodShelfLife && foodShelfLifeMinutes(world, goodId))) this.goods(actor.id, goodId, quantity, 'Prepared meal returned on business closure');
      } else {
        for (const [goodId, quantity] of Object.entries(affordance.goodsCost)) if (quantity > 0) {
          this.host.apply({ type: 'life.stats', key: 'consumed', delta: quantity });
          const state = this.state(); state.consumedGoods[goodId] = (state.consumedGoods[goodId] ?? 0) + quantity;
          state.nutritionCorrectionUnits += quantity * ((goodId === 'water' ? 0 : world.life!.goods[goodId]!.nutrition) - 40);
        }
      }
      if (contract && action.kind === 'work') this.payroll(b, actor.id, action.startedAt, Math.min(now, action.endsAt), contract.wageCentsPerMinute);
      if ((action.kind === 'work' || action.kind === 'read') && elapsed > 0 && world.life!.development?.actors[actor.id]) this.host.apply({ type: 'development.record', evidence: {
        id: `${action.id}:practice`, actorId: actor.id, kind: 'practice', targetId: action.kind === 'work' ? 'service' : 'study', minutes: elapsed, at: now, cause: 'system',
      } });
      this.host.apply({ type: 'action.finish', actorId: actor.id, actionId: action.id, status: 'interrupted' });
    } else {
      const elapsed = Math.max(0, now - actor.lastUpdateAt), sleeping = actor.activity.kind === 'sleeping', region = world.regions[actor.position.regionId]!;
      const storm = region.weather.condition === 'storm' || region.flood >= .6 || region.fire >= .25;
      const exertion = actor.activity.kind === 'walking' ? .09 : actor.activity.kind === 'working' ? .055 : .025;
      actor.needs = { hunger: clamp(actor.needs.hunger + elapsed * (sleeping ? .035 : .07)), energy: clamp(actor.needs.energy + elapsed * (sleeping ? .18 : -exertion)),
        social: clamp(actor.needs.social - elapsed * (sleeping ? .006 : .018)), safety: clamp(actor.needs.safety + elapsed * (storm && actor.activity.kind !== 'sheltering' && !sleeping ? -.12 : .08)) };
      if (contract && actor.activity.kind === 'working') {
        const end = Math.min(now, actor.activity.until), minutes = shiftOverlap(actor.activity.startedAt, end, contract.startMinute, contract.endMinute);
        this.payroll(b, actor.id, actor.activity.startedAt, end, contract.wageCentsPerMinute);
        if (minutes > 0 && world.life!.development?.actors[actor.id]) this.host.apply({ type: 'development.record', evidence: {
          id: `${actor.id}:routine:work:${actor.activity.startedAt}:${actor.activity.until}:practice`, actorId: actor.id, kind: 'practice', targetId: 'service', minutes, at: now, cause: 'system',
        } });
      }
    }
    actor.activity = { kind: 'idle', startedAt: now, until: now }; actor.lastUpdateAt = now; actor.nextDecisionAt = now;
    actor.goals = actor.goals.filter(goal => goal.kind !== 'work');
    this.host.apply({ type: 'job.assign', actorId: actor.id, contract: null });
  }
  private review(b: BusinessState): void {
    const world = this.host.world, state = this.state(), settings = state.settings, building = world.buildings[b.id]!, stock = this.inventory(b.id);
    if (b.status === 'closed') { b.nextDecisionAt = world.time + settings.businessIntervalMinutes; return; }
    if (world.time <= b.lastReviewAt) return;
    const elapsed = world.time - b.lastReviewAt, days = elapsed / 1440, market = world.life!.markets[b.id]!;
    const competitors = Object.values(state.businesses).filter(other => other.status !== 'closed' && world.buildings[other.id]!.position.regionId === building.position.regionId).length || 1;
    let physical = 0, desired = 0, effective = 0;
    const price = market.prices.bread ?? 200;
    for (const c of Object.values(world.citizens)) {
      if (!c.alive || !isUrbanResident(world, c.id) || c.position.regionId !== building.position.regionId) continue;
      physical += Math.max(0, c.needs.hunger - 25) / 40;
      // 0.055 hunger/minute is the existing basal model; this forecasts future replenishment, separate from current need.
      const wants = 0.055 * 1440 / 40 + Math.max(0, c.needs.hunger - 60) / 40;
      desired += wants; effective += Math.min(wants, Math.floor(this.host.world.accounts[c.accountId]!.balanceCents / Math.max(1, price)));
    }
    b.physicalNeed = physical / competitors; b.desiredFoodPerDay = desired / competitors; b.effectiveDemand = effective / competitors;
    const staff = building.employees.filter(id => world.citizens[id]?.alive && isUrbanResident(world, id) && world.life!.jobs[id]?.workplaceId === b.id);
    const staffMinutes = staff.reduce((n, id) => { const job = world.life!.jobs[id]!; return n + shiftOverlap(0, 1440, job.startMinute, job.endMinute) * (1 + Math.min(10, getActorSkillLevel(world, id, 'service')) * 0.05); }, 0);
    const hours = Math.min(shiftOverlap(0, 1440, market.opensAt, market.closesAt) / 60, Math.max(0, ...staff.map(id => { const job = world.life!.jobs[id]!; return shiftOverlap(0, 1440, job.startMinute, job.endMinute) / 60; })));
    b.potentialFoodPerDay = Math.min(b.ovens * settings.machineBatchesPerHour * hours, staffMinutes / settings.workerMinutesPerBatch) * 2;
    b.inputTarget = Math.ceil(Math.min(b.storageCapacity, Math.max(4, b.effectiveDemand * settings.desiredReserveDays / 2)));
    b.unmetDemand = Math.max(0, b.effectiveDemand - b.periodSales / Math.max(days, 1 / 1440));
    const wagesPerDay = staff.reduce((n, id) => { const j = world.life!.jobs[id]!; return n + shiftOverlap(0, 1440, j.startMinute, j.endMinute) * j.wageCentsPerMinute; }, 0);
    const inputPrice = world.transport?.externalMarket?.prices.flour ?? 50;
    b.unitCostCents = Math.max(1, Math.round(inputPrice / 2 + (wagesPerDay + settings.fixedCostPerDayCents) / Math.max(1, b.potentialFoodPerDay)));
    const available = (stock.bread ?? 0) + (stock.cracker ?? 0) / 2;
    const scarcity = b.effectiveDemand / Math.max(1, available + b.potentialFoodPerDay / 2);
    const external = world.transport?.externalMarket?.prices.bread ?? world.life!.goods.bread!.basePriceCents;
    const target = Math.max(b.unitCostCents * (1 + settings.targetMargin), external * Math.min(4, Math.max(0.35, scarcity)));
    const minimum = Math.round(world.life!.goods.bread!.basePriceCents * settings.minimumPriceMultiplier), maximum = Math.round(world.life!.goods.bread!.basePriceCents * settings.maximumPriceMultiplier);
    const adjustment = Math.min(0.6, (world.time - b.lastPriceAt) / 60 * settings.maxPriceChangePerHour);
    const nextPrice = Math.max(minimum, Math.min(maximum, Math.round(price + (target - price) * adjustment)));
    this.host.apply({ type: 'market.price', buildingId: b.id, goodId: 'bread', priceCents: nextPrice });
    this.host.apply({ type: 'market.price', buildingId: b.id, goodId: 'cracker', priceCents: Math.max(1, Math.round(nextPrice * 0.45)) });
    b.expectedPriceCents = Math.round(b.expectedPriceCents * 0.7 + nextPrice * 0.3); b.lastPriceAt = world.time;
    const due = Math.floor(days * settings.fixedCostPerDayCents) + b.fixedCostArrearsCents, cash = this.host.account(building.accountId).balanceCents, paid = Math.min(cash, due);
    this.transfer(building.accountId, state.registryAccountId, paid, 'Business operating infrastructure cost'); b.fixedCostArrearsCents = due - paid; state.stats.fixedCostsCents += paid;
    for (const id of Object.keys(b.wageArrears).sort()) {
      const debt = b.wageArrears[id]!, actor = this.host.actor(id, false), amount = Math.min(debt, this.host.account(building.accountId).balanceCents);
      this.transfer(building.accountId, actor.accountId, amount, 'Accrued wage debt settlement'); b.wageArrears[id] = debt - amount;
    }
    const profit = b.periodRevenueCents - b.periodInputCostCents - b.periodWageCostCents - Math.floor(days * settings.fixedCostPerDayCents);
    b.history.push({ at: world.time, desired: b.desiredFoodPerDay, effective: b.effectiveDemand, sold: b.periodSales, produced: b.totalProduced,
      priceCents: nextPrice, stock: available, cashCents: this.host.account(building.accountId).balanceCents, profitCents: profit }); if (b.history.length > 32) b.history.shift();
    const insolvent = b.fixedCostArrearsCents > 0 || Object.values(b.wageArrears).some(n => n > 0);
    b.poorDays = insolvent ? b.poorDays + Math.max(1, Math.floor(days)) : 0; b.status = insolvent ? 'insolvent' : 'operating';
    b.periodSales = 0; b.periodRevenueCents = 0; b.periodInputCostCents = 0; b.periodWageCostCents = 0; b.lastReviewAt = world.time; b.nextDecisionAt = world.time + settings.businessIntervalMinutes;
  }
  apply(command: EconomicCommand): void {
    const world = this.host.world, state = this.state(), now = world.time;
    if (command.type === 'economic.entry-check') { invariant(integer(command.nextAt) && command.nextAt > now, 'Invalid entry deadline'); state.nextEntryAt = command.nextAt; return; }
    if (command.type === 'economic.open') {
      const premises = this.host.building(command.premisesId), actor = this.host.citizen(command.investorId);
      invariant(state.settings.enableEntry && isUrbanResident(world, actor.id) && !world.life!.jobs[actor.id] && premises.kind === 'workplace' && !premises.employees.length && !premises.ownerId && !state.businesses[premises.id], 'Entrepreneur/premises unavailable');
      invariant(this.host.account(premises.accountId).balanceCents === 0 && Object.values(this.inventory(premises.id)).every(n => n === 0), 'Entry requires genuinely vacant premises, without appropriating existing cash or stock');
      invariant(Object.values(state.businesses).some(b => world.buildings[b.id]!.position.regionId === premises.position.regionId && b.unmetDemand > 10), 'No demonstrated local market opportunity');
      const contribution = openingCapitalRequirement(world, premises.id);
      invariant(integer(contribution) && this.host.account(actor.accountId).balanceCents >= contribution, 'Entrepreneur cannot fund real cargo, installation, holding costs and wage reserve');
      const oven = this.inventory('world').oven ?? 0, material = this.inventory('world')['building-material'] ?? 0;
      invariant(oven >= 1 && material >= state.settings.materialsPerOven, 'No real capital resources for entry');
      this.transfer(actor.accountId, premises.accountId, contribution, 'Entrepreneur capital contribution for cargo, installation, holding costs and wages');
      this.newMarkets.set(premises.id, { buildingId: premises.id, opensAt: 420, closesAt: 1260, prices: Object.fromEntries(Object.values(world.life!.goods).map(g => [g.id, g.basePriceCents])) });
      premises.ownerId = actor.id; premises.jobs = Math.max(4, premises.jobs);
      const b = newBusiness(world, premises.id, 0); b.ownerId = actor.id;
      // Registration creates no productive equipment. Normal freight must deliver it before an installation project can start.
      this.touched.set(b.id, b); state.stats.openings++; return;
    }
    if (command.type === 'economic.consume') {
      const actor = this.host.actor(command.actorId); invariant(isUrbanResident(world, actor.id), 'Nonresident cannot consume urban food');
      const good = world.life!.goods[command.goodId]; invariant(good && good.nutrition > 0 && integer(command.quantity) && command.quantity > 0 && command.quantity <= 1000, 'Invalid consumption');
      invariant(command.pantry === undefined || command.pantry === true, 'Invalid food source');
      if (command.pantry) this.host.consumePantry(actor.id, good.id, command.quantity);
      else if (world.life!.foodShelfLife && foodShelfLifeMinutes(world, good.id)) this.host.consumeFood(actor.id, good.id, command.quantity);
      else this.goods(actor.id, good.id, -command.quantity, 'Actual food consumption');
      this.host.apply({ type: 'life.stats', key: 'consumed', delta: command.quantity });
      state.consumedGoods[good.id] = (state.consumedGoods[good.id] ?? 0) + command.quantity; state.nutritionCorrectionUnits += command.quantity * ((good.id === 'water' ? 0 : good.nutrition) - 40); return;
    }
    const b = this.business(command.businessId); this.tick(b);
    if (command.type === 'economic.tick') return;
    if (command.type === 'economic.product') { invariant(['bread', 'cracker'].includes(command.productId), 'Unknown product'); b.productId = command.productId; prepareProduction(world, b, this.inventory(b.id)); return; }
    if (command.type === 'economic.review') { this.review(b); prepareProduction(world, b, this.inventory(b.id)); return; }
    if (command.type === 'economic.purchase') {
      invariant(b.status !== 'closed' && command.sequence === b.saleSequence && integer(command.quantity) && command.quantity > 0 && command.quantity <= 1000, 'Stale/invalid economic purchase');
      const actor = this.host.actor(command.actorId), premises = this.host.building(b.id), market = world.life!.markets[b.id]!, price = market.prices[command.goodId];
      invariant(isUrbanResident(world, actor.id) && actor.position.regionId === premises.position.regionId && shiftOverlap(now, now + 1, market.opensAt, market.closesAt) === 1 && !world.life!.activeActions[actor.id] && price && integer(price) && actor.accountId !== premises.accountId, 'Purchase access/preconditions failed');
      if (actor.id === world.player.id) invariant(Math.hypot(Math.max(0, Math.abs(actor.position.x - premises.position.x) - premises.width / 2), Math.max(0, Math.abs(actor.position.y - premises.position.y) - premises.height / 2)) <= 80, 'Approach the market');
      else if (world.life!.foodShelfLife) invariant(!(this.host.isTravelling?.(actor.id) ?? isInTransit(world, actor.id)) && Math.hypot(actor.position.x - premises.position.x, actor.position.y - premises.position.y) <= 4, 'Approach the market before purchase');
      this.transfer(actor.accountId, premises.accountId, price * command.quantity, `Purchase: ${command.goodId} ×${command.quantity} from ${b.id}`);
      if (world.life!.foodShelfLife && foodShelfLifeMinutes(world, command.goodId)) this.transferFood(b.id, actor.id, command.goodId, command.quantity, price, command.strategy);
      else { this.goods(b.id, command.goodId, -command.quantity, 'Retail sale'); this.goods(actor.id, command.goodId, command.quantity, 'Retail purchase'); }
      this.host.apply({ type: 'life.stats', key: 'trades', delta: 1 });
      const equivalents = command.goodId === 'cracker' ? command.quantity / 2 : command.goodId === 'bread' ? command.quantity : 0;
      b.periodSales += equivalents; b.totalSales += equivalents; b.periodRevenueCents += price * command.quantity; b.totalRevenueCents += price * command.quantity; b.saleSequence++;
      prepareProduction(world, b, this.inventory(b.id)); return;
    }
    if (command.type === 'economic.payroll') { this.payroll(b, command.actorId, command.from, command.to, command.wageCentsPerMinute); return; }
    if (command.type === 'economic.invest') {
      invariant(b.status === 'operating' && (!b.project || b.project.status === 'completed') && Number.isSafeInteger(command.ovens) && command.ovens > 0 && b.ovens + command.ovens <= state.settings.maxOvens, 'Unavailable equipment expansion');
      const materials = command.ovens * state.settings.materialsPerOven;
      invariant(this.inventory(b.id).oven! >= command.ovens && this.inventory(b.id)['building-material']! >= materials, 'Equipment/materials must arrive before construction');
      const cost = command.ovens * state.settings.materialsPerOven * state.settings.materialPriceCents;
      this.transfer(this.host.building(b.id).accountId, state.registryAccountId, cost, 'Capital installation labor/infrastructure');
      this.goods(b.id, 'oven', -command.ovens, 'Reserved project machinery'); this.goods(b.id, 'building-material', -materials, 'Reserved project materials');
      b.project = { id: `business-project:${state.nextProjectSequence++}`, kind: 'equipment', startedAt: now, readyAt: now + state.settings.projectMinutes, ovens: command.ovens, materialQuantity: materials, costCents: cost, status: 'building' }; state.stats.projectsStarted++; return;
    }
    if (command.type === 'economic.complete') {
      const p = b.project; invariant(p?.id === command.projectId && p.status === 'building' && p.readyAt <= now, 'Project cannot complete early or twice');
      b.ovens += p.ovens; b.storageCapacity = b.ovens * state.settings.storagePerOven; p.status = 'completed'; p.completedAt = now;
      state.stats.projectsCompleted++; state.stats.capitalGoodsConsumed += p.ovens; state.stats.materialsConsumed += p.materialQuantity; prepareProduction(world, b, this.inventory(b.id)); return;
    }
    if (command.type === 'economic.hire') {
      const actor = this.host.citizen(command.actorId), building = this.host.building(b.id), settings = state.settings;
      invariant(b.status === 'operating' && isUrbanResident(world, actor.id) && !world.life!.jobs[actor.id] && !world.life!.activeActions[actor.id] && actor.position.regionId === building.position.regionId && building.employees.length < building.jobs && getActorSkillLevel(world, actor.id, 'service') >= 1, 'No eligible worker/vacancy');
      const capacity = building.employees.length * 480 / settings.workerMinutesPerBatch * 2;
      invariant(capacity < Math.min(b.desiredFoodPerDay * 1.2, b.ovens * settings.machineBatchesPerHour * 8 * 2) && this.host.account(building.accountId).balanceCents >= settings.hiringReserveDays * (building.employees.length + 1) * 480 * 25, 'Hiring cannot resolve bottleneck or fund wages');
      this.host.apply({ type: 'job.assign', actorId: actor.id, contract: { actorId: actor.id, workplaceId: building.id, wageCentsPerMinute: 25, startMinute: 480, endMinute: 960, experience: 0, roleId: 'entry-service' } }); state.stats.hires++; return;
    }
    if (command.type === 'economic.dismiss') {
      const actor = this.host.citizen(command.actorId), contract = world.life!.jobs[actor.id]; invariant(contract?.workplaceId === b.id, 'Employee contract mismatch');
      const action = world.life!.activeActions[actor.id]; invariant(!action, 'Finish an object action before staff reduction');
      this.releaseEmployee(b, actor); state.stats.dismissals++; prepareProduction(world,b,this.inventory(b.id));return;
    }
    invariant(command.type === 'economic.close' && b.status !== 'closed' && command.reason.length > 0, 'Invalid closure');
    for (const id of [...this.host.building(b.id).employees]) {
      const actor = this.host.citizen(id); this.releaseEmployee(b, actor);
      state.stats.dismissals++;
    }
    b.status = 'closed'; b.closedAt = now; b.rateMilliBatches = 0; state.stats.closures++;
    this.host.apply({ type: 'log.add', entry: { type: 'economic.closed', message: `${world.buildings[b.id]!.name}: ${command.reason}`, entityIds: [b.id], important: true } });
  }
  prepare(): void {
    const world = this.host.world, view = this.newMarkets.size ? { ...world, life: { ...world.life!, markets: { ...world.life!.markets, ...Object.fromEntries(this.newMarkets) } } } : world;
    for (const b of this.touched.values()) validateBusiness(b, view);
  }
  commit(): void {
    if (this.next) {
      const businesses = this.host.world.economics!.businesses;
      for (const [id, b] of this.touched) businesses[id] = b;
      this.next.businesses = businesses; this.host.world.economics = this.next;
    }
    for (const [id, market] of this.newMarkets) this.host.world.life!.markets[id] = market;
  }
}
export function economicsResources(command: EconomicCommand): string[] {
  if (command.type === 'economic.entry-check') return ['economic:entry'];
  if (command.type === 'economic.open') return ['economic:entry', `economic:business:${command.premisesId}`, `citizen:${command.investorId}:*`];
  if (command.type === 'economic.consume') return command.pantry ? [`citizen:${command.actorId}:pantry`] : [];
  return [`economic:business:${command.businessId}`];
}
import { hasActionFoundation } from '../actions/model';
