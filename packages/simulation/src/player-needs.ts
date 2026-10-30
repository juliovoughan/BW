import type { EngineContext } from './context';
import type { Weather } from '@blackwater/core';

const clamp = (n: number) => Math.round(Math.min(100, Math.max(0, n)) * 1000) / 1000;

/** Natural elapsed time is settled before object effects, including interrupted actions. */
export function settlePlayerNeeds(ctx: EngineContext, previousWeather?: Weather['condition']): void {
  const { world, resolver } = ctx;
  if (!world.life) return;
  const dt = world.time - world.life.lastNeedsAt;
  if (dt <= 0) return;
  const n = world.player.needs;
  const action = world.life.activeActions[world.player.id];
  const shelter = !!action && !!world.life.objects[action.objectId]?.buildingId;
  const hazard = (previousWeather ?? world.regions[world.player.position.regionId]?.weather.condition) === 'storm';
  const result = resolver.resolve([{ id: `needs:player:${world.time}:${world.revision}`, source: 'player-needs', priority: 80, commands: [{
    type: 'player.needs', lastNeedsAt: world.time, needs: {
      hunger: clamp(n.hunger + dt * 0.07), energy: clamp(n.energy - dt * 0.025),
      social: clamp(n.social - dt * 0.018), safety: clamp(n.safety + dt * (hazard && !shelter ? -0.1 : 0.06)),
    },
  }] }]);
  if (result.rejected.length) throw new Error(result.rejected[0]!.reason);
}

export class PlayerNeedsEngine {
  private unsubscribe?: () => void;
  private weatherUnsubscribe?: () => void;
  private moveUnsubscribe?: () => void;
  constructor(private readonly ctx: EngineContext) {}
  install(): void {
    const { scheduler, world, bus } = this.ctx;
    scheduler.register('player.needs', () => {
      settlePlayerNeeds(this.ctx);
      const needs = world.player.needs;
      const threshold = Math.ceil(Math.max(1, 70 - needs.hunger) / 0.07);
      const actionEnd = world.life?.activeActions[world.player.id]?.endsAt ?? Infinity;
      return { nextAt: Math.max(world.time + 1, Math.min(world.time + 120, world.time + threshold, actionEnd)) };
    });
    if (!scheduler.pending.some(t => t.id === 'player:needs')) scheduler.schedule({ id: 'player:needs', kind: 'player.needs', dueAt: world.time + 60, priority: 80, maxInterval: 120 });
    this.unsubscribe = bus.on('world.changed', e => {
      if (e.commands.includes('action.start')) {
        const action = world.life?.activeActions[world.player.id];
        const task = scheduler.pending.find(t => t.id === 'player:needs');
        if (action && task && action.endsAt < task.dueAt) scheduler.reschedule(task.id, action.endsAt);
      }
    });
    this.weatherUnsubscribe = bus.on('weather.changed', e => {
      if (e.regionId === world.player.position.regionId) settlePlayerNeeds(this.ctx, e.previous);
    });
    this.moveUnsubscribe = bus.on('entity.moved', e => {
      if (e.actorId === world.player.id) settlePlayerNeeds(this.ctx, world.regions[e.from.regionId]?.weather.condition);
    });
  }
  dispose(): void { this.unsubscribe?.(); this.weatherUnsubscribe?.(); this.moveUnsubscribe?.(); }
}
