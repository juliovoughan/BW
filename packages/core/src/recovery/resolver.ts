import type { Citizen, Player, WorldCommand, WorldState } from '../model';
import type { RecoveryActor, RecoveryStats } from './model';
import { validateRecoveryActor } from './validation';
import { integer } from '../life-validation';
import { invariant } from '../validation';

export type RecoveryCommand = Extract<WorldCommand, { type: 'recovery.actor' | 'recovery.stats' }>;
interface Host { world: WorldState; actor(id: string, requireAlive?: boolean): Player | Citizen }

/** Small record transactions; recovery never owns physical resources. */
export class RecoveryDraft {
  private readonly actors = new Map<string, RecoveryActor>();
  private readonly stats = new Map<keyof RecoveryStats, number>();
  constructor(private readonly host: Host) {}
  apply(command: RecoveryCommand): void {
    const state = this.host.world.recovery;
    invariant(state?.version === 1, 'Recovery is not initialized');
    if (command.type === 'recovery.actor') {
      this.host.actor(command.actor.actorId, false);
      validateRecoveryActor(command.actor, this.host.world);
      const previous = this.actors.get(command.actor.actorId) ?? state.actors[command.actor.actorId];
      if (previous) {
        invariant(command.actor.createdAt === previous.createdAt, 'Recovery identity cannot change');
        invariant(command.actor.updatedAt >= previous.updatedAt && command.actor.updates >= previous.updates, 'Recovery counters cannot regress');
      }
      this.actors.set(command.actor.actorId, structuredClone(command.actor));
    } else {
      invariant(Object.hasOwn(state.stats, command.key), 'Unknown recovery statistic');
      integer(command.delta, 'recovery increment');
      const next = (this.stats.get(command.key) ?? state.stats[command.key]) + command.delta;
      integer(next, 'recovery statistic'); this.stats.set(command.key, next);
    }
  }
  prepare(): void { for (const actor of this.actors.values()) validateRecoveryActor(actor, this.host.world); }
  commit(): void {
    const state = this.host.world.recovery!;
    for (const [id, actor] of this.actors) state.actors[id] = actor;
    for (const [key, value] of this.stats) state.stats[key] = value;
  }
}
export function recoveryResources(command: RecoveryCommand): string[] {
  return command.type === 'recovery.actor' ? [`citizen:${command.actor.actorId}:recovery`] : [];
}
