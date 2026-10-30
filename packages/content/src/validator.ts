import { narrativeVariables } from './conditions';
import { contentPackSchema, type ContentCategory, type ContentPack, type NarrativeCondition } from './schema';
import { variablePattern } from './text';

export interface CoverageIssue { severity: 'error' | 'warning'; code: string; path: string; message: string }
const conditionKey = (condition: NarrativeCondition): string | undefined => {
  if (['need', 'personality', 'relationship'].includes(condition.type) && 'key' in condition) return `${condition.type}:${condition.key}`;
  return undefined;
};

function impossibleConditions(conditions: readonly NarrativeCondition[]): string[] {
  const reasons: string[] = [];
  const ranges = new Map<string, { minimum: number; maximum: number }>();
  const flags = new Map<string, boolean>();
  const owners = new Map<string, string>();
  const intersections = new Map<string, Set<string>>();
  for (const condition of conditions) {
    const key = conditionKey(condition);
    if (key !== undefined && 'operator' in condition) {
      const range = ranges.get(key) ?? { minimum: condition.type === 'relationship' ? -100 : 0, maximum: 100 };
      if (condition.operator === 'gte') range.minimum = Math.max(range.minimum, condition.value);
      else range.maximum = Math.min(range.maximum, condition.value);
      ranges.set(key, range);
    }
    if (condition.type === 'age') {
      const range = ranges.get('age') ?? { minimum: 18, maximum: Number.POSITIVE_INFINITY };
      range.minimum = Math.max(range.minimum, condition.minimum);
      range.maximum = Math.min(range.maximum, condition.maximum ?? Number.POSITIVE_INFINITY);
      ranges.set('age', range);
    }
    if (condition.type === 'flag') {
      if (flags.has(condition.key) && flags.get(condition.key) !== condition.value) reasons.push(`Flag ${condition.key} is required to be both true and false.`);
      flags.set(condition.key, condition.value);
    }
    if (condition.type === 'inventory') {
      if (owners.has(condition.itemId) && owners.get(condition.itemId) !== condition.owner) reasons.push(`Unique item ${condition.itemId} cannot belong to two owners.`);
      owners.set(condition.itemId, condition.owner);
    }
    if (condition.type === 'weather' || condition.type === 'biome') {
      const previous = intersections.get(condition.type);
      intersections.set(condition.type, new Set(condition.values.filter(value => previous === undefined || previous.has(value))));
    }
  }
  for (const [key, range] of ranges) if (range.minimum > range.maximum) reasons.push(`Contradictory bounds for ${key}: ${range.minimum} > ${range.maximum}.`);
  for (const [key, values] of intersections) if (values.size === 0) reasons.push(`No ${key} can satisfy all conditions.`);
  return reasons;
}

/** Structural validation plus conservative static coverage analysis; not a solver for future game state. */
export function validateContent(input: unknown): CoverageIssue[] {
  const parsed = contentPackSchema.safeParse(input);
  if (!parsed.success) return parsed.error.issues.map(issue => ({ severity: 'error', code: 'schema', path: issue.path.join('.'), message: issue.message }));
  const pack = parsed.data;
  const issues: CoverageIssue[] = [];
  const add = (severity: CoverageIssue['severity'], code: string, path: string, message: string): void => { issues.push({ severity, code, path, message }); };
  const events = new Map(pack.events.map(event => [event.id, event]));
  const used = new Set<string>();
  const checkReference = (id: string, category: ContentCategory, path: string): void => {
    used.add(id);
    const texts = pack.texts.filter(text => text.id === id);
    if (texts.length === 0) add('error', 'missing-text', path, `Narrative text ${id} is missing.`);
    for (const text of texts) if (text.category !== category) add('error', 'category-mismatch', path, `${id} has category ${text.category}; expected ${category}.`);
    for (const locale of pack.locales) if (!texts.some(text => text.locale === locale)) add('error', 'missing-translation', path, `${id} has no ${locale} translation.`);
  };
  const seenEvents = new Set<string>();
  const graph = new Map<string, string[]>();
  for (const [index, event] of pack.events.entries()) {
    const path = `events.${index}`;
    if (seenEvents.has(event.id)) add('error', 'duplicate-event', path, `Duplicate event ID ${event.id}.`);
    seenEvents.add(event.id);
    for (const reason of impossibleConditions(event.conditions)) add('error', 'impossible-event', `${path}.conditions`, reason);
    if (event.category === 'intimacy' && !event.conditions.some(condition => condition.type === 'consent')) add('error', 'missing-consent', path, 'Intimacy requires an explicit consent condition.');
    if (event.choices.length === 0 && event.consequences.length === 0) add('error', 'no-consequence', path, 'Event has neither consequences nor choices.');
    for (const id of [...event.textIds, event.fallbackTextId]) checkReference(id, event.category, `${path}.textIds`);
    const choices = new Set<string>();
    for (const [choiceIndex, choice] of event.choices.entries()) {
      const choicePath = `${path}.choices.${choiceIndex}`;
      if (choice.id.startsWith('__')) add('error', 'reserved-choice', choicePath, 'Choice IDs beginning with __ are reserved for engine controls.');
      if (choices.has(choice.id)) add('error', 'duplicate-choice', choicePath, `Duplicate choice ID ${choice.id}.`);
      choices.add(choice.id);
      if (choice.consequences.length === 0) add('error', 'empty-choice', choicePath, 'Choice has no consequence.');
      for (const reason of impossibleConditions([...event.conditions, ...choice.conditions])) add('error', 'impossible-choice', `${choicePath}.conditions`, reason);
      checkReference(choice.labelId, event.category, `${choicePath}.labelId`);
    }
    const consequences = [...event.consequences, ...event.choices.flatMap(choice => choice.consequences)];
    const targets: string[] = [];
    for (const consequence of consequences) {
      if (consequence.type === 'followup') {
        targets.push(consequence.eventId);
        if (!events.has(consequence.eventId)) add('error', 'missing-event', path, `Follow-up event ${consequence.eventId} is missing.`);
      }
      if (consequence.type === 'money' || consequence.type === 'item') {
        if (consequence.from === consequence.to) add('error', 'invalid-transfer', path, 'Transfer sender and recipient must differ.');
      }
      if (consequence.type === 'memory') {
        for (const match of consequence.text.matchAll(variablePattern)) if (!narrativeVariables.includes(match[1] as typeof narrativeVariables[number])) add('error', 'undefined-variable', path, `Unknown memory variable ${match[1]}.`);
      }
    }
    graph.set(event.id, targets);
  }
  const seenTexts = new Set<string>();
  for (const [index, text] of pack.texts.entries()) {
    const path = `texts.${index}`;
    const signature = `${text.id}:${text.locale}:${text.text}`;
    if (seenTexts.has(signature)) add('warning', 'duplicate-text', path, `Exact duplicate ${text.id}/${text.locale} changes selection weights.`);
    seenTexts.add(signature);
    if (!used.has(text.id)) add('warning', 'unused-text', path, `Text ${text.id} is not referenced by any event or choice.`);
    if (!pack.locales.includes(text.locale)) add('warning', 'undeclared-locale', path, `Locale ${text.locale} is not declared by this pack.`);
    const placeholders = new Set([...text.text.matchAll(variablePattern)].map(match => match[1]!));
    for (const name of placeholders) {
      if (!text.variables.includes(name)) add('error', 'undeclared-variable', path, `Placeholder ${name} is absent from variables.`);
      if (!narrativeVariables.includes(name as typeof narrativeVariables[number])) add('error', 'undefined-variable', path, `No context provider defines ${name}.`);
    }
    for (const name of text.variables) {
      if (!narrativeVariables.includes(name as typeof narrativeVariables[number])) add('error', 'undefined-variable', path, `No context provider defines ${name}.`);
      if (!placeholders.has(name)) add('warning', 'unused-variable', path, `Declared variable ${name} is unused.`);
    }
    for (const reason of impossibleConditions(text.conditions)) add('warning', 'impossible-text', `${path}.conditions`, reason);
  }
  const visited = new Set<string>();
  const active = new Set<string>();
  const cycleEdges = new Set<string>();
  const visit = (id: string): void => {
    if (visited.has(id)) return;
    active.add(id);
    for (const target of graph.get(id) ?? []) {
      if (active.has(target)) cycleEdges.add(`${id} -> ${target}`);
      else visit(target);
    }
    active.delete(id); visited.add(id);
  };
  for (const id of graph.keys()) visit(id);
  for (const edge of cycleEdges) add('warning', 'followup-cycle', 'events', `Follow-up cycle ${edge}; runtime depth is capped and delays must be positive.`);
  return issues;
}

export interface AuthorTextTemplate { id: string; locale: string; category: ContentCategory; tags: string[]; weight: number; priority: number; conditions: never[]; variables: string[]; text: string }
/** Produces only missing records. Blank text is intentional author work, never runtime fallback. */
export function generateTextTemplates(pack: ContentPack): AuthorTextTemplate[] {
  const references = new Map<string, ContentCategory>();
  for (const event of pack.events) {
    for (const id of [...event.textIds, event.fallbackTextId, ...event.choices.map(choice => choice.labelId)]) references.set(id, event.category);
  }
  const templates: AuthorTextTemplate[] = [];
  for (const [id, category] of references) {
    for (const locale of pack.locales) {
      if (!pack.texts.some(text => text.id === id && text.locale === locale)) templates.push({ id, locale, category, tags: [], weight: 1, priority: 0, conditions: [], variables: [], text: '' });
    }
  }
  return templates;
}
