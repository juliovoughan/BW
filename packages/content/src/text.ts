import type { RandomStreams } from '@blackwater/core';
import { contextVariables, matchesConditions, type NarrativeContext } from './conditions';
import type { ContentPack, NarrativeText } from './schema';

export const variablePattern = /\{([a-zA-Z][a-zA-Z0-9_]*)\}/g;

/** Fails on missing variables; templates cannot silently leak unresolved tokens to the player. */
export function renderText(template: string, variables: Readonly<Record<string, string | number>>): string {
  return template.replace(variablePattern, (_match: string, key: string) => {
    const value = variables[key];
    if (value === undefined) throw new Error(`Undefined narrative variable: ${key}`);
    return String(value);
  });
}

export interface TextSelection { id: string; locale: string; text: string }
export function selectText(
  pack: ContentPack, textIds: readonly string[], context: NarrativeContext, rng: RandomStreams,
  options: { locale?: string; fallbackTextId?: string; tags?: readonly string[] } = {},
): TextSelection | undefined {
  const variables = contextVariables(context);
  const eligible = (text: NarrativeText): boolean => matchesConditions(text.conditions, context)
    && text.variables.every(variable => variables[variable] !== undefined)
    && (text.tags.length === 0 || (options.tags ?? []).every(tag => text.tags.includes(tag)));
  const locales = [...new Set([options.locale ?? 'pt', 'en', ...pack.locales])];
  // Exhaust preferred variants and their language fallbacks before the generic ID.
  for (const ids of [textIds, options.fallbackTextId === undefined ? [] : [options.fallbackTextId]]) {
    for (const locale of locales) {
      const variants = pack.texts.filter(text => ids.includes(text.id) && text.locale === locale && eligible(text));
      if (variants.length === 0) continue;
      const highestPriority = Math.max(...variants.map(text => text.priority));
      const candidates = variants.filter(text => text.priority === highestPriority);
      const weight = candidates.reduce((total, text) => total + text.weight, 0);
      let roll = rng.next('narrative:text') * weight;
      let chosen = candidates[candidates.length - 1]!;
      for (const candidate of candidates) {
        roll -= candidate.weight;
        if (roll < 0) { chosen = candidate; break; }
      }
      return { id: chosen.id, locale: chosen.locale, text: renderText(chosen.text, variables) };
    }
  }
  return undefined;
}
