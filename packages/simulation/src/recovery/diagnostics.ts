import type { FailureReason, RecoveryActor, WorldCommand } from '@blackwater/core';

interface ReasonStatistics {
  failures: number;
  repeatedFailures: number;
  affectedActors: Set<string>;
  successfulRecoveries: number;
  decisionCalls: number;
  decisionWallMs: number;
  decisionCpuMs: number | null;
}

/** Optional run-local observations. Canonical counters and actor memory remain
 * authoritative. Turning measurement off leaves decisions and saves identical. */
export class RecoveryDiagnostics {
  private readonly reasons = new Map<FailureReason, ReasonStatistics>();
  private unattributedFailures = 0;
  private unattributedCompletions = 0;

  constructor(readonly cpuClockMs?: () => number) {}

  observeAccepted(commands: readonly WorldCommand[]): void {
    let actor: RecoveryActor | undefined;
    for (const command of commands) {
      if (command.type === 'recovery.actor') {
        actor = command.actor;
      } else if (command.type === 'recovery.stats') {
        if (command.key === 'failures') {
          const failure = actor?.failures.at(-1);
          if (actor && failure && command.delta === 1) {
            const reason = this.reason(failure.reason);
            reason.failures++;
            reason.repeatedFailures += Number(failure.repetitions > 1);
            reason.affectedActors.add(actor.actorId);
          } else this.unattributedFailures += command.delta;
        } else if (command.key === 'completed') {
          const reason = actor?.objective?.reason ?? actor?.failures.at(-1)?.reason;
          if (reason) this.reason(reason).successfulRecoveries += command.delta;
          else this.unattributedCompletions += command.delta;
        }
      }
    }
  }

  observeDecision(reason: FailureReason, wallMs: number, cpuMs?: number): void {
    const counters = this.reason(reason);
    counters.decisionCalls++;
    counters.decisionWallMs += wallMs;
    if (cpuMs !== undefined && counters.decisionCpuMs !== null) counters.decisionCpuMs += cpuMs;
  }

  snapshot() {
    const ranked = [...this.reasons].sort(([a], [b]) => a < b ? -1 : 1);
    const observedFailures = ranked.reduce((total, [, counts]) => total + counts.failures, this.unattributedFailures);
    const observedCompletions = ranked.reduce((total, [, counts]) => total + counts.successfulRecoveries, this.unattributedCompletions);
    const byReason = Object.fromEntries(ranked.map(([reason, counts]) => [reason, { ...counts, affectedActors: counts.affectedActors.size,
      failurePercent: observedFailures > 0 ? counts.failures * 100 / observedFailures : null }]));
    return { byReason, observedFailures, observedCompletions, unattributedFailures: this.unattributedFailures,
      unattributedCompletions: this.unattributedCompletions };
  }

  private reason(key: FailureReason): ReasonStatistics {
    const existing = this.reasons.get(key);
    if (existing) return existing;
    const counters: ReasonStatistics = { failures: 0, repeatedFailures: 0, affectedActors: new Set(), successfulRecoveries: 0,
      decisionCalls: 0, decisionWallMs: 0, decisionCpuMs: this.cpuClockMs === undefined ? null : 0 };
    this.reasons.set(key, counters);
    return counters;
  }
}
