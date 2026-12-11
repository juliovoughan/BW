import { organizationById, reservedImmigrationJobs, getSkillLevel, type IntentSource, type LifeResult, type WorldCommand } from '@blackwater/core';
import { commitDeliberate } from '../actions/deliberate';
import type { EngineContext } from '../context';
import { actorFor, planWorkPayment } from './planning';
import { employmentRoles } from './roles';

/** Entry-level service contracts and independently scheduled recurring bills. */
export class EmploymentEngine {
  private installed = false;
  private unsubscribe?: () => void;
  constructor(private readonly ctx: EngineContext) {}
  install(): void {
    if (this.installed || !this.ctx.world.life) return;
    this.installed = true;
    const { scheduler, world } = this.ctx, life = world.life!;
    scheduler.register('economy.expense', task => {
      if (typeof task.payload !== 'string') throw new Error('Invalid expense task.');
      const expense = world.life?.expenses[task.payload];
      if (!expense || organizationById(world, expense.actorId)) return;
      if (expense.nextDueAt > world.time) return { nextAt: expense.nextDueAt };
      const actor = actorFor(world, expense.actorId);
      // A dead actor's obligation is retained for inheritance but not silently charged.
      if (!actor) return;
      const periods = Math.floor((world.time - expense.nextDueAt) / expense.periodMinutes) + 1;
      const newCharge = periods * expense.amountCents;
      const total = expense.arrearsCents + newCharge;
      if (!Number.isSafeInteger(total)) throw new Error('Expense balance overflow.');
      const available = world.accounts[actor.accountId]!.balanceCents;
      const paid = Math.min(total, available);
      const arrears = total - paid;
      const newlyUnpaid = Math.max(0, arrears - expense.arrearsCents);
      const nextDueAt = expense.nextDueAt + periods * expense.periodMinutes;
      const commands: WorldCommand[] = [
        ...(paid > 0 ? [{ type: 'money.transfer' as const, from: actor.accountId, to: expense.payeeAccountId, amountCents: paid, reason: `Expense: ${expense.id}` }, { type: 'life.stats' as const, key: 'expensesCents' as const, delta: paid }] : []),
        { type: 'expense.update', expense: { ...expense, nextDueAt, arrearsCents: arrears } },
        ...(newlyUnpaid > 0 ? [{ type: 'life.stats' as const, key: 'defaultsCents' as const, delta: newlyUnpaid }] : []),
      ];
      if (newlyUnpaid > 0) commands.push({ type: 'log.add', entry: { type: 'expense.default', message: `${actor.name}: despesa pendente de ${(arrears / 100).toFixed(2)} dólares.`, entityIds: [actor.id], important: false } });
      const result = this.commit(`bill:${expense.id}`, commands);
      if (!result.ok) throw new Error(`Expense resolution failed: ${result.reason}`);
      return { nextAt: nextDueAt };
    });
    const pending = new Set(scheduler.pending.map(t => t.id));
    for (const expense of Object.values(life.expenses).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) {
      if (organizationById(world, expense.actorId)) continue;
      const id = `expense:${expense.id}`;
      if (!pending.has(id)) scheduler.schedule({ id, kind: 'economy.expense', dueAt: Math.max(world.time, expense.nextDueAt), priority: 20, payload: expense.id, maxInterval: expense.periodMinutes });
    }
    this.unsubscribe = this.ctx.bus.on('world.changed', event => {
      if (event.source === 'employment' || !event.commands.includes('expense.update')) return;
      const tasks = new Map(scheduler.pending.map(task => [task.id, task]));
      for (const expense of Object.values(world.life?.expenses ?? {})) {
        if (organizationById(world, expense.actorId)) continue;
        const id = `expense:${expense.id}`, task = tasks.get(id), dueAt = Math.max(world.time, expense.nextDueAt);
        if (task?.dueAt === dueAt && task.maxInterval === expense.periodMinutes) continue;
        scheduler.schedule({ id, kind: 'economy.expense', dueAt, priority: 20, payload: expense.id, maxInterval: expense.periodMinutes });
      }
    });
  }
  dispose(): void { this.unsubscribe?.(); this.unsubscribe = undefined; this.installed = false; }
  apply(actorId: string, workplaceId: string, roleId = 'entry-service', source: IntentSource = actorId === this.ctx.world.player.id ? 'player' : 'employment', replace = false): LifeResult {
    const { world } = this.ctx, life = world.life, actor = actorFor(world, actorId), building = world.buildings[workplaceId];
    if (!life || !actor || actor.age < 18 || !building || building.kind === 'home') return { ok: false, reason: 'Unknown adult candidate or workplace.' };
    const role = employmentRoles.find(candidate => candidate.id === roleId);
    if (!role) return { ok: false, reason: 'Unknown employment role.' };
    const skill = life.development?.actors[actorId]?.skills[role.skillId];
    if (role.minimumLevel > 0 && (!skill || getSkillLevel(skill, world.time) < role.minimumLevel)) return { ok: false, reason: `This role requires ${role.skillId} level ${role.minimumLevel}.` };
    if (life.activeActions[actorId]) return { ok: false, reason: 'Finish the current object action before applying.' };
    const previous = life.jobs[actorId];
    if (replace && previous?.workplaceId === workplaceId && previous.roleId === roleId) return { ok: false, reason: 'This employment contract already exists.' };
    if (previous && (!replace || !world.simulationConfig?.deliberateActionQueue)) return { ok: false, reason: 'Quit the current contract before applying.' };
    const activity = world.citizens[actorId]?.activity.kind;
    if (previous && (activity === 'working' || activity === 'walking')) return { ok: false, reason: 'Finish the current shift or commute before changing contracts.' };
    const occupied = reservedImmigrationJobs(world, building.id, actorId) + building.employees.length
      + (life.jobs[world.player.id]?.workplaceId === workplaceId ? 1 : 0) - Number(previous?.workplaceId === workplaceId);
    if (occupied >= building.jobs) return { ok: false, reason: 'There are no vacancies.' };
    const business = world.economics?.businesses[workplaceId];
    if (business) {
      if (business.status !== 'operating') return { ok: false, reason: 'The business is not operating.' };
      const settings = world.economics!.settings;
      const required = Math.max(1,Math.ceil(Math.min(business.effectiveDemand,business.ovens*settings.machineBatchesPerHour*8*2)*settings.workerMinutesPerBatch/(480*2)));
      if (occupied >= required || world.accounts[building.accountId]!.balanceCents < settings.hiringReserveDays*(occupied+1)*480*role.wageCentsPerMinute) return { ok:false, reason:'No funded productive vacancy is currently needed.' };
    }
    if (actorId === world.player.id || world.simulationConfig?.deliberateActionQueue) {
      const dx = Math.max(0, Math.abs(actor.position.x - building.position.x) - building.width / 2);
      const dy = Math.max(0, Math.abs(actor.position.y - building.position.y) - building.height / 2);
      if (actor.position.regionId !== building.position.regionId || Math.hypot(dx, dy) > 80) return { ok: false, reason: 'Approach the workplace to apply (80m).' };
    }
    const commands: WorldCommand[] = [
      { type: 'job.assign', actorId, contract: { actorId, workplaceId, wageCentsPerMinute: role.wageCentsPerMinute, startMinute: 480, endMinute: 960, experience: 0, roleId: role.id } },
      { type: 'log.add', entry: { type: 'employment.hired', message: `${actor.name} foi contratado em ${building.name}.`, entityIds: [actor.id, workplaceId], important: true } },
    ];
    if (actorId !== world.player.id) {
      const citizen = world.citizens[actorId]!;
      commands.push({ type: 'citizen.update', citizenId: actorId, patch: { goals: [...citizen.goals.filter(g => g.kind !== 'work'), { id: `employment:${actorId}`, kind: 'work', targetId: workplaceId, priority: 50 }], nextDecisionAt: world.time } });
    }
    return world.simulationConfig?.deliberateActionQueue ? commitDeliberate(this.ctx, `hire:${actorId}:${world.revision}`, 45,
      [{ actorId, type: 'apply-job', source, priorityTier: 4, utilityScore: 0, targetId: workplaceId, purpose: roleId }], commands)
      : this.commit(`hire:${actorId}`, commands);
  }
  quit(actorId: string): LifeResult {
    const { world } = this.ctx, life = world.life, actor = actorFor(world, actorId);
    if (!life || !actor || !life.jobs[actorId]) return { ok: false, reason: 'No active employment contract.' };
    if (life.activeActions[actorId]) return { ok: false, reason: 'Finish the current object action before quitting.' };
    const commands: WorldCommand[] = [];
    if (actorId !== world.player.id) {
      const citizen = world.citizens[actorId]!;
      const working = citizen.activity.kind === 'working';
      const commuting = citizen.activity.kind === 'walking' && citizen.activity.targetId === citizen.workplaceId;
      if (working) {
        const end = Math.min(world.time, citizen.activity.until);
        commands.push(...planWorkPayment(world, actorId, citizen.activity.startedAt, end));
        const contract = life.jobs[actorId]!;
        let minutes = 0;
        for (let day = Math.floor(citizen.activity.startedAt / 1440); day <= Math.floor(end / 1440); day++) {
          const base = day * 1440;
          if (contract.startMinute < contract.endMinute) minutes += Math.max(0, Math.min(end, base + contract.endMinute) - Math.max(citizen.activity.startedAt, base + contract.startMinute));
          else {
            minutes += Math.max(0, Math.min(end, base + 1440) - Math.max(citizen.activity.startedAt, base + contract.startMinute));
            minutes += Math.max(0, Math.min(end, base + contract.endMinute) - Math.max(citizen.activity.startedAt, base));
          }
        }
        if (life.development?.actors[actorId] && minutes > 0) commands.push({ type: 'development.record', evidence: {
          id: `${actorId}:routine:work:${citizen.activity.startedAt}:${citizen.activity.until}:practice`,
          actorId, kind: 'practice', targetId: 'service', at: world.time, minutes,
        } });
      }
      const elapsed = Math.max(0, world.time - citizen.lastUpdateAt);
      const clamp = (v: number) => Math.max(0, Math.min(100, v));
      commands.push({ type: 'citizen.update', citizenId: actorId, patch: {
        goals: citizen.goals.filter(goal => goal.kind !== 'work'), nextDecisionAt: world.time,
        ...(working || commuting ? { activity: { kind: 'idle', startedAt: world.time, until: world.time }, lastUpdateAt: world.time,
          needs: { hunger: clamp(citizen.needs.hunger + elapsed * 0.07), energy: clamp(citizen.needs.energy - elapsed * (commuting ? 0.09 : 0.055)), social: clamp(citizen.needs.social - elapsed * 0.018), safety: citizen.needs.safety },
        } : {}),
      } });
    }
    commands.push({ type: 'job.assign', actorId, contract: null }, { type: 'log.add', entry: { type: 'employment.quit', message: `${actor.name} terminou o contrato de trabalho.`, entityIds: [actorId], important: true } });
    return world.simulationConfig?.deliberateActionQueue && actorId === world.player.id ? commitDeliberate(this.ctx, `quit:${actorId}:${world.revision}`, 45,
      [{ actorId, type: 'quit-job', source: 'player', priorityTier: 4, utilityScore: 0, targetId: life.jobs[actorId]!.workplaceId }], commands)
      : this.commit(`quit:${actorId}`, commands);
  }
  private commit(kind: string, commands: WorldCommand[]): LifeResult {
    const { world, resolver } = this.ctx;
    const result = resolver.resolve([{ id: `${kind}:${world.time}:${world.revision}`, source: 'employment', priority: 45, commands }]);
    return result.rejected.length ? { ok: false, reason: result.rejected[0]!.reason } : { ok: true };
  }
}
