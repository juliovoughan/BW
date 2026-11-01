import type { ActorAutonomy, AutonomyCommand, AutonomyState } from './model';
import type { Citizen, Player, WorldState } from '../model';
import { integer } from '../life-validation';
import { invariant } from '../validation';
import { validateActorAutonomy } from './validation';
interface Host { world: WorldState; actor(id: string, requireAlive?: boolean): Player | Citizen; citizen(id: string, requireAlive?: boolean): Citizen }
/** Record-level transactions. Validation finishes before the world's commit begins. */
export class AutonomyDraft {
  private readonly actors = new Map<string, ActorAutonomy>();
  private readonly stats = new Map<keyof AutonomyState['stats'], number>();
  constructor(private readonly host: Host) {}
  private get state(): AutonomyState { const state = this.host.world.autonomy; invariant(state?.version === 1, 'Autonomy is not initialized'); return state; }
  apply(command: AutonomyCommand): void {
    if (command.type === 'autonomy.actor') {
      this.host.actor(command.actor.actorId, false); validateActorAutonomy(command.actor, this.host.world);
      const previous = this.actors.get(command.actor.actorId) ?? this.state.actors[command.actor.actorId];
      if (previous) {
        invariant(command.actor.updates >= previous.updates && command.actor.events >= previous.events && command.actor.brainTransitions >= previous.brainTransitions, 'Autonomy counters cannot regress');
        for (const [id, goal] of Object.entries(previous.goals)) {
          const next = command.actor.goals[id];
          invariant(next && next.createdAt === goal.createdAt && next.kind === goal.kind, 'Persistent goals cannot disappear or change identity');
          invariant(goal.status !== 'completed' || next.status === 'completed' && next.completedAt === goal.completedAt, 'Completed goals cannot reset');
          invariant(next.updatedAt >= goal.updatedAt, 'Goal clock cannot regress');
        }
      }
      this.actors.set(command.actor.actorId, structuredClone(command.actor));
    } else {
      invariant(Object.hasOwn(this.state.stats, command.key), 'Unknown autonomy statistic'); integer(command.delta, 'autonomy increment');
      const next = (this.stats.get(command.key) ?? this.state.stats[command.key]) + command.delta; integer(next, 'autonomy statistic'); this.stats.set(command.key, next);
    }
  }
  prepare(): void { for (const actor of this.actors.values()) validateActorAutonomy(actor, this.host.world); }
  commit(): void {
    if (!this.actors.size && !this.stats.size) return;
    const state = this.host.world.autonomy!;
    for (const [id, actor] of this.actors) state.actors[id] = actor;
    for (const [key, value] of this.stats) state.stats[key] = value;
  }
}
export function autonomyResources(command: AutonomyCommand): string[] { return command.type === 'autonomy.actor' ? [`citizen:${command.actor.actorId}:autonomy`] : []; }
