import type { ChallengeState } from '@blackwater/core';
import type { EngineContext } from '../context';
import { creationCatalog, type ChallengeDefinition, type ChallengeObjective } from '../../../content/src/creation/schema';

export interface ChallengeStatus {
  active: boolean; definitionId?: string; name?: string; completed: boolean;
  objectives: { id: string; label: string; current: number; target: number; complete: boolean }[];
}

/** Objectives are data, evaluated against authoritative transactions, events and current state. */
export class ChallengeEngine {
  private installed = false;
  private unsubscribe?: () => void;
  constructor(private readonly ctx: EngineContext) {}

  install(): void {
    if (this.installed) return;
    this.installed = true;
    const { world, scheduler, bus } = this.ctx;
    scheduler.register('challenge.check', () => { this.evaluate(); return { nextAt: world.time + 60 }; });
    if (world.life?.challenge && !scheduler.pending.some(task => task.id === 'challenge:check')) scheduler.schedule({ id: 'challenge:check', kind: 'challenge.check', dueAt: world.time, priority: -10, maxInterval: 60 });
    this.unsubscribe = bus.on('world.changed', event => {
      if (event.source !== 'challenge' && world.life?.challenge && world.life.challenge.completedAt === undefined) scheduler.wake('challenge.check', world.time);
    });
  }

  dispose(): void { this.unsubscribe?.(); this.unsubscribe = undefined; this.installed = false; }

  status(): ChallengeStatus {
    const state = this.ctx.world.life?.challenge;
    if (!state) return { active: false, completed: false, objectives: [] };
    const definition = this.definition(state);
    return { active: true, definitionId: definition.id, name: definition.name, completed: state.completedAt !== undefined,
      objectives: definition.objectives.map(objective => ({ id: objective.id, label: objective.label, current: state.progress[objective.id] ?? 0, target: objective.target, complete: (state.progress[objective.id] ?? 0) >= objective.target })) };
  }

  private definition(state: ChallengeState): ChallengeDefinition {
    const definition = creationCatalog.challenges.find(entry => entry.id === state.definitionId);
    if (!definition?.available) throw new Error(`Saved challenge ${state.definitionId} is unavailable or missing.`);
    return definition;
  }

  private evaluate(): void {
    const { world, resolver } = this.ctx;
    const life = world.life;
    const state = life?.challenge;
    if (!life || !state || state.completedAt !== undefined) return;
    const definition = this.definition(state);
    const progress = Object.fromEntries(definition.objectives.map(objective => [objective.id, Math.max(state.progress[objective.id] ?? 0, Math.min(objective.target, this.measure(objective, state)))]));
    const complete = definition.objectives.length > 0 && definition.objectives.every(objective => progress[objective.id]! >= objective.target);
    if (!complete && definition.objectives.every(objective => progress[objective.id] === state.progress[objective.id])) return;
    const challenge: ChallengeState = { ...state, progress, ...(complete ? { completedAt: world.time } : {}) };
    const reward = definition.rewardTraitId;
    const hasReward = reward && (life.development
      ? life.development.actors[world.player.id]?.milestones.some(milestone => milestone.id === reward)
      : life.profiles[world.player.id]?.traits.some(trait => trait.id === reward));
    const result = resolver.resolve([{ id: `challenge:${definition.id}:${world.time}:${world.revision}`, source: 'challenge', priority: 10,
      commands: [
        { type: 'challenge.update', challenge },
        ...(complete && reward && !hasReward ? [{ type: 'trait.acquire' as const, actorId: world.player.id, traitId: reward }] : []),
        ...(complete ? [{ type: 'log.add' as const, entry: { type: 'challenge.completed', message: `Desafio concluído: ${definition.name}.`, entityIds: [world.player.id], important: true } }] : []),
      ],
    }]);
    if (result.rejected.length) throw new Error(`Challenge update rejected: ${result.rejected[0]!.reason}`);
  }

  private measure(objective: ChallengeObjective, state: ChallengeState): number {
    const { world } = this.ctx;
    const life = world.life!;
    const actor = world.player;
    switch (objective.kind) {
      case 'wages': return world.transactions.filter(transaction => transaction.at >= state.startedAt && transaction.to === actor.accountId && transaction.reason.startsWith('Wage:')).reduce((total, transaction) => total + transaction.amountCents, 0);
      case 'purchases': return world.transactions.filter(transaction => transaction.at >= state.startedAt && transaction.from === actor.accountId && transaction.reason.startsWith('Purchase:')).length;
      case 'goods': return life.inventories[actor.id]?.[objective.goodId!] ?? 0;
      case 'job': return life.jobs[actor.id] ? 1 : 0;
      case 'flag': return world.narrative.flags[objective.flag!] === true ? 1 : 0;
      case 'action': return life.actionCounts?.[actor.id]?.[objective.actionKind!] ?? 0;
      case 'need': return objective.need === 'hunger' ? 100 - actor.needs.hunger : actor.needs[objective.need!];
    }
  }
}
