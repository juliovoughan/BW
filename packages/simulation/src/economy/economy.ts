import type { LifeResult, WorldCommand } from '@blackwater/core';
import { hasActionFoundation } from '@blackwater/core';
import type { EngineContext } from '../context';
import { commitDeliberate } from '../actions/deliberate';
import { economyCatalog } from './catalog';
import { ProductionMarketEngine } from './live-market';
import { actorFor, consumptionNeeds, isMarketOpen, needCommand, planPurchase, observePurchaseFailure } from './planning';

/** Finite goods, explicit recipes, paid wholesale imports and demand-sensitive prices. */
export class EconomyEngine {
  private installed = false;
  private live?: ProductionMarketEngine;
  constructor(private readonly ctx: EngineContext) {}
  install(): void {
    if (this.installed || !this.ctx.world.life) return;
    this.installed = true;
    if (this.ctx.world.economics) { this.live = new ProductionMarketEngine(this.ctx); this.live.install(); return; }
    const { scheduler, world } = this.ctx, life = world.life!;
    scheduler.register('economy.market', task => {
      if (typeof task.payload !== 'string' || !world.life?.markets[task.payload]) throw new Error('Invalid market task.');
      const scarce = this.updateMarket(task.payload);
      return { nextAt: world.time + (scarce ? 60 : 180) };
    });
    const pending = new Set(scheduler.pending.map(t => t.id));
    for (const id of Object.keys(life.markets).sort()) if (!pending.has(`market:${id}`)) scheduler.schedule({ id: `market:${id}`, kind: 'economy.market', dueAt: world.time + 15, priority: 25, payload: id, maxInterval: 180 });
  }
  dispose(): void { this.live?.dispose(); this.installed = false; }
  business(command: import('@blackwater/core').EconomicCommand): LifeResult { return this.live?.command(command) ?? { ok: false, reason: 'Live economics not active.' }; }
  buy(actorId: string, buildingId: string, goodId: string, quantity: number): LifeResult {
    if (this.usesActionQueue(actorId)) return { ok: false, reason: 'Submit NPC purchases through the action queue.' };
    const plan = planPurchase(this.ctx.world, actorId, buildingId, goodId, quantity);
    if (!plan.ok) {
      const observed = observePurchaseFailure(this.ctx.world, actorId, buildingId, goodId);
      if (observed.length) this.commit('observed-stockout', observed);
      return { ok: false, reason: plan.reason };
    }
    const world = this.ctx.world;
    const result = actorId === world.player.id && world.simulationConfig?.deliberateActionQueue
      ? commitDeliberate(this.ctx, `player-purchase:${world.revision}`, 40,
        [{ actorId, type: 'buy-food', source: 'player', priorityTier: 4, utilityScore: 0, targetId: buildingId, goodId, quantity }], plan.commands)
      : this.commit('purchase', plan.commands);
    if (!result.ok) {
      const observed = observePurchaseFailure(this.ctx.world, actorId, buildingId, goodId);
      if (observed.length) this.commit('observed-stockout', observed);
    }
    return result;
  }
  consume(actorId: string, goodId: string, quantity = 1): LifeResult {
    if (this.usesActionQueue(actorId)) return { ok: false, reason: 'Submit NPC meals through the action queue.' };
    const { world } = this.ctx, actor = actorFor(world, actorId), life = world.life;
    if (!life || !actor || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10) return { ok: false, reason: 'Invalid consumption request.' };
    if (life.activeActions[actorId]) return { ok: false, reason: 'Actor is busy.' };
    const good = life.goods[goodId];
    if (!good || good.nutrition <= 0) return { ok: false, reason: 'This good is not edible.' };
    if ((life.inventories[actorId]?.[goodId] ?? 0) < quantity) return { ok: false, reason: 'Not enough food.' };
    const commands: WorldCommand[] = [
      ...(world.economics ? [{ type: 'economic.consume' as const, actorId, goodId, quantity }] : [{ type: 'goods.adjust' as const, ownerId: actorId, goodId, delta: -quantity, reason: 'food consumed' }]),
      needCommand(world, actorId, consumptionNeeds(actor.needs, good.nutrition * quantity)),
      ...(!world.economics ? [{ type: 'life.stats' as const, key: 'consumed' as const, delta: quantity }] : []),
    ];
    return actorId === world.player.id && world.simulationConfig?.deliberateActionQueue
      ? commitDeliberate(this.ctx, `player-consume:${world.revision}`, 40,
        [{ actorId, type: 'eat', source: 'player', priorityTier: 4, utilityScore: 0, goodId, quantity }], commands)
      : this.commit('consume', commands);
  }
  private usesActionQueue(actorId: string): boolean {
    const { world } = this.ctx;
    return hasActionFoundation(world.simulationConfig?.workload) && Object.hasOwn(world.citizens, actorId);
  }
  private commit(kind: string, commands: WorldCommand[]): LifeResult {
    const { world, resolver } = this.ctx;
    const result = resolver.resolve([{ id: `${kind}:${world.time}:${world.revision}`, source: 'economy', priority: 40, commands }]);
    return result.rejected.length ? { ok: false, reason: result.rejected[0]!.reason } : { ok: true };
  }
  private updateMarket(id: string): boolean {
    const { world } = this.ctx, life = world.life!, building = world.buildings[id]!, market = life.markets[id]!;
    if (!isMarketOpen(world, id)) return false;
    const local = { ...(life.inventories[id] ?? {}) }, wholesale = { ...(life.inventories.world ?? {}) };
    const target = Math.max(12, building.employees.length * 6);
    const commands: WorldCommand[] = [];
    let funds = world.accounts[building.accountId]!.balanceCents;
    for (const goodId of world.transport ? [] : ['flour', 'water']) {
      const unitPrice = life.goods[goodId]!.basePriceCents;
      const quantity = Math.min(32, Math.max(0, target - (local[goodId] ?? 0)), wholesale[goodId] ?? 0, Math.floor(funds / unitPrice));
      if (quantity < 1) continue;
      funds -= quantity * unitPrice; local[goodId] = (local[goodId] ?? 0) + quantity; wholesale[goodId] = (wholesale[goodId] ?? 0) - quantity;
      commands.push(
        { type: 'money.transfer', from: building.accountId, to: 'treasury', amountCents: quantity * unitPrice, reason: `Wholesale: ${goodId} ×${quantity}` },
        { type: 'goods.adjust', ownerId: 'world', goodId, delta: -quantity, reason: 'finite wholesale export' },
        { type: 'goods.adjust', ownerId: id, goodId, delta: quantity, reason: 'paid wholesale import' },
      );
    }
    for (const recipe of economyCatalog.recipes) {
      const batches = Math.min(16, Math.floor((local[recipe.input] ?? 0) / recipe.inputQuantity), Math.max(0, Math.ceil((target - (local[recipe.output] ?? 0)) / recipe.outputQuantity)));
      if (batches < 1) continue;
      local[recipe.input] = (local[recipe.input] ?? 0) - batches * recipe.inputQuantity;
      local[recipe.output] = (local[recipe.output] ?? 0) + batches * recipe.outputQuantity;
      commands.push(
        { type: 'goods.adjust', ownerId: id, goodId: recipe.input, delta: -batches * recipe.inputQuantity, reason: `recipe ${recipe.id}` },
        { type: 'goods.adjust', ownerId: id, goodId: recipe.output, delta: batches * recipe.outputQuantity, reason: `recipe ${recipe.id}` },
        { type: 'life.stats', key: 'produced', delta: batches * recipe.outputQuantity },
      );
    }
    for (const good of Object.values(life.goods)) {
      const availability = (local[good.id] ?? 0) / target;
      const multiplier = availability < 0.2 ? 1.5 : availability < 0.5 ? 1.2 : availability > 1.5 ? 0.85 : 1;
      const price = Math.max(1, Math.round(good.basePriceCents * multiplier));
      if (market.prices[good.id] !== price) commands.push({ type: 'market.price', buildingId: id, goodId: good.id, priceCents: price });
    }
    if (commands.length) {
      const result = this.commit(`market:${id}`, commands);
      if (!result.ok) throw new Error(`Economic update rejected: ${result.reason}`);
    }
    return (local.bread ?? 0) < target / 2;
  }
}
