import { isUrbanResident } from '@blackwater/core';
import type {
  Citizen, CitizenPatch, EventBus, NarrativeOccurrence, RandomStreams, StateResolver,
  WorldCommand, WorldEventMap, WorldScheduler, WorldState,
} from '@blackwater/core';
import { consentFlag, contextVariables, matchesConditions, type NarrativeContext } from './conditions';
import type { ContentPack, ContentPreferences, NarrativeConsequence, NarrativeEvent } from './schema';
import { defaultContentPreferences } from './schema';
import { contentPack } from './pack';
import { renderText, selectText } from './text';
import { validateContent } from './validator';

export interface NarrativeEngineContext {
  world: WorldState; rng: RandomStreams; scheduler: WorldScheduler; resolver: StateResolver; bus: EventBus<WorldEventMap>;
}
export interface TriggerResult { occurred: boolean; occurrenceId?: string; reason?: string }
export interface ChoiceResult { ok: boolean; reason?: string }
export interface AvailableChoice { id: string; label: string }
export interface NarrativeEngineOptions { pack?: ContentPack; locale?: string; preferences?: Partial<ContentPreferences> }
interface Followup { eventId: string; delayMinutes: number }
interface ConsequencePlan { commands: WorldCommand[]; followups: Followup[] }
const clamp = (value: number): number => Math.max(0, Math.min(100, value));
const skipChoice = '__skip';
const maximumChainDepth = 16;

/** Data-driven events use the same authoritative resolver as every other engine. */
export class NarrativeEngine {
  readonly pack: ContentPack;
  readonly locale: string;
  readonly preferences: ContentPreferences;
  private readonly events: Map<string, NarrativeEvent>;
  private readonly subscriptions: (() => void)[] = [];
  private installed = false;

  constructor(private readonly context: NarrativeEngineContext, options: NarrativeEngineOptions = {}) {
    const pack = options.pack ?? contentPack;
    const errors = validateContent(pack).filter(issue => issue.severity === 'error');
    if (errors.length > 0) throw new Error(`Invalid narrative content: ${errors.map(issue => `${issue.path}: ${issue.message}`).join('; ')}`);
    this.pack = pack;
    this.locale = options.locale ?? 'pt';
    this.preferences = {
      allowedCategories: [...(options.preferences?.allowedCategories ?? defaultContentPreferences.allowedCategories)],
      hiddenCategories: [...(options.preferences?.hiddenCategories ?? defaultContentPreferences.hiddenCategories)],
    };
    this.events = new Map(this.pack.events.map(event => [event.id, event]));
  }

  install(): void {
    if (this.installed) return;
    this.installed = true;
    const { scheduler, world, bus } = this.context;
    scheduler.register('narrative.scan', () => {
      for (const event of this.pack.events) if (event.automatic) this.trigger(event.id);
      const region = world.regions[world.player.position.regionId];
      const unstable = region?.weather.condition === 'storm' || (region?.flood ?? 0) > 0.2;
      return { nextAt: world.time + (unstable ? 30 : 120) };
    });
    scheduler.register('narrative.followup', task => {
      if (task.payload === null || Array.isArray(task.payload) || typeof task.payload !== 'object') return;
      const { eventId, actorId, depth } = task.payload;
      if (typeof eventId === 'string' && typeof actorId === 'string' && typeof depth === 'number' && Number.isInteger(depth) && depth <= maximumChainDepth) this.triggerInternal(eventId, actorId, depth);
    });
    if (!scheduler.pending.some(task => task.id === 'narrative:scan')) {
      scheduler.schedule({ id: 'narrative:scan', kind: 'narrative.scan', dueAt: world.time + 30, priority: 10, maxInterval: 120, estimatedCost: 0.2 });
    }
    this.subscriptions.push(bus.on('weather.changed', event => {
      if (event.regionId === world.player.position.regionId) scheduler.wake('narrative.scan', world.time);
    }));
  }

  dispose(): void {
    for (const unsubscribe of this.subscriptions.splice(0)) unsubscribe();
    for (const task of this.context.scheduler.pending) if (task.kind.startsWith('narrative.')) this.context.scheduler.cancel(task.id);
    this.installed = false;
  }

  trigger(eventId: string, actorId?: string, action?: Extract<WorldCommand, { type: 'action.queue' }>): TriggerResult { return this.triggerInternal(eventId, actorId, 0, action); }

  private triggerInternal(eventId: string, actorId: string | undefined, depth: number, action?: Extract<WorldCommand, { type: 'action.queue' }>): TriggerResult {
    const { world, rng, resolver } = this.context;
    const event = this.events.get(eventId);
    if (!event) return { occurred: false, reason: `Unknown narrative event: ${eventId}` };
    if (!this.preferences.allowedCategories.includes(event.category)) return { occurred: false, reason: 'Content category is disabled.' };
    if (world.player.age < 18) return { occurred: false, reason: 'All narrative participants must be adults.' };
    if ((world.narrative.cooldowns[event.id] ?? 0) > world.time) return { occurred: false, reason: 'Event is on cooldown.' };
    if (world.narrative.occurrences.some(occurrence => occurrence.eventId === eventId && !occurrence.resolved)) return { occurred: false, reason: 'An occurrence of this event is awaiting a choice.' };
    const actor = actorId === undefined ? this.findActor(event) : world.citizens[actorId];
    if (!actor || !this.eligibleActor(event, actor)) return { occurred: false, reason: 'No eligible nearby adult participant.' };
    const narrativeContext: NarrativeContext = { world, actor };
    let probability = event.probability;
    for (const modifier of event.modifiers) if (matchesConditions(modifier.conditions, narrativeContext)) probability *= modifier.factor;
    probability = Math.max(0, Math.min(1, probability));
    if (probability === 0 || (probability < 1 && rng.next('narrative:events') >= probability)) return { occurred: false, reason: 'Probability check did not activate the event.' };
    const selected = selectText(this.pack, event.textIds, narrativeContext, rng, { locale: this.locale, fallbackTextId: event.fallbackTextId, tags: event.tags });
    if (!selected) return { occurred: false, reason: 'No eligible localized narrative text.' };
    const occurrenceId = `narrative:${event.id}:${world.time}:${world.nextId}`;
    const choices = event.choices.filter(choice => matchesConditions(choice.conditions, narrativeContext)).map(choice => choice.id);
    if (event.choices.length > 0) choices.push(skipChoice);
    const hidden = this.preferences.hiddenCategories.includes(event.category);
    const occurrence: NarrativeOccurrence = {
      id: occurrenceId, eventId: event.id, at: world.time, actorIds: [world.player.id, actor.id], textId: selected.id,
      text: hidden ? (this.locale === 'pt' ? 'Acontecimento ocultado pelas preferências de conteúdo.' : 'Event hidden by content preferences.') : selected.text,
      choices, resolved: choices.length === 0,
    };
    const plan = this.planConsequences(event.consequences, narrativeContext, occurrenceId);
    const result = resolver.resolve([{
      id: `trigger:${occurrenceId}`, source: 'narrative', priority: 30,
      commands: [
        { type: 'narrative.record', occurrence, cooldownUntil: world.time + event.cooldownMinutes },
        ...plan.commands,
        { type: 'stats.add', key: 'events', value: 1 },
        { type: 'log.add', entry: { type: 'narrative', message: occurrence.text, entityIds: occurrence.actorIds, important: event.category === 'mystery' } },
        ...(action ? [action] : []),
      ],
    }]);
    const rejection = result.rejected[0];
    if (rejection) return { occurred: false, reason: rejection.reason };
    this.scheduleFollowups(plan.followups, occurrenceId, actor.id, depth);
    return { occurred: true, occurrenceId };
  }

  /** Read-only: inspecting the UI does not consume random numbers or alter later outcomes. */
  availableChoices(occurrenceId: string): AvailableChoice[] {
    const { world } = this.context;
    const occurrence = world.narrative.occurrences.find(candidate => candidate.id === occurrenceId);
    if (!occurrence || occurrence.resolved) return [];
    const event = this.events.get(occurrence.eventId);
    const actor = occurrence.actorIds.map(id => world.citizens[id]).find(candidate => candidate !== undefined);
    if (!event || !actor || !actor.alive || !isUrbanResident(world, actor.id) || actor.age < 18 || world.player.age < 18) return [{ id: skipChoice, label: this.locale === 'pt' ? 'Ignorar' : 'Skip' }];
    const context: NarrativeContext = { world, actor };
    const hidden = this.preferences.hiddenCategories.includes(event.category);
    const choices = event.choices.filter(choice => occurrence.choices.includes(choice.id) && matchesConditions(choice.conditions, context)).map(choice => ({
      id: choice.id,
      label: hidden ? (this.locale === 'pt' ? 'Continuar' : 'Continue') : this.choiceLabel(choice.labelId, context),
    }));
    if (occurrence.choices.includes(skipChoice)) choices.push({ id: skipChoice, label: this.locale === 'pt' ? 'Ignorar' : 'Skip' });
    return choices;
  }

  choose(occurrenceId: string, choiceId: string, action?: Extract<WorldCommand, { type: 'action.queue' }>): ChoiceResult {
    const { world, resolver } = this.context;
    const occurrence = world.narrative.occurrences.find(candidate => candidate.id === occurrenceId);
    if (!occurrence || occurrence.resolved) return { ok: false, reason: 'Occurrence does not exist or is already resolved.' };
    if (!occurrence.choices.includes(choiceId)) return { ok: false, reason: 'Choice was not offered by this occurrence.' };
    const event = this.events.get(occurrence.eventId);
    if (!event) return { ok: false, reason: 'Event definition is missing.' };
    if (choiceId === skipChoice) {
      const result = resolver.resolve([{ id: `skip:${occurrence.id}`, source: 'narrative', priority: 30, commands: [{ type: 'narrative.resolve', occurrenceId, choiceId }, ...(action ? [action] : [])] }]);
      return result.rejected.length ? { ok: false, reason: result.rejected[0]!.reason } : { ok: true };
    }
    if (!this.preferences.allowedCategories.includes(event.category)) return { ok: false, reason: 'Content category is disabled.' };
    const actor = occurrence.actorIds.map(id => world.citizens[id]).find(candidate => candidate !== undefined);
    if (!actor || !actor.alive || !isUrbanResident(world, actor.id) || actor.age < 18 || world.player.age < 18) return { ok: false, reason: 'Participant is no longer an eligible adult.' };
    const player = world.player;
    const neighbourGreeting = event.id === 'neighbour-greeting';
    const nearby = actor.position.regionId === player.position.regionId
      && Math.hypot(actor.position.x - player.position.x, actor.position.y - player.position.y) <= 100;
    if (world.simulationConfig?.deliberateActionQueue && !nearby) {
      return { ok: false, reason: 'Aproxima-te do cidadão (até 100 m).' };
    }
    const choice = event.choices.find(candidate => candidate.id === choiceId);
    const context: NarrativeContext = { world, actor };
    if (!choice || !matchesConditions(choice.conditions, context)) return { ok: false, reason: 'Choice requirements are no longer satisfied.' };
    // Explicit consent must still hold when a delayed choice is committed.
    if (event.category === 'intimacy' && !event.conditions.filter(condition => condition.type === 'consent').every(condition => matchesConditions([condition], context))) return { ok: false, reason: 'Consent is no longer present.' };
    const plan = this.planConsequences(choice.consequences, context, `${occurrenceId}:${choiceId}`);
    const development: WorldCommand[] = [];
    if (world.life?.development && neighbourGreeting && nearby) {
      for (const participant of [actor, player]) {
        development.push(
          { type: 'development.record', evidence: { id: `${occurrenceId}:${choiceId}:${participant.id}:communication`, actorId: participant.id, at: world.time, kind: 'practice', targetId: 'communication', minutes: 1 } },
          { type: 'development.record', evidence: { id: `${occurrenceId}:${choiceId}:${participant.id}:outgoing`, actorId: participant.id, at: world.time, kind: 'personality.support', targetId: 'outgoing' } },
        );
      }
    }
    const result = resolver.resolve([{
      id: `choice:${occurrenceId}:${choiceId}`, source: 'narrative', priority: 30,
      commands: [{ type: 'narrative.resolve', occurrenceId, choiceId }, ...plan.commands, ...development, ...(action ? [action] : []),
        { type: 'log.add', entry: { type: 'narrative.choice', message: `${actor.name}: ${this.choiceLabel(choice.labelId, context)}`, entityIds: occurrence.actorIds, important: true } }],
    }]);
    if (result.rejected.length > 0) return { ok: false, reason: result.rejected[0]!.reason };
    this.scheduleFollowups(plan.followups, `${occurrenceId}:${choiceId}`, actor.id, 0);
    return { ok: true };
  }

  skip(occurrenceId: string): ChoiceResult { return this.choose(occurrenceId, skipChoice); }

  /** Consent cannot be inferred from affinity; a caller must explicitly record the participant's answer. */
  setConsent(actorId: string, key: string, consented: boolean): ChoiceResult {
    const { world, resolver } = this.context;
    const actor = world.citizens[actorId];
    if (!actor?.alive || !isUrbanResident(world, actor.id) || actor.age < 18 || world.player.age < 18 || !key.trim()) return { ok: false, reason: 'Explicit consent requires living adult participants and a key.' };
    const result = resolver.resolve([{ id: `consent:${key}:${actorId}:${world.time}`, source: 'narrative.consent', priority: 30, commands: [{ type: 'flag.set', flag: consentFlag(key, actorId, world.player.id), value: consented }] }]);
    return result.rejected.length ? { ok: false, reason: result.rejected[0]!.reason } : { ok: true };
  }

  private findActor(event: NarrativeEvent): Citizen | undefined {
    const player = this.context.world.player.position;
    return Object.values(this.context.world.citizens).filter(actor => this.eligibleActor(event, actor))
      .sort((a, b) => Math.hypot(a.position.x - player.x, a.position.y - player.y) - Math.hypot(b.position.x - player.x, b.position.y - player.y) || (a.id < b.id ? -1 : 1))[0];
  }

  private eligibleActor(event: NarrativeEvent, actor: Citizen): boolean {
    const { world } = this.context;
    const distance = Math.hypot(actor.position.x - world.player.position.x, actor.position.y - world.player.position.y);
    return actor.alive && isUrbanResident(world, actor.id) && actor.age >= 18 && world.player.age >= 18 && distance <= event.radiusMetres
      && matchesConditions(event.conditions, { world, actor });
  }

  private choiceLabel(id: string, context: NarrativeContext): string {
    for (const locale of [...new Set([this.locale, 'en', ...this.pack.locales])]) {
      const text = this.pack.texts.filter(candidate => candidate.id === id && candidate.locale === locale && matchesConditions(candidate.conditions, context))
        .sort((a, b) => b.priority - a.priority || (a.text < b.text ? -1 : 1))[0];
      if (text) return renderText(text.text, contextVariables(context));
    }
    return id;
  }

  private planConsequences(consequences: readonly NarrativeConsequence[], context: NarrativeContext, id: string): ConsequencePlan {
    const { world, actor } = context;
    const commands: WorldCommand[] = [];
    const followups: Followup[] = [];
    const patch: CitizenPatch = {};
    const needs = { ...actor.needs };
    const memories = [...actor.memories];
    const knowledge = [...actor.knowledge];
    let needsChanged = false, memoriesChanged = false, knowledgeChanged = false;
    for (const [index, consequence] of consequences.entries()) {
      switch (consequence.type) {
        case 'flag': commands.push({ type: 'flag.set', flag: consequence.key, value: consequence.value }); break;
        case 'relationship': commands.push({ type: 'relationship.change', a: actor.id, b: world.player.id, affinity: consequence.affinity, trust: consequence.trust }); break;
        case 'memory': {
          memories.push({ id: `${id}:memory:${index}`, at: world.time, kind: consequence.kind, summary: renderText(consequence.text, contextVariables(context)), subjectId: world.player.id, importance: consequence.importance });
          memoriesChanged = true; break;
        }
        case 'need': needs[consequence.key] = clamp(needs[consequence.key] + consequence.delta); needsChanged = true; break;
        case 'knowledge': if (!knowledge.includes(consequence.id)) knowledge.push(consequence.id); knowledgeChanged = true; break;
        case 'money': commands.push({ type: 'money.transfer', from: consequence.from === 'actor' ? actor.accountId : world.player.accountId, to: consequence.to === 'actor' ? actor.accountId : world.player.accountId, amountCents: consequence.amountCents, reason: consequence.reason }); break;
        case 'item': commands.push({ type: 'item.transfer', itemId: consequence.itemId, from: consequence.from === 'actor' ? actor.id : world.player.id, to: consequence.to === 'actor' ? actor.id : world.player.id }); break;
        case 'followup': followups.push({ eventId: consequence.eventId, delayMinutes: consequence.delayMinutes }); break;
      }
    }
    if (needsChanged) patch.needs = needs;
    // Important autobiographical memories survive the regular short-memory budget.
    if (memoriesChanged) patch.memories = memories.filter(memory => memory.importance >= 0.5).concat(memories.filter(memory => memory.importance < 0.5).slice(-32)).sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
    if (knowledgeChanged) patch.knowledge = knowledge;
    if (Object.keys(patch).length > 0) commands.push({ type: 'citizen.update', citizenId: actor.id, patch });
    return { commands, followups };
  }

  private scheduleFollowups(followups: readonly Followup[], id: string, actorId: string, depth: number): void {
    if (depth >= maximumChainDepth) return;
    const { scheduler, world } = this.context;
    for (const [index, followup] of followups.entries()) scheduler.schedule({
      id: `narrative:followup:${id}:${index}`, kind: 'narrative.followup', dueAt: world.time + followup.delayMinutes,
      priority: 15, maxInterval: followup.delayMinutes,
      payload: { eventId: followup.eventId, actorId, depth: depth + 1 }, estimatedCost: 0.2,
    });
  }
}
