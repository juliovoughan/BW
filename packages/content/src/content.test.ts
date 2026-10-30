import { describe, expect, it } from 'vitest';
import { EventBus, RandomStreams, StateResolver, WorldScheduler, createSave, parseSave, serializeSave, type WorldEventMap, type WorldState } from '@blackwater/core';
import { fixtureWorld } from '../../core/src/test-fixture';
import { NarrativeEngine } from './engine';
import { contentPack } from './pack';
import { contentPackSchema, type ContentPack, type NarrativeEvent } from './schema';
import { contextVariables, matchesConditions } from './conditions';
import { renderText, selectText } from './text';
import { generateTextTemplates, validateContent } from './validator';

function harness(pack: ContentPack = contentPack, world: WorldState = fixtureWorld(), scheduler = new WorldScheduler(world.time), rng = new RandomStreams(world.seed)) {
  const bus = new EventBus<WorldEventMap>();
  const resolver = new StateResolver(world, bus);
  const context = { world, scheduler, rng, resolver, bus };
  const engine = new NarrativeEngine(context, { pack });
  return { ...context, engine, advance: (to: number) => scheduler.advanceTo(to, { onTime: at => { world.time = at; } }) };
}

const clonePack = (): ContentPack => structuredClone(contentPack);
function passiveEvent(id: string, followup?: string): NarrativeEvent {
  return {
    ...structuredClone(contentPack.events[0]!), id, automatic: false, probability: 1, cooldownMinutes: 1,
    textIds: ['social.greeting.generic'], fallbackTextId: 'social.greeting.generic', choices: [],
    consequences: [{ type: 'flag', key: `${id}:happened`, value: true }, ...(followup ? [{ type: 'followup' as const, eventId: followup, delayMinutes: 1 }] : [])],
  };
}

describe('narrative schemas and coverage', () => {
  it('ships external JSON with complete bilingual coverage and valid references', () => {
    expect(contentPackSchema.safeParse(contentPack).success).toBe(true);
    expect(validateContent(contentPack)).toEqual([]);
    expect(contentPack.events.map(event => event.id)).toEqual(['neighbour-greeting', 'coastal-warning', 'found-keepsake']);
  });

  it('detects missing references, translations, empty choices, impossible paths and undefined variables', () => {
    const pack = clonePack();
    pack.events[0]!.textIds.push('missing-text');
    pack.events[0]!.choices[0]!.consequences = [];
    pack.events[0]!.choices[1]!.conditions = [{ type: 'need', key: 'energy', operator: 'gte', value: 101 }];
    pack.texts[0]!.text += ' {undefinedVariable}';
    pack.texts = pack.texts.filter(text => !(text.id === 'social.choice.introduce' && text.locale === 'en'));
    const codes = validateContent(pack).map(issue => issue.code);
    expect(codes).toEqual(expect.arrayContaining(['missing-text', 'missing-translation', 'empty-choice', 'impossible-choice', 'undeclared-variable', 'undefined-variable']));
    const templates = generateTextTemplates(pack);
    expect(templates).toContainEqual(expect.objectContaining({ id: 'social.choice.introduce', locale: 'en', text: '' }));
    expect(templates).toContainEqual(expect.objectContaining({ id: 'missing-text', locale: 'pt', text: '' }));
  });

  it('detects orphan text, invalid follow-ups, category mismatch and contradictory conditions', () => {
    const pack = clonePack();
    pack.texts.push({ ...pack.texts[0]!, id: 'unused' });
    pack.texts[0]!.category = 'weather';
    pack.events[0]!.conditions.push({ type: 'flag', key: 'x', value: true }, { type: 'flag', key: 'x', value: false });
    pack.events[0]!.consequences.push({ type: 'followup', eventId: 'missing-event', delayMinutes: 1 });
    const codes = validateContent(pack).map(issue => issue.code);
    expect(codes).toEqual(expect.arrayContaining(['unused-text', 'missing-event', 'category-mismatch', 'impossible-event']));
    expect(() => new NarrativeEngine(harness(), { pack })).toThrow('Invalid narrative content');
  });

  it('rejects zero-delay follow-ups and underage event requirements at the data boundary', () => {
    const pack = clonePack();
    pack.events[0]!.consequences.push({ type: 'followup', eventId: 'neighbour-greeting', delayMinutes: 0 });
    expect(validateContent(pack).some(issue => issue.code === 'schema')).toBe(true);
    const raw = JSON.parse(JSON.stringify(contentPack)) as { events: { conditions: unknown[] }[] };
    raw.events[0]!.conditions = [{ type: 'age', minimum: 16 }];
    expect(contentPackSchema.safeParse(raw).success).toBe(false);
  });
});

describe('text and eligibility', () => {
  it('renders defined variables and rejects unresolved tokens', () => {
    expect(renderText('{actor} at {time}', { actor: 'Mira', time: '07:00' })).toBe('Mira at 07:00');
    expect(() => renderText('{missing}', {})).toThrow('Undefined narrative variable');
  });

  it('falls back to English and then to a generic text ID', () => {
    const { world, rng } = harness();
    const context = { world, actor: world.citizens.alice! };
    const selected = selectText(contentPack, ['nonexistent'], context, rng, { locale: 'fr', fallbackTextId: 'social.greeting.generic' });
    expect(selected).toEqual({ id: 'social.greeting.generic', locale: 'en', text: 'alice greets you in Blackwater Bay.' });
    expect(contextVariables(context).time).toBe('07:00');
  });

  it('evaluates inventory, time, relationships, knowledge and adult conditions against current state', () => {
    const { world } = harness();
    world.citizens.alice!.knowledge.push('town');
    const context = { world, actor: world.citizens.alice! };
    expect(matchesConditions([{ type: 'inventory', itemId: 'key', owner: 'actor' }, { type: 'time', startHour: 6, endHour: 10 }, { type: 'relationship', key: 'trust', operator: 'gte', value: 0 }, { type: 'knowledge', id: 'town' }], context)).toBe(true);
    world.citizens.alice!.age = 17;
    expect(matchesConditions([], context)).toBe(false);
  });
});

describe('data-driven narrative engine', () => {
  it('offers localized choices and persists relationships, knowledge, memories and flags', () => {
    const { world, engine, rng } = harness();
    const result = engine.trigger('neighbour-greeting', 'alice');
    expect(result.occurred).toBe(true);
    const beforeInspection = rng.snapshot();
    expect(engine.availableChoices(result.occurrenceId!)).toContainEqual({ id: 'introduce', label: 'Apresentar-me e conversar' });
    engine.availableChoices(result.occurrenceId!);
    expect(rng.snapshot()).toEqual(beforeInspection);
    expect(engine.choose(result.occurrenceId!, 'introduce')).toEqual({ ok: true });
    expect(world.citizens.alice!.relationships.player).toMatchObject({ affinity: 8, trust: 4 });
    expect(world.citizens.alice!.memories.some(memory => memory.summary.includes('Player'))).toBe(true);
    expect(world.narrative.flags['player-met-neighbour']).toBe(true);
    expect(world.narrative.occurrences[0]!.resolved).toBe(true);
    expect(engine.choose(result.occurrenceId!, 'introduce').ok).toBe(false);
    expect(engine.trigger('neighbour-greeting', 'alice').reason).toContain('cooldown');
  });

  it('does not activate disabled categories, distant citizens, dead citizens or underage participants', () => {
    const { world, engine } = harness();
    const filtered = new NarrativeEngine(harness(), { preferences: { allowedCategories: ['weather'] } });
    expect(filtered.trigger('neighbour-greeting', 'alice').occurred).toBe(false);
    world.citizens.alice!.position.x = 1000;
    expect(engine.trigger('neighbour-greeting', 'alice').occurred).toBe(false);
    world.citizens.alice!.position.x = 10;
    world.citizens.alice!.alive = false;
    expect(engine.trigger('neighbour-greeting', 'alice').occurred).toBe(false);
    world.citizens.alice!.alive = true;
    world.citizens.alice!.age = 17;
    expect(engine.trigger('neighbour-greeting', 'alice').occurred).toBe(false);
    world.citizens.alice!.age = 28;
    world.player.age = 17;
    expect(engine.trigger('neighbour-greeting', 'alice').occurred).toBe(false);
  });

  it('applies an entire choice atomically when a required transfer fails', () => {
    const pack = clonePack();
    pack.events[0]!.choices[0]!.consequences.push({ type: 'money', from: 'player', to: 'actor', amountCents: 100_000, reason: 'Gift' });
    const { engine, world } = harness(pack);
    const result = engine.trigger('neighbour-greeting', 'alice');
    const before = structuredClone(world);
    expect(engine.choose(result.occurrenceId!, 'introduce').ok).toBe(false);
    expect(world).toEqual(before);
  });

  it('executes an event added entirely through data, including passive consequences', () => {
    const pack = clonePack();
    pack.events.push(passiveEvent('new-author-event'));
    const { engine, world } = harness(pack);
    expect(engine.trigger('new-author-event', 'alice').occurred).toBe(true);
    expect(world.narrative.flags['new-author-event:happened']).toBe(true);
    expect(world.narrative.occurrences[0]).toMatchObject({ resolved: true, choices: [] });
  });

  it('uses deterministic event RNG with probability modifiers and zero-probability suppression', () => {
    const pack = clonePack();
    pack.events[0]!.probability = 0;
    const never = harness(pack);
    expect(never.engine.trigger('neighbour-greeting', 'alice').occurred).toBe(false);
    expect(never.world.narrative.occurrences).toHaveLength(0);
    pack.events[0]!.probability = 0.1;
    pack.events[0]!.modifiers = [{ conditions: [], factor: 10 }];
    const a = harness(pack), b = harness(pack);
    expect(a.engine.trigger('neighbour-greeting', 'alice').occurred).toBe(true);
    b.engine.trigger('neighbour-greeting', 'alice');
    expect(a.world).toEqual(b.world);
    expect(a.rng.snapshot()).toEqual(b.rng.snapshot());
  });

  it('wakes on weather changes and triggers a real weather event', () => {
    const { world, engine, scheduler, bus, advance } = harness();
    engine.install();
    world.regions.coast!.weather.condition = 'storm';
    bus.emit('weather.changed', { at: world.time, regionId: 'coast', previous: 'clear', condition: 'storm' });
    expect(scheduler.pending.find(task => task.id === 'narrative:scan')!.dueAt).toBe(world.time);
    advance(world.time);
    expect(world.narrative.occurrences.some(occurrence => occurrence.eventId === 'coastal-warning')).toBe(true);
    expect(world.citizens.alice!.knowledge).toContain('coastal-storm-shelters');
  });

  it('bounds follow-up cycles while retaining scheduled tasks across save/load', () => {
    const pack = clonePack();
    pack.events = [passiveEvent('cycle-a', 'cycle-b'), passiveEvent('cycle-b', 'cycle-a')];
    const a = harness(pack);
    a.engine.install();
    a.engine.trigger('cycle-a', 'alice');
    a.advance(425);
    const snapshot = parseSave(serializeSave(createSave(a.world, a.rng, a.scheduler)));
    const b = harness(pack, snapshot.world, WorldScheduler.fromSnapshot(snapshot.scheduler), RandomStreams.fromSnapshot(snapshot.rng));
    b.engine.install();
    a.advance(450); b.advance(450);
    expect(b.world).toEqual(a.world);
    expect(b.scheduler.snapshot()).toEqual(a.scheduler.snapshot());
    expect(a.world.narrative.occurrences).toHaveLength(17);
    expect(a.scheduler.pending.filter(task => task.kind === 'narrative.followup')).toHaveLength(0);
    expect(validateContent(pack).some(issue => issue.code === 'followup-cycle')).toBe(true);
  });

  it('hides configured text and allows skipping without choice consequences', () => {
    const base = harness();
    const engine = new NarrativeEngine(base, { preferences: { hiddenCategories: ['social'] } });
    const result = engine.trigger('neighbour-greeting', 'alice');
    expect(base.world.narrative.occurrences[0]!.text).toContain('ocultado');
    expect(engine.skip(result.occurrenceId!)).toEqual({ ok: true });
    expect(base.world.citizens.alice!.relationships.player).toBeUndefined();
    expect(base.world.narrative.occurrences[0]!.choiceId).toBe('__skip');
  });

  it('requires explicit consent for intimacy and rechecks it before applying a choice', () => {
    const event = structuredClone(contentPack.events[0]!);
    event.id = 'consent-example'; event.category = 'intimacy'; event.conditions.push({ type: 'consent', key: 'non-graphic-example' });
    const ids = new Set([...event.textIds, event.fallbackTextId, ...event.choices.map(choice => choice.labelId)]);
    const pack: ContentPack = { version: 1, locales: ['pt', 'en'], events: [event], texts: contentPack.texts.filter(text => ids.has(text.id)).map(text => ({ ...structuredClone(text), category: 'intimacy' })) };
    const base = harness();
    const engine = new NarrativeEngine(base, { pack, preferences: { allowedCategories: ['intimacy'] } });
    expect(engine.trigger(event.id, 'alice').occurred).toBe(false);
    expect(engine.setConsent('alice', 'non-graphic-example', true)).toEqual({ ok: true });
    const result = engine.trigger(event.id, 'alice');
    expect(result.occurred).toBe(true);
    engine.setConsent('alice', 'non-graphic-example', false);
    expect(engine.choose(result.occurrenceId!, 'introduce').ok).toBe(false);
    expect(engine.skip(result.occurrenceId!).ok).toBe(true);
  });
});
