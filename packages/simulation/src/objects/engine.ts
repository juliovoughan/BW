import { actionLevel, isUrbanResident, transitionAction, type ActionLevel, type Citizen, type LifeAction, type LifeResult, type Needs, type ObjectAffordance, type UsableObject, type WorldCommand, type DevelopmentEvidence, type InterruptionCause } from '@blackwater/core';
import type { EngineContext } from '../context';
import { admitDeliberate } from '../actions/deliberate';
import { planWorkPayment } from '../economy';
import { settlePlayerNeeds } from '../player-needs';
import { foodShelfLifeMinutes, freshFoodQuantity, heldFoodIsFresh } from '@blackwater/core';

const TASK_KIND = 'objects.complete';
const clamp = (value: number) => Math.round(Math.max(0, Math.min(100, value)) * 1000) / 1000;
const taskId = (action: LifeAction) => `objects:${action.id}`;
const fail = (reason: string): LifeResult => ({ ok: false, reason });

function npcNeeds(citizen: Citizen, elapsed: number): Needs {
  return {
    hunger: clamp(citizen.needs.hunger + elapsed * 0.07), energy: clamp(citizen.needs.energy - elapsed * 0.025),
    social: clamp(citizen.needs.social - elapsed * 0.018), safety: clamp(citizen.needs.safety + elapsed * 0.08),
  };
}

export type AvailableObjectAffordance = ObjectAffordance & { level: ActionLevel };

/** Generic timed affordances; no renderer, frame timers, or per-object heavy instances. */
export class ObjectEngine {
  private installed = false;
  private readonly subscriptions: (() => void)[] = [];
  constructor(private readonly ctx: EngineContext) {}

  install(): void {
    if (this.installed) return;
    this.installed = true;
    const { scheduler, world, bus } = this.ctx;
    scheduler.register(TASK_KIND, task => {
      if (!task.payload || typeof task.payload !== 'object' || Array.isArray(task.payload)) throw new Error('Invalid object completion task.');
      const { actorId, actionId } = task.payload;
      if (typeof actorId !== 'string' || typeof actionId !== 'string') throw new Error('Invalid object completion actor.');
      const action = world.life?.activeActions[actorId];
      if (action?.id === actionId) {
        const result = this.finish(action, false);
        if (!result.ok) throw new Error(`Object completion failed: ${result.reason}`);
      }
    });
    const existing = new Set(scheduler.pending.map(t => t.id));
    for (const action of Object.values(world.life?.activeActions ?? {})) if (!existing.has(taskId(action))) this.schedule(action);
    this.subscriptions.push(bus.on('citizen.died', event => {
      for (const task of scheduler.pending) if (task.kind === TASK_KIND && task.payload && typeof task.payload === 'object' && !Array.isArray(task.payload) && task.payload.actorId === event.citizenId) scheduler.cancel(task.id);
    }));
    this.subscriptions.push(bus.on('entity.moved', event => {
      const action = world.life?.activeActions[event.actorId];
      const object = action && world.life?.objects[action.objectId];
      if (object && (event.to.regionId !== object.position.regionId || Math.hypot(event.to.x - object.position.x, event.to.y - object.position.y) > 35)) this.cancel(event.actorId, 'movement');
    }));
  }

  dispose(): void { for (const unsubscribe of this.subscriptions.splice(0)) unsubscribe(); this.installed = false; }

  nearby(actorId: string, radius = 100): UsableObject[] {
    if (!Number.isFinite(radius) || radius < 0) throw new RangeError('Object radius must be finite and nonnegative.');
    const actor = this.actor(actorId);
    if (!actor) return [];
    return Object.values(this.ctx.world.life?.objects ?? {}).filter(o => o.position.regionId === actor.position.regionId && Math.hypot(o.position.x - actor.position.x, o.position.y - actor.position.y) <= radius).map(o => structuredClone(o));
  }

  available(actorId: string, objectId: string): AvailableObjectAffordance[] {
    const life = this.ctx.world.life, object = life?.objects[objectId];
    if (!life || !object) return [];
    return (life.objectDefinitions[object.definitionId]?.actions ?? [])
      .filter(action => !this.unavailableReason(actorId, object, action))
      .map(action => ({ ...structuredClone(action), level: actionLevel(action.kind) }))
      .sort((a, b) => b.level - a.level);
  }

  use(actorId: string, objectId: string, affordanceId: string, queueStart?: (endsAt: number) => WorldCommand): LifeResult {
    const { world, resolver } = this.ctx;
    if (hasActionFoundation(world.simulationConfig?.workload) && Object.hasOwn(world.citizens, actorId) && !queueStart) {
      return fail('Submit NPC object interactions through the action queue.');
    }
    const life = world.life, object = life?.objects[objectId];
    const affordance = object && life?.objectDefinitions[object.definitionId]?.actions.find(a => a.id === affordanceId);
    if (!life || !object || !affordance) return fail('Objeto ou ação desconhecidos.');
    const reason = this.unavailableReason(actorId, object, affordance);
    if (reason) return fail(reason);
    if (actorId === world.player.id && world.simulationConfig?.deliberateActionQueue) {
      const admitted = admitDeliberate(world, { actorId, type: 'use-object', source: 'player', priorityTier: actionLevel(affordance.kind),
        utilityScore: 0, targetId: objectId, affordanceId });
      if (!admitted) return fail('Another action owns this player’s queue.');
      queueStart = end => admitted.command(admitted.start(end));
    }
    if (actorId === world.player.id) settlePlayerNeeds(this.ctx);
    const duration = affordance.kind === 'work' ? Math.min(affordance.durationMinutes, this.remainingShift(actorId)) : affordance.durationMinutes;
    const action: LifeAction = { id: `action:${actorId}:${world.time}:${world.nextId}`, actorId, objectId, affordanceId, kind: affordance.kind, startedAt: world.time, endsAt: world.time + duration };
    const commands: WorldCommand[] = [
      { type: 'object.reserve', objectId, actorId, until: action.endsAt },
      { type: 'action.start', action },
      ...Object.entries(affordance.goodsCost).filter(([goodId]) => !(life.foodShelfLife && affordance.kind === 'eat' && foodShelfLifeMinutes(world, goodId)))
        .map(([goodId, quantity]): WorldCommand => ({ type: 'goods.adjust', ownerId: actorId, goodId, delta: -quantity, reason: `Preparing ${affordance.kind}: ${action.id}` })),
    ];
    if (affordance.feeCents) commands.push({ type: 'money.transfer', from: this.actor(actorId)!.accountId, to: this.payee(object)!, amountCents: affordance.feeCents, reason: `Object access: ${action.id}` });
    const citizen = world.citizens[actorId];
    if (citizen) commands.push({ type: 'citizen.update', citizenId: actorId, patch: {
      needs: npcNeeds(citizen, Math.max(0, world.time - citizen.lastUpdateAt)), lastUpdateAt: world.time, nextDecisionAt: action.endsAt,
      activity: { kind: 'idle', startedAt: world.time, until: action.endsAt },
    } });
    commands.push({ type: 'log.add', entry: { type: 'object.action.started', message: `${affordance.kind}: ${affordance.label}`, entityIds: [actorId, objectId], important: false } });
    if (queueStart) commands.push(queueStart(action.endsAt));
    const resolution = resolver.resolve([{ id: `start:${action.id}`, source: 'objects', priority: 60, commands }]);
    if (resolution.rejected.length) return fail(resolution.rejected[0]!.reason);
    this.schedule(action);
    return { ok: true, actionId: action.id, durationMinutes: duration };
  }

  cancel(actorId: string, cause: InterruptionCause = 'system'): LifeResult {
    const action = this.ctx.world.life?.activeActions[actorId];
    if (!action) return fail('Não existe ação em curso.');
    if (!['voluntary', 'weather', 'movement', 'system'].includes(cause)) return fail('Causa de interrupção desconhecida.');
    return this.finish(action, true, cause);
  }

  private finish(action: LifeAction, interrupted: boolean, cause: InterruptionCause = 'system'): LifeResult {
    const { world, resolver, scheduler } = this.ctx;
    const life = world.life;
    const object = life?.objects[action.objectId];
    const affordance = object && life?.objectDefinitions[object.definitionId]?.actions.find(a => a.id === action.affordanceId);
    if (!life || !object || !affordance || life.activeActions[action.actorId]?.id !== action.id) return fail('A ação já terminou ou o objeto deixou de existir.');
    const actor = this.actor(action.actorId);
    if (!actor) return fail('O participante não está disponível.');
    if (!interrupted && world.time < action.endsAt) return fail('A ação ainda não terminou.');
    if (!interrupted && !heldFoodIsFresh(world, action.id)) { interrupted = true; cause = 'system'; }
    if (action.actorId === world.player.id) settlePlayerNeeds(this.ctx);
    const elapsed = Math.max(0, Math.min(world.time, action.endsAt) - action.startedAt);
    const fraction = interrupted ? elapsed / (action.endsAt - action.startedAt) : 1;
    const foodInterrupted = interrupted && affordance.kind === 'eat';
    const needs = world.citizens[action.actorId] ? npcNeeds(world.citizens[action.actorId]!, elapsed) : { ...world.player.needs };
    if (!foodInterrupted) for (const key of Object.keys(affordance.needDeltas) as (keyof Needs)[]) needs[key] = clamp(needs[key] + affordance.needDeltas[key]! * fraction);
    const commands: WorldCommand[] = [{ type: 'action.finish', actorId: action.actorId, actionId: action.id, status: interrupted ? 'interrupted' : 'completed' }];
    if (foodInterrupted) {
      for (const [goodId, quantity] of Object.entries(affordance.goodsCost)) if (!(life.foodShelfLife && foodShelfLifeMinutes(world, goodId))) {
        commands.push({ type: 'goods.adjust', ownerId: action.actorId, goodId, delta: quantity, reason: `Meal interrupted before consumption: ${action.id}` });
      }
    } else {
      const quantity = Object.values(affordance.goodsCost).reduce((a, b) => a + b, 0);
      if (quantity) commands.push({ type: 'life.stats', key: 'consumed', delta: quantity });
    }
    if (action.kind === 'work') commands.push(...planWorkPayment(world, action.actorId, action.startedAt, Math.min(world.time, action.endsAt)));
    if (life.development) {
      const evidence = (suffix: string, data: Omit<DevelopmentEvidence, 'id' | 'actorId' | 'at'>): void => {
        commands.push({ type: 'development.record', evidence: { id: `${action.id}:${suffix}`, actorId: action.actorId, at: world.time, ...data } });
      };
      if (elapsed > 0 && (action.kind === 'work' || action.kind === 'read')) evidence('practice', {
        kind: 'practice', targetId: action.kind === 'work' ? 'service' : 'study', minutes: elapsed, ...(interrupted ? { cause } : {}),
      });
      if (!interrupted && (action.kind === 'work' || action.kind === 'read')) evidence('personality', {
        kind: 'personality.support', targetId: action.kind === 'work' ? 'diligent' : 'curious',
      });
      const workplace = object.buildingId ? world.buildings[object.buildingId] : undefined;
      if (action.kind === 'work' && workplace && workplace.position.regionId === actor.position.regionId) {
        if (!interrupted) evidence('social', { kind: 'social.support', targetId: 'reliable', communityId: workplace.position.regionId, institutionId: workplace.id });
        else if (cause === 'voluntary') {
          evidence('personality', { kind: 'personality.contradict', targetId: 'diligent', cause });
          evidence('social', { kind: 'social.contradict', targetId: 'reliable', communityId: workplace.position.regionId, institutionId: workplace.id, cause });
        }
      }
    }
    if (action.actorId === world.player.id) commands.push({ type: 'player.needs', needs });
    else commands.push({ type: 'citizen.update', citizenId: action.actorId, patch: { needs, lastUpdateAt: world.time, nextDecisionAt: world.time, activity: { kind: 'idle', startedAt: world.time, until: world.time } } });
    const queue = action.actorId === world.player.id ? world.player.actionQueue : world.citizens[action.actorId]?.actionQueue;
    const intent = queue?.intents.find(intent => intent.state === 'active' && intent.type === 'use-object' && intent.startedAt === action.startedAt);
    if (queue && intent) commands.push({ type: 'action.queue', actorId: action.actorId,
      queue: transitionAction(queue, intent.id, { state: interrupted ? 'cancelled' : 'completed' }, world.time) });
    commands.push({ type: 'log.add', entry: { type: interrupted ? 'object.action.interrupted' : 'object.action.completed', message: `${action.kind}: ${affordance.label}${interrupted ? ` (${cause})` : ''}`, entityIds: [action.actorId, object.id], important: false } });
    const resolution = resolver.resolve([{ id: `finish:${action.id}`, source: 'objects', priority: 60, commands }]);
    if (resolution.rejected.length) return fail(resolution.rejected[0]!.reason);
    scheduler.cancel(taskId(action));
    return { ok: true, actionId: action.id, durationMinutes: elapsed };
  }

  private schedule(action: LifeAction): void {
    this.ctx.scheduler.schedule({ id: taskId(action), kind: TASK_KIND, dueAt: Math.max(this.ctx.world.time, action.endsAt), priority: 60,
      payload: { actorId: action.actorId, actionId: action.id }, maxInterval: Math.max(1, action.endsAt - action.startedAt), estimatedCost: 0.1 });
  }

  private actor(actorId: string) { const { world } = this.ctx; return actorId === world.player.id ? world.player : world.citizens[actorId]?.alive && isUrbanResident(world, actorId) ? world.citizens[actorId] : undefined; }
  private payee(object: UsableObject): string | undefined {
    const { world } = this.ctx;
    if (object.buildingId) return world.buildings[object.buildingId]?.accountId;
    if (object.ownerId) return this.actor(object.ownerId)?.accountId;
    return undefined;
  }

  private remainingShift(actorId: string): number {
    const { world } = this.ctx, job = world.life?.jobs[actorId];
    if (!job) return 0;
    const minute = world.time % 1440;
    if (job.startMinute < job.endMinute) return minute >= job.startMinute && minute < job.endMinute ? job.endMinute - minute : 0;
    return minute >= job.startMinute ? 1440 - minute + job.endMinute : minute < job.endMinute ? job.endMinute - minute : 0;
  }

  private unavailableReason(actorId: string, object: UsableObject, affordance: ObjectAffordance): string | undefined {
    const { world } = this.ctx, life = world.life!, actor = this.actor(actorId);
    if (!actor || actor.age < 18) return 'Apenas participantes adultos disponíveis podem utilizar objetos.';
    if (life.activeActions[actorId]) return 'Já existe uma ação em curso.';
    const citizen = world.citizens[actorId];
    if (citizen && citizen.activity.kind !== 'idle') return 'O cidadão está ocupado na sua rotina.';
    if (object.condition <= 0) return 'O objeto não está funcional.';
    if (actor.position.regionId !== object.position.regionId || Math.hypot(actor.position.x - object.position.x, actor.position.y - object.position.y) > 35) return 'Aproxima-te do objeto (até 35 m).';
    if (Object.values(life.activeActions).some(a => a.objectId === object.id) || object.reservedBy && object.reservedBy !== actorId && (object.reservedUntil ?? 0) > world.time) return 'O objeto está ocupado.';
    const building = object.buildingId ? world.buildings[object.buildingId] : undefined;
    const homeId = life.profiles[actorId]?.homeId ?? citizen?.homeId;
    if (building?.kind === 'home' && homeId !== building.id) return 'Este objeto pertence a outra residência.';
    if (affordance.ownerOnly && object.ownerId && object.ownerId !== actorId) return 'Não tens acesso a este objeto.';
    if (affordance.kind === 'work' && (life.jobs[actorId]?.workplaceId !== object.buildingId || !this.remainingShift(actorId))) return 'É necessário um contrato e um turno de trabalho ativo.';
    for (const [good, quantity] of Object.entries(affordance.goodsCost)) if (freshFoodQuantity(world, actorId, good) < quantity) return `Falta o recurso: ${good}.`;
    if (affordance.feeCents && (!this.payee(object) || this.payee(object) === actor.accountId || world.accounts[actor.accountId]!.balanceCents < affordance.feeCents)) return 'Não é possível pagar a utilização.';
    return undefined;
  }
}
import { hasActionFoundation } from '@blackwater/core';
