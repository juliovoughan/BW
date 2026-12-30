import {
  isUrbanResident, isInTransit, isPlaceOpen, changesUrbanMembership, type PlaceBelief, RandomStreams,jobFactId, getEffectivePersonality,
  type EncounterKind, type LifeResult, type ScheduledTask, type SocialActor,
  type SocialTransmission, type SocietyCommand, type WorldCommand, type IntentSource,
} from '@blackwater/core';
import type { EngineContext } from '../context';
import { commitDeliberate } from '../actions/deliberate';
import { employmentRoles } from '../economy/roles';
import { CitizenSpatialIndex } from '../population/spatial-index';
import { acceleratable, type ProximityAccelerator } from '../population/proximity-accelerator';

const KIND = 'society.region';
const taskId = (regionId: string) => `society:${regionId}`;
const failed = (reason: string): LifeResult => ({ ok: false, reason });

/** Shared, region-scheduled social processing. Spatial indices are derived, never saved. */
export class SocialEngine {
  private readonly index = new CitizenSpatialIndex();
  private readonly subscriptions: (() => void)[] = [];
  private installed = false;
  readonly metrics = { scans: 0, examined: 0, attempted: 0, completed: 0, rejected: 0, totalMs: 0, maxMs: 0 };
  constructor(private readonly ctx: EngineContext, private readonly options: { seedEmploymentKnowledge?: boolean } = {}) {}
  install(): void {
    if (this.installed || !this.ctx.world.society) return;
    this.installed = true;
    const { world, scheduler, bus } = this.ctx;
    for (const citizen of Object.values(world.citizens)) if (isUrbanResident(world, citizen.id)) this.index.upsert(citizen);
    if (this.options.seedEmploymentKnowledge) this.seedEmploymentKnowledge();
    scheduler.register(KIND, task => this.runRegion(task));
    for (const id of Object.keys(world.regions).sort()) if (!scheduler.hasTask(taskId(id))) scheduler.schedule({ id: taskId(id), kind: KIND, dueAt: world.time, priority: 15, payload: id, maxInterval: 180 });
    this.subscriptions.push(bus.on('entity.moved', event => {
      const citizen = world.citizens[event.actorId]; if (citizen && isUrbanResident(world, citizen.id)) this.index.upsert(citizen); else this.index.remove(event.actorId);
    }));
    this.subscriptions.push(bus.on('world.changed', event => {
      if (!event.commands.some(changesUrbanMembership)) return;
      for (const id of event.actorIds ?? []) { const citizen = world.citizens[id]; if (citizen && isUrbanResident(world, id)) this.index.upsert(citizen); else this.index.remove(id); }
    }));
    this.subscriptions.push(bus.on('citizen.died', event => this.index.remove(event.citizenId)));
    this.subscriptions.push(bus.on('weather.changed', event => {
      const task = scheduler.getTask(taskId(event.regionId)); if (task && task.dueAt > world.time) scheduler.reschedule(task.id, world.time);
    }));
  }
  /**
   * 17.5 opt-in experiment. Never saved and never changes a result: every citizen still runs the CPU query and its answer is
   * returned. The accelerator's "alone" claims are checked against it; any inconsistency, error or invalid answer disables
   * the accelerator for the rest of the run.
   */
  setProximityAccelerator(accelerator: ProximityAccelerator | null): void {
    this.accelerator = accelerator;
    Object.assign(this.proximity, { disabled: false, reason: '' });
  }
  /**
   * `provedAlone` rows are those the backend claimed empty; each one is re-run on the CPU (`confirmed`), so the CPU result is
   * always the one used and there is no unchecked path. Nothing is skipped: until a safer policy exists the accelerator can
   * only add cost, and this measures that cost.
   */
  readonly proximity = { batches: 0, rows: 0, provedAlone: 0, confirmed: 0, mismatches: 0, stale: 0, unaccelerated: 0, backendMs: 0, disabled: false, reason: '' };
  private accelerator: ProximityAccelerator | null = null;
  private disableProximity(reason: string): void { this.accelerator = null; this.proximity.disabled = true; this.proximity.reason = reason; }
  private proximityBatch(snapshot: { version: number; xs: Float64Array; ys: Float64Array }, radius: number): { version: number; counts: Uint32Array; xs: Float64Array; ys: Float64Array } | null {
    const accelerator = this.accelerator, n = snapshot.xs.length;
    if (!accelerator) return null;
    if (n < accelerator.minBatch || n > accelerator.maxBatch) { this.proximity.unaccelerated++; return null; }
    if (!acceleratable(snapshot.xs, snapshot.ys, radius)) { this.proximity.unaccelerated++; return null; }
    const started = performance.now();
    let counts: Uint32Array | null = null;
    try { counts = accelerator.boxCounts(Float32Array.from(snapshot.xs), Float32Array.from(snapshot.ys), radius); }
    catch { this.disableProximity('backend-error'); return null; }
    this.proximity.backendMs += performance.now() - started;
    if (!counts || counts.length !== n) { this.disableProximity('invalid-result'); return null; }
    // Every point is inside its own box, so each count is at least 1 and at most n. Anything else is a broken answer.
    for (let i = 0; i < n; i++) if (!(counts[i]! >= 1 && counts[i]! <= n)) { this.disableProximity('invalid-result'); return null; }
    this.proximity.batches++; this.proximity.rows += n;
    return { version: snapshot.version, counts, xs: snapshot.xs, ys: snapshot.ys };
  }
  private acceleratedQuery(batch: { version: number; counts: Uint32Array; xs: Float64Array; ys: Float64Array }, row: number,
    position: { x: number; y: number; regionId: string }, radius: number, id: string, regionId: string): string[] {
    // The CPU answer is authoritative and is always the one returned.
    const real = this.index.query(position, radius, 12, id, 64), examined = this.index.lastQueryExamined;
    if (batch.version !== this.index.version) { this.proximity.stale++; return real; }
    if (position.regionId !== regionId || batch.xs[row] !== position.x || batch.ys[row] !== position.y || batch.counts[row] !== 1) return real;
    // The backend claims this citizen is alone: check the claim and the empty-result reproduction against the CPU result.
    this.proximity.provedAlone++;
    const reproduced = this.index.skipQuery(position, radius, 12, 64), reproducedExamined = this.index.lastQueryExamined;
    this.index.lastQueryExamined = examined;
    this.proximity.confirmed++;
    if (real.length || reproduced.length || reproducedExamined !== examined) { this.proximity.mismatches++; this.disableProximity('verification-mismatch'); }
    return real;
  }
  dispose(): void { for (const unsubscribe of this.subscriptions.splice(0)) unsubscribe(); this.installed = false; }

  discoverJob(actorId: string, workplaceId: string, source?: IntentSource): LifeResult {
    const role = employmentRoles.find(entry => entry.id === 'qualified-service');
    if (!role) return failed('Qualified employment is not configured.');
    if (!this.ctx.world.society?.actors[actorId]) return failed('Unknown social actor.');
    if (this.knowsJob(actorId, workplaceId)) return { ok: true };
    const commands: WorldCommand[] = [{ type: 'social.discover-job', actorId, workplaceId, roleId: role.id, skillId: role.skillId, minimumLevel: role.minimumLevel }];
    return source && this.ctx.world.simulationConfig?.deliberateActionQueue
      ? commitDeliberate(this.ctx, `queued-discover:${actorId}:${this.ctx.world.revision}`, 15,
        [{ actorId, type: 'inspect-job', source, priorityTier: 4, utilityScore: 0, targetId: workplaceId }], commands)
      : this.commit(`discover:${actorId}:${workplaceId}`, commands);
  }
  publishOpportunity(actorId: string, workplaceId: string, requiredLevel = 2): LifeResult {
    const role = employmentRoles.find(entry => entry.id === 'qualified-service');
    if (role?.minimumLevel !== requiredLevel) return failed('A posted requirement must match its configured employment role.');
    return this.discoverJob(actorId, workplaceId);
  }
  knowsJob(actorId: string, workplaceId: string): boolean { return this.jobKnowledge(actorId, workplaceId) !== undefined; }
  jobKnowledge(actorId: string, workplaceId: string): { factId: string; minimumLevel: number; roleId: string; certainty: number; sourceId?: string } | undefined {
    const actor = this.ctx.world.society?.actors[actorId], id = jobFactId(workplaceId);
    const info = actor?.knowledge[id], belief = actor?.beliefs[id];
    if (!info || !belief || belief.claim.type !== 'job-requirement') return undefined;
    return { factId: id, minimumLevel: belief.claim.minimumLevel, roleId: belief.claim.roleId, certainty: belief.confidence, ...(belief.source.id ? { sourceId: belief.source.id } : {}) };
  }
  requestAdvice(actorId: string, sourceId: string, workplaceId?: string): LifeResult {
    if (workplaceId && !this.knowsJob(sourceId, workplaceId)) return failed('The proposed source does not know those job requirements.');
    if (workplaceId && this.ctx.world.society) {
      const { world } = this.ctx, sequence = world.society!.nextEncounterSequence;
      const commands: WorldCommand[] = [
        { type: 'social.advice', sequence, learnerId: actorId, mentorId: sourceId, workplaceId },
        ...[actorId, sourceId].map(id => ({ type: 'development.record' as const, evidence: { id: `society:${sequence}:${id}:communication`, actorId: id, kind: 'practice' as const, targetId: 'communication', at: world.time, minutes: 1 } })),
      ];
      return world.simulationConfig?.deliberateActionQueue ? commitDeliberate(this.ctx, `queued-advice:${sequence}`, 15,
        [{ actorId, type: 'seek-advice', source: 'personal-goal', priorityTier: 3, utilityScore: 0, targetId: sourceId, purpose: workplaceId },
          { actorId: sourceId, type: 'meet', source: 'social', priorityTier: 3, utilityScore: 0, targetId: actorId, purpose: 'advice' }], commands)
        : this.commit(`advice:${sequence}`, commands);
    }
    return this.encounter(actorId, sourceId, 'career', workplaceId);
  }
  encounter(a: string, b: string, kind: EncounterKind = 'conversation', topicWorkplaceId?: string, autonomous = false): LifeResult {
    const { world, rng } = this.ctx, state = world.society;
    if (!state?.actors[a] || !state.actors[b] || a === b) return failed('Unknown or identical social participants.');
    if (!this.eligible(a) || !this.eligible(b)) return failed('A participant is unavailable or on social cooldown.');
    const pa = a === world.player.id ? world.player : world.citizens[a]!, pb = b === world.player.id ? world.player : world.citizens[b]!;
    if (pa.position.regionId !== pb.position.regionId || Math.hypot(pa.position.x - pb.position.x, pa.position.y - pb.position.y) > state.settings.interactionRadius) return failed('Participants are not physically together.');
    if (!this.acceptsContact(a, b) || !this.acceptsContact(b, a)) return failed('Contact capacity reached.');
    const preview = RandomStreams.fromSnapshot(rng.snapshot());
    const { transmissions, rolls } = this.planTransmission(a, b, preview, topicWorkplaceId);
    const sequence = state.nextEncounterSequence;
    const commands: WorldCommand[] = [{ type: 'social.encounter', sequence, a, b, kind, reason: kind === 'career' ? 'Discussed known employment requirements with a nearby adult.' : kind === 'help' ? 'Sought help from a trusted local contact.' : kind === 'conflict' ? 'A local disagreement changed this relationship.' : 'Shared location and compatible availability created a social opportunity.', transmissions }];
    if (world.life?.development) for (const id of [a, b]) commands.push({ type: 'development.record', evidence: { id: `society:${sequence}:${id}:communication`, actorId: id, kind: 'practice', targetId: 'communication', at: world.time, minutes: 1 } });
    const result = autonomous && world.simulationConfig?.deliberateActionQueue
      ? commitDeliberate(this.ctx, `queued-encounter:${sequence}`, 15,
        [[a, b], [b, a]].map(([actorId, targetId]) => ({ actorId: actorId!, targetId: targetId!, type: 'meet', source: 'social',
          priorityTier: kind === 'conversation' ? 2 : 3, utilityScore: 0, purpose: kind })), commands)
      : this.commit(`encounter:${sequence}`, commands);
    if (result.ok) for (let i = 0; i < rolls; i++) rng.next('society:rumors');
    return result;
  }
  /** Direct observation by people who can actually see the place now (opt-in). */
  observePlace(placeId: string, witnessIds: string[]): LifeResult {
    if (!this.ctx.world.society?.beliefRevision) return failed('Belief revision is not enabled.');
    return this.commit(`observe:${placeId}`, [{ type: 'social.observe-place', placeId, witnessIds }]);
  }
  /** What this actor believes, which may differ from the current world. */
  placeBelief(actorId: string, placeId: string): PlaceBelief | undefined {
    const belief = this.ctx.world.society?.actors[actorId]?.placeBeliefs?.[placeId];
    return belief && structuredClone(belief);
  }
  inspect(actorId: string, options: { offset?: number; limit?: number } = {}) {
    const { world, scheduler } = this.ctx, actor = world.society?.actors[actorId];
    if (!actor) throw new Error(`Unknown social actor ${actorId}.`);
    const offset = options.offset ?? 0, limit = options.limit ?? 10;
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw new RangeError('Social inspector requires a nonnegative offset and limit 1..50.');
    const contacts = Object.values(actor.contacts).sort((a, b) => b.emotionalCloseness + b.familiarity - a.emotionalCloseness - a.familiarity || (a.actorId < b.actorId ? -1 : a.actorId > b.actorId ? 1 : 0));
    const position = actorId === world.player.id ? world.player.position : world.citizens[actorId]!.position;
    return structuredClone({ actorId, contacts: contacts.slice(offset, offset + limit), totalContacts: contacts.length, offset, limit,
      knowledge: Object.values(actor.knowledge).sort((a, b) => b.learnedAt - a.learnedAt || (a.factId < b.factId ? -1 : a.factId > b.factId ? 1 : 0)),
      beliefs: Object.values(actor.beliefs).sort((a, b) => b.updatedAt - a.updatedAt || (a.factId < b.factId ? -1 : a.factId > b.factId ? 1 : 0)),
      memories: [...actor.memories].sort((a, b) => Number(b.protected) - Number(a.protected) || b.importance - a.importance || b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).slice(0, 20), bonds: Object.values(world.society!.bonds).filter(bond => bond.a === actorId || bond.b === actorId),
      ...(actor.placeBeliefs ? { placeBeliefs: Object.values(actor.placeBeliefs).sort((a, b) => a.placeId < b.placeId ? -1 : a.placeId > b.placeId ? 1 : 0) } : {}),
      lastDecision: actor.lastDecision, updates: actor.updates, nextUpdateAt: scheduler.getTask(taskId(position.regionId))?.dueAt,
    });
  }
  private seedEmploymentKnowledge(): void {
    const { world } = this.ctx, role = employmentRoles.find(entry => entry.id === 'qualified-service');
    if (!role) return;
    let commands: SocietyCommand[] = [];
    for (const [actorId, job] of Object.entries(world.life?.jobs ?? {}).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
      if (actorId !== world.player.id && !world.citizens[actorId]?.alive || this.knowsJob(actorId, job.workplaceId)) continue;
      commands.push({ type: 'social.discover-job', actorId, workplaceId: job.workplaceId, roleId: role.id, skillId: role.skillId, minimumLevel: role.minimumLevel });
      if (commands.length >= 128) { const result = this.commit('employment-knowledge', commands); if (!result.ok) throw new Error(result.reason); commands = []; }
    }
    if (commands.length) { const result = this.commit('employment-knowledge', commands); if (!result.ok) throw new Error(result.reason); }
  }
  /** Residents standing by a shop notice its state. Uses no randomness. */
  private observeRegion(regionId: string, residentIds: readonly string[]): void {
    const { world } = this.ctx, state = world.society!;
    for (const placeId of Object.keys(world.life?.markets ?? {}).sort()) {
      const position = world.buildings[placeId]?.position;
      if (!position || position.regionId !== regionId) continue;
      const open = isPlaceOpen(world, placeId);
      const witnesses = residentIds.filter(id => {
        const citizen = world.citizens[id]!;
        if (!citizen.alive || !isUrbanResident(world, id) || citizen.position.regionId !== regionId
          || Math.hypot(citizen.position.x - position.x, citizen.position.y - position.y) > state.settings.interactionRadius
          || world.life!.activeActions[id] || isInTransit(world, id) || citizen.activity.kind === 'sleeping' && citizen.activity.until > world.time) return false;
        const held = this.actor(id).placeBeliefs?.[placeId];
        // Unchanged own observations are refreshed sparingly.
        return !held || held.hops > 0 || held.open !== open || world.time - held.observedAt >= state.settings.minimumEncounterInterval;
      });
      for (let i = 0; i < witnesses.length; i += 64) {
        const result = this.observePlace(placeId, witnesses.slice(i, i + 64));
        if (!result.ok) throw new Error(result.reason);
      }
    }
  }
  private actor(id: string): SocialActor { return this.ctx.world.society!.actors[id]!; }
  private acceptsContact(id: string, other: string): boolean { const actor = this.actor(id); return !!actor.contacts[other] || Object.keys(actor.contacts).length < this.ctx.world.society!.settings.maxContacts; }
  private eligible(id: string): boolean {
    const { world } = this.ctx, state = world.society, actor = state?.actors[id];
    if (!state || !actor || world.life?.activeActions[id]) return false;
    const citizen = world.citizens[id];
    if (id !== world.player.id && (!citizen?.alive || !isUrbanResident(world, id) || ['walking', 'sleeping', 'sheltering'].includes(citizen.activity.kind))) return false;
    const day = Math.floor(world.time / 1440);
    return (actor.encounterDay !== day || actor.encountersToday < state.settings.maxEncountersPerDay) && (!actor.updates || world.time - actor.lastEncounterAt >= state.settings.minimumEncounterInterval);
  }
  private planTransmission(a: string, b: string, preview: RandomStreams, topicWorkplaceId?: string): { transmissions: SocialTransmission[]; rolls: number } {
    const { world } = this.ctx, state = world.society!, day = Math.floor(world.time / 1440);
    const options: { from: string; to: string; factId: string; importance: number }[] = [];
    for (const [from, to] of [[a, b], [b, a]] as const) {
      if (Object.keys(this.actor(to).knowledge).length >= state.settings.maxKnowledge) continue;
      for (const info of Object.values(this.actor(from).knowledge)) {
        const truth = state.facts[info.factId];
        if (!truth || truth.disclosure !== 'public' || this.actor(to).knowledge[truth.id] || info.lastSharedDay === day || info.hops >= state.settings.maxRumorHops || truth.transmissions >= state.settings.maxFactTransmissions) continue;
        if (topicWorkplaceId && (!('workplaceId' in info.receivedClaim) || info.receivedClaim.workplaceId !== topicWorkplaceId)) continue;
        options.push({ from, to, factId: truth.id, importance: truth.importance + (info.receivedClaim.type === 'job-requirement' ? 0.2 : 0) });
      }
    }
    options.sort((x, y) => y.importance - x.importance || (x.factId < y.factId ? -1 : x.factId > y.factId ? 1 : x.from < y.from ? -1 : x.from > y.from ? 1 : 0));
    const selected = options[0]; if (!selected) return { transmissions: [], rolls: 0 };
    const info = this.actor(selected.from).knowledge[selected.factId]!;
    let claim = structuredClone(info.receivedClaim);
    const distorted = preview.next('society:rumors') < state.settings.distortionChance && claim.type !== 'training-advice';
    if (distorted) {
      if (claim.type === 'job-requirement') claim = { ...claim, minimumLevel: claim.minimumLevel < 10 ? claim.minimumLevel + 1 : 9 };
      else if (claim.type === 'encounter') claim = { ...claim, kind: claim.kind === 'conflict' ? 'conversation' : 'conflict' };
      else if (claim.type === 'incident') claim = { ...claim, label: `Unconfirmed: ${claim.label}` };
    }
    const trust = this.actor(selected.to).contacts[selected.from]?.trust ?? 0;
    const confidence = Math.round(info.certainty * (0.55 + (trust + 100) / 400) * (distorted ? 0.8 : 0.95) * 10000) / 10000;
    return { transmissions: [{ ...selected, claim, confidence, distorted }], rolls: 1 };
  }
  private runRegion(task: Readonly<ScheduledTask>): { nextAt: number } {
    const started = performance.now(), { world } = this.ctx, state = world.society!;
    if (typeof task.payload !== 'string' || !world.regions[task.payload]) throw new Error('Invalid social region task.');
    const region = world.regions[task.payload]!;
    if (region.weather.condition === 'storm' || region.flood >= 0.6 || region.fire >= 0.25) return { nextAt: Math.max(world.time + 1, Math.min(world.time + 120, region.weather.stormUntil > world.time ? region.weather.stormUntil : world.time + 120)) };
    this.metrics.scans++;
    const snapshot = this.accelerator ? this.index.regionSnapshot(task.payload) : null;
    const ids = snapshot?.ids ?? this.index.regionIds(task.payload), used = new Set<string>();
    const batch = snapshot ? this.proximityBatch(snapshot, state.settings.interactionRadius) : null;
    let completed = 0, earliest = Infinity, row = -1;
    if (state.beliefRevision) this.observeRegion(task.payload, ids);
    for (const id of ids) {
      row++;
      if (used.has(id)) continue;
      const actor = this.actor(id), citizen = world.citizens[id]!;
      if (!this.eligible(id)) {
        if (actor.encounterDay === Math.floor(world.time / 1440) && actor.encountersToday >= state.settings.maxEncountersPerDay) earliest = Math.min(earliest, (Math.floor(world.time / 1440) + 1) * 1440);
        else if (actor.updates && actor.lastEncounterAt + state.settings.minimumEncounterInterval > world.time) earliest = Math.min(earliest, actor.lastEncounterAt + state.settings.minimumEncounterInterval);
        else if (citizen.activity.until > world.time) earliest = Math.min(earliest, citizen.activity.until);
        continue;
      }
      const candidates = batch && this.accelerator ? this.acceleratedQuery(batch, row, citizen.position, state.settings.interactionRadius, id, task.payload)
        : this.index.query(citizen.position, state.settings.interactionRadius, 12, id, 64);
      this.metrics.examined += this.index.lastQueryExamined;
      candidates.sort((a, b) => (actor.contacts[b]?.trust ?? 0) - (actor.contacts[a]?.trust ?? 0) || (a < b ? -1 : a > b ? 1 : 0));
      const otherId = candidates.find(candidate => !used.has(candidate) && this.eligible(candidate) && this.acceptsContact(id, candidate) && this.acceptsContact(candidate, id) && (actor.contacts[candidate]?.rivalry ?? 0) < 80);
      if (!otherId) continue;
      let kind: EncounterKind = 'conversation';
      const other = this.actor(otherId);
      if (Object.keys(actor.knowledge).some(factId => state.facts[factId]?.claim.type === 'job-requirement' && !other.knowledge[factId]) || Object.keys(other.knowledge).some(factId => state.facts[factId]?.claim.type === 'job-requirement' && !actor.knowledge[factId])) kind = 'career';
      else if ((actor.contacts[otherId]?.trust ?? 0) > 20 && citizen.needs.social < 45) kind = 'help';
      else {
        const p = getEffectivePersonality(world, id), q = getEffectivePersonality(world, otherId);
        if (Math.abs(p.diligence - q.diligence) > 65 && p.courage > 65 && q.courage > 65) kind = 'conflict';
      }
      this.metrics.attempted++;
      const result = this.encounter(id, otherId, kind, undefined, true);
      if (result.ok) { completed++; this.metrics.completed++; used.add(id); used.add(otherId); }
      else this.metrics.rejected++;
    }
    const elapsed = performance.now() - started; this.metrics.totalMs += elapsed; this.metrics.maxMs = Math.max(this.metrics.maxMs, elapsed);
    const next = completed > 0 ? world.time + state.settings.intervalMinutes : Math.min(world.time + 180, earliest);
    return { nextAt: Math.max(world.time + 1, Number.isFinite(next) ? next : world.time + 180) };
  }
  private commit(id: string, commands: WorldCommand[]): LifeResult {
    const { world, resolver } = this.ctx;
    const result = resolver.resolve([{ id: `society:${id}:${world.time}:${world.revision}`, source: 'society', priority: 15, commands }]);
    return result.rejected.length ? failed(result.rejected[0]!.reason) : { ok: true };
  }
}
