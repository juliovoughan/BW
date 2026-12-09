import { actionTerminal, freshFoodQuantity, pantryInventoryId, planJourney, isUrbanResident, getActorSkillLevel, type ActionRequest, type Citizen, type IntentSource, type LifeResult, type PersonalGoal, type PlannedAction, type Position, type WorldCommand } from '@blackwater/core';
import type { EngineContext } from '../context';
import type { ObjectEngine } from '../objects';
import type { EconomyEngine, EmploymentEngine } from '../economy';
import { deferredFoodPurchase } from '../food/retry';
import { KnowledgeView } from '../actions/knowledge';
import type { ActorActionRequests } from '../actions/requests';

export interface AutonomySocialPort {
  requestAdvice(actorId: string, sourceId: string, workplaceId?: string): LifeResult;
  discoverJob(actorId: string, workplaceId: string, source?: IntentSource): LifeResult;
  encounter(a: string, b: string, kind?: 'conversation' | 'career' | 'help' | 'conflict'): LifeResult;
  knowsJob(actorId: string, workplaceId: string): boolean;
  jobKnowledge(actorId: string, workplaceId: string): { factId: string; minimumLevel: number; roleId: string; certainty: number; sourceId?: string } | undefined;
}
export interface AutonomyServices { society: AutonomySocialPort; objects: ObjectEngine; employment: EmploymentEngine; economy?: EconomyEngine; actionRequests?: ActorActionRequests }
export interface ActionOutcome { nextAt: number; reason: string; outcome: string; started?: boolean; failed?: boolean }
const distance = (a: Position, b: Position) => Math.hypot(a.x - b.x, a.y - b.y);
const DAY = 1440;

/** Short action executors use the same navigation, commerce and object services as other citizens. */
export class AutonomyActions {
  private readonly workplaces = new Map<string, string[]>();
  private readonly buckets = new Map<string, Set<string>>();
  private readonly actorBucket = new Map<string, string>();
  constructor(private readonly ctx: EngineContext, private readonly services: AutonomyServices) {
    this.refreshWorkplaces();
    for (const actor of Object.values(ctx.world.citizens)) this.moved(actor.id);
  }
  refreshWorkplaces(): void {
    const { world } = this.ctx; this.workplaces.clear();
    for (const building of Object.values(world.buildings).sort((a, b) => a.id.localeCompare(b.id))) if (building.kind !== 'home' && building.jobs > 0) {
      const ids = this.workplaces.get(building.position.regionId) ?? []; ids.push(building.id); this.workplaces.set(building.position.regionId, ids);
    }
  }
  moved(id: string): void {
    const previous = this.actorBucket.get(id); if (previous) { const members = this.buckets.get(previous); members?.delete(id); if (!members?.size) this.buckets.delete(previous); }
    const actor = this.ctx.world.citizens[id]; if (!actor?.alive || !isUrbanResident(this.ctx.world, id)) { this.actorBucket.delete(id); return; }
    const key = this.bucket(actor.position), ids = this.buckets.get(key) ?? new Set<string>(); ids.add(id); this.buckets.set(key, ids); this.actorBucket.set(id, key);
  }
  private bucket(p: Position, x = Math.floor(p.x / 140), y = Math.floor(p.y / 140)): string { return `${p.regionId}:${x}:${y}`; }
  private mentor(actor: Citizen, workplaceId: string): Citizen | undefined {
    const ids = new Set<string>(), p = actor.position, x = Math.floor(p.x / 140), y = Math.floor(p.y / 140);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const id of this.buckets.get(this.bucket(p, x + dx, y + dy)) ?? []) ids.add(id);
    const { world } = this.ctx, workplace = world.buildings[workplaceId]!, contacts = world.society?.actors[actor.id]?.contacts;
    return [...ids].sort().slice(0, 64).map(id => world.citizens[id]!).filter(other => other.id !== actor.id && other.alive && isUrbanResident(world, other.id) && !['walking', 'sleeping', 'sheltering'].includes(other.activity.kind) && !world.life?.activeActions[other.id] && distance(actor.position, other.position) <= (world.society?.settings.interactionRadius ?? 80) && getActorSkillLevel(world, other.id, 'service') >= 2 && (this.services.society.knowsJob(other.id, workplaceId) || other.position.regionId === workplace.position.regionId && distance(other.position, workplace.position) <= 80))
      .sort((a, b) => (contacts?.[b.id]?.trust ?? 0) - (contacts?.[a.id]?.trust ?? 0) || distance(actor.position, a.position) - distance(actor.position, b.position) || (a.id < b.id ? -1 : 1))[0];
  }
  private commit(commands: WorldCommand[], id: string): LifeResult {
    const { world, resolver } = this.ctx;
    const result = resolver.resolve([{ id: `autonomy-action:${id}:${world.time}:${world.revision}`, source: 'autonomy', priority: 55, commands }]);
    return result.rejected.length ? { ok: false, reason: result.rejected[0]!.reason } : { ok: true };
  }
  private travel(actor: Citizen, goal: PersonalGoal, action: PlannedAction, to: Position, targetId: string): ActionOutcome {
    const { world } = this.ctx;
    if (this.services.actionRequests) return this.enqueue(actor, goal, action, { type: 'travel', targetId, destination: to, purpose: 'training', priorityTier: action.kind === 'seek-advice' ? 3 : 4 });
    if (world.mobility) {
      const plan = planJourney(world, actor.id, to, world.life?.markets[targetId] ? 'shop' : 'training', targetId);
      if (!plan.ok) return { nextAt: world.time + 60, reason: plan.reason ?? 'No feasible regional route', outcome: 'travel-blocked' };
      const result = this.commit(plan.commands, `travel:${actor.id}`);
      return { nextAt: world.time + (result.ok ? plan.durationMinutes + 1 : 60),
        reason: result.ok ? `Travelling to ${targetId}; paid route ETA ${plan.durationMinutes} logical minutes.` : result.reason!,
        outcome: result.ok ? 'travel-started' : 'travel-blocked', started: result.ok };
    }
    const hazard = world.regions[actor.position.regionId]!;
    const speed = hazard.weather.condition === 'storm' || hazard.flood > 0.6 ? 42 : 78;
    const duration = Math.max(1, Math.ceil(distance(actor.position, to) / speed));
    const result = this.commit([{ type: 'citizen.update', citizenId: actor.id, patch: { activity: { kind: 'walking', startedAt: world.time, until: world.time + duration, targetId, destination: { ...to } }, nextDecisionAt: world.time + duration } }], `travel:${actor.id}`);
    return { nextAt: world.time + (result.ok ? duration + 1 : 60), reason: result.ok ? `Travelling to ${targetId}; estimated ${duration} logical minutes.` : result.reason!, outcome: result.ok ? 'travel-started' : 'travel-blocked', started: result.ok };
  }
  private complete(goal: PersonalGoal, action: PlannedAction, reason: string): ActionOutcome {
    const now = this.ctx.world.time; action.startedAt ??= now; action.status = 'completed'; action.completedAt = now;
    goal.step++; goal.progress = goal.plan.length ? goal.step / goal.plan.length : 1;
    if (goal.step === goal.plan.length) { goal.status = 'completed'; goal.completedAt = now; goal.progress = 1; }
    return { nextAt: now + 1, reason, outcome: goal.status === 'completed' ? 'goal-completed' : 'step-completed' };
  }
  private enqueue(actor: Citizen, goal: PersonalGoal, action: PlannedAction,
    details: Omit<ActionRequest, 'actorId' | 'source' | 'utilityScore' | 'deadline'>): ActionOutcome {
    const now = this.ctx.world.time;
    const previous = actor.actionQueue?.intents.find(intent => intent.id === action.referenceId && intent.type === details.type);
    if (previous && !actionTerminal(previous)) return {
      nextAt: Math.max(now + 1, previous.suspension?.retryAt ?? previous.endsAt ?? now + 30),
      reason: 'The shared action queue retains this request.', outcome: 'intent-pending',
    };
    if (previous && previous.state !== 'completed') {
      delete action.referenceId;
      return { nextAt: now + 60, reason: 'The previous action ended without completing the objective.', outcome: 'intent-ended' };
    }
    const result = this.services.actionRequests!.request({ actorId: actor.id, source: 'personal-goal', utilityScore: goal.utility,
      ...(goal.expiresAt === undefined ? {} : { deadline: goal.expiresAt }), ...details });
    if (!result.intentId) return { nextAt: now + 30, reason: 'The action queue could not admit this request.', outcome: 'intent-not-admitted' };
    action.referenceId = result.intentId; action.startedAt ??= now; action.status = 'running';
    return { nextAt: now + 30, reason: 'Submitted the objective action to the shared queue.', outcome: 'intent-pending', started: result.outcome === 'created' };
  }
  private chooseWorkplace(actor: Citizen): string | undefined {
    const { world } = this.ctx;
    const existing = world.life?.jobs[actor.id]?.workplaceId; if (existing && world.buildings[existing]) return existing;
    const knowledge = this.services.actionRequests && new KnowledgeView(world, actor);
    return (this.workplaces.get(actor.position.regionId) ?? []).map(id => world.buildings[id]!).filter(building => knowledge
      ? this.services.society.knowsJob(actor.id, building.id) || knowledge.observes(building.position)
      : building.employees.length + (world.life?.jobs[world.player.id]?.workplaceId === building.id ? 1 : 0) < building.jobs)
      .sort((a, b) => distance(actor.position, a.position) - distance(actor.position, b.position) || (a.id < b.id ? -1 : 1))[0]?.id;
  }
  private nextShift(actor: Citizen): number {
    const now = this.ctx.world.time, start = this.ctx.world.life?.jobs[actor.id]?.startMinute ?? 480;
    return Math.floor(now / DAY) * DAY + start + (now % DAY >= start ? DAY : 0);
  }
  execute(actor: Citizen, goal: PersonalGoal): ActionOutcome {
    const { world } = this.ctx, now = world.time, action = goal.plan[goal.step];
    if (!action) return { nextAt: now + DAY, reason: 'No remaining action is available.', outcome: 'invalid-plan', failed: true };
    if (goal.kind === 'career' && world.life?.jobs[actor.id]?.roleId === 'qualified-service') {
      for (const remaining of goal.plan.slice(goal.step)) { remaining.startedAt ??= now; remaining.status = 'completed'; remaining.completedAt = now; }
      goal.step = goal.plan.length; goal.progress = 1; goal.status = 'completed'; goal.completedAt = now;
      return { nextAt: now + 1, reason: 'The qualified employment objective is already fulfilled.', outcome: 'goal-completed' };
    }
    if (goal.kind === 'career' || goal.kind === 'learn-service') {
      if (goal.targetId === undefined) {
        const targetId = this.chooseWorkplace(actor);
        // A targetless Phase 13 goal must not reserve a property position
        // that the portable save will omit before the target is discovered.
        if (targetId !== undefined || world.simulationConfig?.workload !== 'phase13') goal.targetId = targetId;
      }
      if (!goal.targetId) return { nextAt: now + DAY, reason: 'No accessible local workplace currently has a vacancy.', outcome: 'waiting-opportunity' };
      for (const step of goal.plan) if (step.kind !== 'meet-contact') step.targetId = goal.targetId;
      const workplace = world.buildings[goal.targetId];
      if (!workplace || workplace.kind === 'home') return { nextAt: now + DAY, reason: 'The target workplace no longer exists.', outcome: 'invalid-target', failed: true };
      if (action.kind === 'visit-workplace') {
        if (actor.position.regionId !== workplace.position.regionId || distance(actor.position, workplace.position) > 60) return this.travel(actor, goal, action, workplace.position, workplace.id);
        const found = this.services.society.discoverJob(actor.id, workplace.id, 'personal-goal');
        if (!found.ok) return { nextAt: now + 60, reason: found.reason ?? 'No credible vacancy information was found.', outcome: 'discovery-blocked' };
        return this.complete(goal, action, 'Read a real local vacancy and its qualification requirement.');
      }
      if (action.kind === 'seek-advice') {
        if (actor.position.regionId !== workplace.position.regionId || distance(actor.position, workplace.position) > 80) return this.travel(actor, goal, action, workplace.position, workplace.id);
        const mentor = this.mentor(actor, workplace.id);
        if (!mentor) return { nextAt: now % DAY < 480 || now % DAY >= 960 ? this.nextShift(actor) + 30 : now + 120, reason: 'Seeking a nearby available experienced citizen; no distant knowledge was assumed.', outcome: 'waiting-mentor' };
        // The adviser may read the same posting only when genuinely present at it.
        if (!this.services.society.knowsJob(mentor.id, workplace.id)) this.services.society.discoverJob(mentor.id, workplace.id, 'social');
        const meeting = this.services.society.requestAdvice(actor.id, mentor.id, workplace.id);
        if (!meeting.ok) return { nextAt: now + 60, reason: meeting.reason ?? 'The adviser is currently unavailable.', outcome: 'meeting-blocked' };
        action.referenceId = mentor.id;
        return { ...this.complete(goal, action, `Discussed professional preparation with ${mentor.name}.`), started: true };
      }
      if (!this.services.society.knowsJob(actor.id, workplace.id)) {
        goal.step = 0; goal.progress = 0;
        for (const step of goal.plan) { step.status = 'pending'; delete step.startedAt; delete step.completedAt; }
        return { nextAt: now + 1, reason: 'Qualification information is missing; rechecking the public posting.', outcome: 'replanned' };
      }
      const knowledge = this.services.society.jobKnowledge(actor.id, workplace.id);
      if (!knowledge || knowledge.certainty < 0.5 || knowledge.roleId !== 'qualified-service') return { nextAt: now + DAY, reason: 'Available information is uncertain or refers to another role.', outcome: 'waiting-credible-information' };
      if (action.kind === 'practice-service') {
        if (getActorSkillLevel(world, actor.id, 'service') >= knowledge.minimumLevel) return this.complete(goal, action, 'Actual service experience satisfies the known qualification requirement.');
        if (!world.life?.jobs[actor.id]) {
          if (world.simulationConfig?.deliberateActionQueue && (actor.position.regionId !== workplace.position.regionId || distance(actor.position, workplace.position) > 80)) {
            return this.travel(actor, goal, action, workplace.position, workplace.id);
          }
          const hired = this.services.employment.apply(actor.id, workplace.id, 'entry-service', 'personal-goal');
          if (!hired.ok) return { nextAt: now + DAY, reason: hired.reason ?? 'An entry position is unavailable.', outcome: 'entry-blocked' };
          action.startedAt ??= now; action.status = 'running';
        }
        const current = world.citizens[actor.id]!, contract = world.life!.jobs[actor.id]!;
        const workstation = world.life!.objects[`object:${contract.workplaceId}:workstation`];
        const minute = now % DAY, onShift = contract.startMinute < contract.endMinute ? minute >= contract.startMinute && minute < contract.endMinute : minute >= contract.startMinute || minute < contract.endMinute;
        if (workstation && current.activity.kind === 'idle' && onShift && current.position.regionId === workstation.position.regionId && distance(current.position, workstation.position) <= 35) {
          if (this.services.actionRequests) return this.enqueue(current, goal, action, { type: 'use-object', targetId: workstation.id, affordanceId: 'work', priorityTier: 4 });
          const result = this.services.objects.use(actor.id, workstation.id, 'work');
          if (result.ok) { action.status = 'running'; action.startedAt ??= now; action.referenceId = result.actionId; return { nextAt: now + result.durationMinutes! + 1, reason: 'Practising service through a real paid workstation action.', outcome: 'practice-started', started: true }; }
        }
        action.status = 'running'; action.startedAt ??= now;
        return { nextAt: onShift ? now + 60 : this.nextShift(current) + 1, reason: 'Entry employment provides real service practice through the normal work routine.', outcome: 'waiting-practice' };
      }
      if (action.kind === 'apply-qualified') {
        if (getActorSkillLevel(world, actor.id, 'service') < knowledge.minimumLevel) {
          goal.step = Math.max(0, goal.plan.findIndex(step => step.kind === 'practice-service')); goal.progress = goal.step / goal.plan.length;
          const training = goal.plan[goal.step]!; training.status = 'pending'; delete training.completedAt;
          return { nextAt: now + 1, reason: 'Disuse lowered the skill before hiring; resuming the existing training plan.', outcome: 'training-resumed' };
        }
        if (actor.position.regionId !== workplace.position.regionId || distance(actor.position, workplace.position) > 80) return this.travel(actor, goal, action, workplace.position, workplace.id);
        const employedHere = world.life?.jobs[actor.id]?.workplaceId === workplace.id;
        const occupied = workplace.employees.length + (world.life?.jobs[world.player.id]?.workplaceId === workplace.id ? 1 : 0) - (employedHere ? 1 : 0);
        if (occupied >= workplace.jobs) return { nextAt: now + DAY, reason: 'The qualified vacancy is no longer available; preserving the current contract.', outcome: 'waiting-vacancy' };
        const atomic = world.simulationConfig?.deliberateActionQueue === true;
        if (!atomic && world.life?.jobs[actor.id]) { const quit = this.services.employment.quit(actor.id); if (!quit.ok) return { nextAt: now + 60, reason: quit.reason!, outcome: 'contract-busy' }; }
        const result = this.services.employment.apply(actor.id, workplace.id, 'qualified-service', 'personal-goal', atomic);
        if (!result.ok) return { nextAt: now + 60, reason: result.reason ?? 'Qualified application failed.', outcome: 'application-blocked' };
        return { ...this.complete(goal, action, 'Obtained qualified employment after meeting actual requirements.'), started: true };
      }
    }
    if (action.kind === 'meet-contact') {
      const targetId = goal.targetId, other = targetId ? world.citizens[targetId] : undefined;
      const settled = this.services.actionRequests && actor.actionQueue?.intents.some(intent => intent.id === action.referenceId && intent.type === 'socialize' && intent.state === 'completed');
      if (settled) return this.complete(goal, action, 'The queued local conversation completed.');
      if (this.services.actionRequests) {
        if (!targetId || !world.society?.actors[actor.id]?.contacts[targetId]) return { nextAt: now + DAY, reason: 'The resident has no known contact attached to this objective.', outcome: 'waiting-contact' };
        if (!other?.alive || !isUrbanResident(world, other.id) || !new KnowledgeView(world, actor).observes(other.position)) return {
          nextAt: now + 180, reason: 'Waiting for a real local opportunity to meet the known contact.', outcome: 'contact-not-present',
        };
        return this.enqueue(actor, goal, action, { type: 'socialize', targetId, priorityTier: 2 });
      }
      if (!other?.alive || !isUrbanResident(world, other.id) || !targetId || !world.society?.actors[actor.id]?.contacts[targetId]) return { nextAt: now + DAY, reason: 'No living known contact is eligible; strangers are not assumed to be known.', outcome: 'waiting-contact' };
      if (other.position.regionId !== actor.position.regionId || distance(actor.position, other.position) > 100) return { nextAt: now + 180, reason: 'Waiting for a real local opportunity to meet the known contact.', outcome: 'contact-not-present' };
      const met = this.services.society.encounter(actor.id, other.id, 'conversation');
      return met.ok ? { ...this.complete(goal, action, `Maintained contact with ${other.name}.`), started: true } : { nextAt: now + 120, reason: met.reason!, outcome: 'contact-busy' };
    }
    if (action.kind === 'buy-food') {
      if (this.services.actionRequests) {
        const owned = freshFoodQuantity(world, actor.id, 'bread') + freshFoodQuantity(world, pantryInventoryId(actor.id, actor.homeId), 'bread');
        if (owned >= 3) return this.complete(goal, action, 'The resident owns the required fresh food.');
        const markets = new KnowledgeView(world, actor).knownFoodMarkets().sort((a, b) => distance(actor.position, a.position) - distance(actor.position, b.position)
          || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        const previous = actor.actionQueue?.intents.find(intent => intent.id === action.referenceId && intent.type === 'buy-food' && !actionTerminal(intent));
        const marketId = previous?.targetId ?? markets.find(market => goal.targetId === undefined || goal.targetId === market.id)?.id;
        if (!marketId) return { nextAt: now + 120, reason: 'No local food provider is known to this resident.', outcome: 'market-unavailable' };
        return this.enqueue(actor, goal, action, { type: 'buy-food', targetId: marketId, goodId: 'bread', quantity: 3 - owned, priorityTier: 4 });
      }
      const pantry = world.life?.inventories[actor.id]?.bread ?? 0;
      if (pantry >= 3) return this.complete(goal, action, 'The pantry contains the required real food.');
      if (!this.services.economy) return { nextAt: now + DAY, reason: 'Commerce integration is unavailable.', outcome: 'commerce-unavailable' };
      const markets = Object.values(world.life?.markets ?? {}).filter(m => world.buildings[m.buildingId]?.position.regionId === actor.position.regionId).sort((a, b) => distance(actor.position, world.buildings[a.buildingId]!.position) - distance(actor.position, world.buildings[b.buildingId]!.position) || (a.buildingId < b.buildingId ? -1 : 1));
      const market = markets[0], building = market ? world.buildings[market.buildingId] : undefined;
      if (!market || !building) return { nextAt: now + DAY, reason: 'No local market is known.', outcome: 'market-unavailable' };
      const deferred = deferredFoodPurchase(world, actor, building.id);
      if (deferred) return { nextAt: Math.max(now + 30, deferred.retryAt),
        reason: 'The ordinary food routine is already responsible for retrying at this market.', outcome: 'waiting-food-retry' };
      if (distance(actor.position, building.position) > 60) return this.travel(actor, goal, action, building.position, building.id);
      const quantity = Math.min(3 - pantry, world.life!.inventories[building.id]?.bread ?? 0, Math.floor(world.accounts[actor.accountId]!.balanceCents / (market.prices.bread ?? Infinity)));
      if (quantity <= 0) return { nextAt: now + DAY, reason: 'The purchase requires available stock and sufficient existing funds.', outcome: 'purchase-blocked' };
      const purchase = this.services.economy.buy(actor.id, building.id, 'bread', quantity);
      if (!purchase.ok) return { nextAt: now + 120, reason: purchase.reason!, outcome: 'purchase-blocked' };
      if ((world.life!.inventories[actor.id]?.bread ?? 0) >= 3) return { ...this.complete(goal, action, 'Bought finite food with existing money.'), started: true };
      return { nextAt: now + DAY, reason: 'Part of the food requirement was purchased; waiting for the remaining stock.', outcome: 'partially-provisioned', started: true };
    }
    return { nextAt: now + DAY, reason: 'The plan contains an unsupported action.', outcome: 'unsupported-action', failed: true };
  }
}
