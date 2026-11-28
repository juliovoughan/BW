import { actionTerminal, type ActionFailure, type ActionIntent, type ActionQueue, type CommandProposal, type RecoveryActor,
  type RecoveryFailureMemory, type RecoveryStats, type WorldCommand } from '@blackwater/core';
import type { Simulation } from '@blackwater/simulation';

type Emit = (channel: string, row: object) => void;
type Evidence = { kind: 'social' | 'market' | 'local-observation' | 'funds'; actorId: string; marketId?: string };
type EvidencePort = { checkEvidence(id: string, market?: string, social?: boolean): void; checkFunds(id: string): void };
type RecoveryChange = { actor: RecoveryActor; before?: RecoveryActor; stats: Partial<RecoveryStats> };
type QueueChange = { actorId: string; before?: ActionQueue; next: ActionQueue | null };
type IntentTrace = { retryAt?: number; evidenceAfter?: number; reason?: string; failureId?: string; condition?: string };
type Capture = { before: Map<string, RecoveryActor | undefined>; queues: QueueChange[] };

const intentFromFailure = (id: string) => /^(.+:intent:\d+):failure:\d+$/.exec(id)?.[1];
const increment = (counts: Record<string, number>, key: string, count = 1): void => { counts[key] = (counts[key] ?? 0) + count; };
const rootFailure = (actor?: RecoveryActor): RecoveryFailureMemory | undefined => actor?.objective ?? actor?.failures.at(-1);

function queueCommand(command: WorldCommand): { actorId: string; queue: ActionQueue | null } | undefined {
  if (command.type === 'action.queue') return command;
  if (command.type === 'citizen.update' && command.patch.actionQueue !== undefined) {
    return { actorId: command.citizenId, queue: command.patch.actionQueue };
  }
  return undefined;
}

function repetition(memory: RecoveryFailureMemory, before?: RecoveryActor): string {
  if (memory.repetitions === 1) return 'new-streak';
  // The planner counts repetitions by action, reason and target. A change in
  // its stored perception signature can still belong to the same streak.
  const previous = [...(before?.failures ?? [])].reverse().find(item => item.action === memory.action
    && item.reason === memory.reason && item.targetId === memory.targetId);
  if (!memory.condition || !previous?.condition) return 'repeated-condition-unavailable';
  return memory.condition === previous.condition ? 'repeated-same-stored-condition' : 'repeated-changed-stored-condition';
}

function trace(intent: ActionIntent, memory?: RecoveryFailureMemory): IntentTrace {
  const { suspension } = intent;
  return { ...(suspension ? { retryAt: suspension.retryAt, evidenceAfter: suspension.evidenceAfter, reason: suspension.reason } : {}),
    ...(memory ? { failureId: memory.id, condition: memory.condition } : {}) };
}

function linkedFailure(actor: RecoveryActor | undefined, intentId: string): RecoveryFailureMemory | undefined {
  if (!actor) return undefined;
  for (let index = actor.failures.length - 1; index >= 0; index--) {
    const memory = actor.failures[index]!;
    if (intentFromFailure(memory.id) === intentId) return memory;
  }
  return actor.objective && intentFromFailure(actor.objective.id) === intentId ? actor.objective : undefined;
}

export function attachPhase14Arp(sim: Simulation, emit: Emit, detailedActors: ReadonlySet<string>) {
  const { world, recovery, resolver } = sim;
  const diagnostics = recovery.observeDiagnostics(() => {
    const { user, system } = process.cpuUsage();
    return (user + system) / 1000;
  });
  const originalResolve = resolver.resolve, originalPrepare = recovery.prepareFailure;
  const actions = sim.actions as unknown as EvidencePort | undefined;
  const originalEvidence = actions?.checkEvidence, originalFunds = actions?.checkFunds;
  const tracked = new Map<string, Map<string, IntentTrace>>();
  let previousStats = { ...world.recovery?.stats };
  let counters: Record<string, number> = {};
  let reasons: Record<string, number> = {};
  const affected = new Map<string, Set<string>>();
  let evidence: Evidence | undefined;
  let enclosing: readonly CommandProposal[] = [];

  function observeFailure(memory: RecoveryFailureMemory, actor: RecoveryActor, before: RecoveryActor | undefined,
    proposal: CommandProposal, queues: readonly QueueChange[]): void {
    const actorId = actor.actorId, intentId = intentFromFailure(memory.id);
    const queue = queues.find(change => change.actorId === actorId)?.next ?? world.citizens[actorId]?.actionQueue;
    const intent = intentId ? queue?.intents.find(row => row.id === intentId) : undefined;
    const retained = intentId ? tracked.get(actorId)?.get(intentId) : undefined;
    if (retained) { retained.failureId = memory.id; retained.condition = memory.condition; }
    const classification = repetition(memory, before);
    const identified = memory.reason !== 'UNKNOWN_FAILURE';
    increment(counters, 'committedFailures'); increment(counters, classification);
    increment(counters, identified ? 'identifiedPerceivedReason' : 'unknownPerceivedReason');
    increment(reasons, memory.reason);
    let actors = affected.get(memory.reason);
    if (!actors) { actors = new Set(); affected.set(memory.reason, actors); }
    actors.add(actorId);
    emit('arp-failure', { at: memory.at, actorId, proposalId: proposal.id, proposalSource: proposal.source,
      failureId: memory.id, action: memory.action, reason: memory.reason, identifiedPerceivedReason: identified,
      targetId: memory.targetId, level: memory.level, blocker: memory.blocker, retryClass: memory.retryClass,
      condition: memory.condition, repetitions: memory.repetitions, classification, sourceGoalId: memory.sourceGoalId,
      recoveryRootId: actor.objective?.id, arpRetryAt: memory.retryAt, arpNextAt: actor.nextAt, intentId,
      intentState: intent?.state, intentAttempts: intent?.attempts, intentRetryAt: intent?.suspension?.retryAt,
      intentDependencies: intent?.suspension?.dependencies, evidenceAfter: intent?.suspension?.evidenceAfter });
  }

  function committed(proposal: CommandProposal, before: Map<string, RecoveryActor | undefined>, queues: readonly QueueChange[],
    trigger: Evidence | undefined, parent: readonly CommandProposal[]): void {
    const changes: RecoveryChange[] = [];
    let working: RecoveryChange | undefined;
    for (const command of proposal.commands) {
      if (command.type === 'recovery.actor') {
        working = { actor: command.actor, before: before.get(command.actor.actorId), stats: {} };
        changes.push(working);
        before.set(command.actor.actorId, command.actor);
      } else if (command.type === 'recovery.stats') {
        if (working) working.stats[command.key] = (working.stats[command.key] ?? 0) + command.delta;
        else if (command.key === 'failures') increment(counters, 'unattributedFailures', command.delta);
      }
    }
    const at = world.time;
    for (const change of changes) {
      const { actor, stats } = change, actorId = actor.actorId;
      if (stats.failures) {
        const memory = actor.failures.at(-1);
        if (memory && stats.failures === 1) observeFailure(memory, actor, change.before, proposal, queues);
        else increment(counters, 'unattributedFailures', stats.failures);
      }
      const original = rootFailure(change.before), next = rootFailure(actor);
      const outcome = { at, actorId, proposalId: proposal.id, proposalSource: proposal.source,
        failureId: original?.id ?? next?.id, reason: original?.reason ?? next?.reason,
        condition: original?.condition ?? next?.condition, targetId: original?.targetId ?? next?.targetId };
      if (stats.completed) {
        increment(counters, 'arpCompleted', stats.completed);
        const consumed = proposal.commands.flatMap(command => command.type === 'economic.consume' && command.actorId === actorId
          ? [{ goodId: command.goodId, pantry: command.pantry ?? false }] : []);
        emit('arp-outcome', { ...outcome, kind: 'arp-completed', count: stats.completed, consumed });
      }
      if (stats.reactivated) {
        increment(counters, 'arpReactivated', stats.reactivated);
        emit('arp-wake', { ...outcome, kind: 'arp-fingerprint-reactivated', nextAtBefore: change.before?.nextAt, nextAtAfter: actor.nextAt,
          arpRetryAt: original?.retryAt, parent: parent.length === 1 ? parent[0]?.id : undefined });
      } else if (!Object.keys(stats).length && change.before && change.before.nextAt > at && actor.nextAt === at) {
        increment(counters, 'arpAdvancedClockWithoutReactivated');
        emit('arp-wake', { ...outcome, kind: 'arp-advanced-clock-without-reactivated', nextAtBefore: change.before.nextAt,
          nextAtAfter: actor.nextAt, arpRetryAt: original?.retryAt, parent: parent.length === 1 ? parent[0]?.id : undefined });
      }
      if (stats.plans && actor.lastDecision && detailedActors.has(actorId)) {
        emit('arp-attempt', { ...outcome, kind: 'committed-planning-result', decision: actor.lastDecision, nextAt: actor.nextAt,
          routes: actor.subgoals.map(goal => ({ id: goal.id, kind: goal.route?.kind, targetId: goal.route?.targetId, status: goal.status, retryAt: goal.retryAt })) });
      }
    }
    for (const queue of queues) observeQueue(proposal, queue, at, trigger, trigger && parent.length === 1 ? parent[0]?.id : undefined);
  }

  function observeQueue(proposal: CommandProposal, change: QueueChange, at: number, trigger: Evidence | undefined, triggerProposalId?: string): void {
    const { actorId, before, next } = change;
    let active = tracked.get(actorId);
    for (const intent of next?.intents ?? []) {
      const prior = before?.intents.find(row => row.id === intent.id);
      if (prior?.state === intent.state && prior.attempts === intent.attempts && prior.suspension?.retryAt === intent.suspension?.retryAt) continue;
      const stored = active?.get(intent.id);
      const association = linkedFailure(world.recovery?.actors[actorId], intent.id);
      if (intent.priorityTier < 4 || (!stored && !association && prior?.state !== 'suspended'
        && intent.state !== 'suspended' && intent.source !== 'arp')) continue;
      const suspensionTrace = intent.suspension ? trace(intent, association) : prior?.suspension ? trace(prior, association) : trace(intent, association);
      if (intent.suspension || prior?.suspension && !actionTerminal(intent)) {
        if (!active) { active = new Map(); tracked.set(actorId, active); }
        active.set(intent.id, { ...stored, ...suspensionTrace });
      }
      const attempt = { at, actorId, proposalId: proposal.id, proposalSource: proposal.source, intentId: intent.id,
        action: intent.type, source: intent.source, targetId: intent.targetId, goodId: intent.goodId, priorityTier: intent.priorityTier,
        before: prior?.state, after: intent.state, prevAttempts: prior?.attempts, attempts: intent.attempts,
        parentIntentId: intent.parentIntentId, ...stored, ...suspensionTrace };
      if (intent.state === 'suspended') {
        increment(counters, 'intentSuspended');
        emit('arp-outcome', { ...attempt, kind: 'intent-suspended', dependencies: intent.suspension?.dependencies });
      } else if (prior?.state === 'suspended' && !actionTerminal(intent)) {
        increment(counters, 'intentResumed');
        emit('arp-wake', { ...attempt, kind: 'intent-resumed', dependencies: prior.suspension?.dependencies, trigger, triggerProposalId,
          beforeRetryAt: prior.suspension ? at < prior.suspension.retryAt : undefined });
      } else if (actionTerminal(intent)) {
        increment(counters, `intent-${intent.state}`);
        const purchaseTransfers = intent.type !== 'buy-food' ? [] : proposal.commands.flatMap(command => {
          if (command.type === 'food.transfer' && command.toId === actorId && command.fromId === intent.targetId) return [{ goodId: command.goodId, quantity: command.quantity }];
          if (command.type === 'economic.purchase' && command.actorId === actorId && command.businessId === intent.targetId) return [{ goodId: command.goodId, quantity: command.quantity }];
          return [];
        });
        emit('arp-outcome', { ...attempt, kind: 'intent-terminal', purchaseTransfers });
        active?.delete(intent.id);
      } else if (detailedActors.has(actorId)) emit('arp-attempt', { ...attempt, kind: 'intent-transition' });
    }
    for (const id of active?.keys() ?? []) if (!next?.intents.some(intent => intent.id === id)) {
      active!.delete(id);
      increment(counters, 'trackedIntentRemovedWithoutTerminal');
      emit('arp-outcome', { at, actorId, proposalId: proposal.id, intentId: id, kind: 'tracked-intent-removed-without-terminal' });
    }
    if (active && !active.size) tracked.delete(actorId);
  }

  resolver.resolve = (proposals) => {
    // The event bus can trigger another resolve before this call returns. Keep
    // the pre-commit references and the accepted command payload for each call.
    let captures: Map<CommandProposal, Capture> | undefined;
    for (const proposal of proposals) {
      let capture: Capture | undefined;
      for (const command of proposal.commands) {
        const queue = queueCommand(command);
        if (command.type !== 'recovery.actor' && command.type !== 'recovery.stats' && !queue) continue;
        if (!capture) {
          captures ??= new Map();
          capture = { before: new Map(), queues: [] };
          captures.set(proposal, capture);
        }
        if (command.type === 'recovery.actor') capture.before.set(command.actor.actorId, world.recovery?.actors[command.actor.actorId]);
        if (queue) capture.queues.push({ actorId: queue.actorId, before: world.citizens[queue.actorId]?.actionQueue, next: queue.queue });
      }
    }
    const parent = enclosing;
    enclosing = proposals;
    const trigger = evidence;
    try {
      const resolution = originalResolve.call(resolver, proposals);
      for (const [proposal, { before, queues }] of captures ?? []) {
        if (resolution.accepted.includes(proposal.id)) committed(proposal, before, queues, trigger, parent);
      }
      return resolution;
    } finally { enclosing = parent; }
  };

  recovery.prepareFailure = (failure: ActionFailure, staged?: RecoveryActor) => {
    const actor = staged ?? world.recovery?.actors[failure.actorId];
    const duplicateReceipt = recovery.enabled && failure.level >= 4 && (failure.priority === 'HIGH' || failure.priority === 'CRITICAL')
      && (actor?.recentFailureIds.includes(failure.id) ?? false);
    const result = originalPrepare.call(recovery, failure, staged);
    const quote = result.commands.length ? 'failureQuotesProduced' : duplicateReceipt ? 'knownReceiptQuotesSuppressed' : 'otherQuotesSuppressed';
    increment(counters, quote);
    if (detailedActors.has(failure.actorId)) emit('arp-attempt', { kind: 'failure-quote', quote, at: failure.at,
      actorId: failure.actorId, action: failure.action, failureId: failure.id, targetId: failure.perceivedTargetId,
      observable: failure.observableByActor, reason: failure.perceivedReason, retryAt: result.retryAt });
    return result;
  };

  function observeEvidence(trigger: Evidence, run: () => void): void {
    const before = world.citizens[trigger.actorId]?.actionQueue;
    const interested = before?.intents.filter(row => row.state === 'suspended' && row.suspension?.dependencies?.some(dep =>
      trigger.kind === 'funds' ? dep.kind === 'funds' : (dep.kind === 'market-stock' || dep.kind === 'market-open')
        && (trigger.marketId === undefined || dep.targetId === trigger.marketId)));
    if (!interested?.length) { run(); return; }
    const previous = evidence;
    evidence = trigger;
    try { run(); } finally { evidence = previous; }
    const after = world.citizens[trigger.actorId]?.actionQueue;
    const resumed = interested.filter(intent => after?.intents.some(row => row.id === intent.id && row.state === 'planned'));
    // A kept suspension is an observed no-wake. It does not prove that the
    // event could never affect a later decision or that the world lacked stock.
    const result = resumed.length ? 'changed' : 'kept';
    increment(counters, `evidence-${trigger.kind}-${result}`);
    if (detailedActors.has(trigger.actorId)) emit('arp-attempt', { at: world.time, kind: 'dependency-evidence-check', trigger, result,
      waiting: interested.map(row => ({ id: row.id, retryAt: row.suspension?.retryAt, dependencies: row.suspension?.dependencies })),
      resumedIntentIds: resumed.map(row => row.id) });
  }

  if (actions && originalEvidence && originalFunds) {
    actions.checkEvidence = (actorId, marketId, social) => observeEvidence({ kind: social ? 'social' : marketId ? 'market' : 'local-observation', actorId, marketId },
      () => originalEvidence.call(actions, actorId, marketId, social));
    actions.checkFunds = (actorId) => observeEvidence({ kind: 'funds', actorId }, () => originalFunds.call(actions, actorId));
  }

  return {
    interval() {
      const current = { ...world.recovery?.stats };
      const canonicalDelta = Object.fromEntries(Object.entries(current).map(([key, count]) => [key, count - (previousStats[key as keyof RecoveryStats] ?? 0)]));
      previousStats = current;
      const affectedByReason = Object.fromEntries([...affected].map(([reason, actors]) => [reason, actors.size]));
      const result = { canonicalDelta, counters, reasons, affectedByReason, diagnosticCumulative: diagnostics.snapshot(),
        unattributedCanonicalFailures: (canonicalDelta.failures ?? 0) - (counters.committedFailures ?? 0) };
      counters = {}; reasons = {}; affected.clear();
      return result;
    },
    dispose(): void {
      if (actions && originalEvidence && originalFunds) { actions.checkEvidence = originalEvidence; actions.checkFunds = originalFunds; }
      recovery.prepareFailure = originalPrepare;
      resolver.resolve = originalResolve;
      diagnostics.close();
      tracked.clear();
    },
  };
}
