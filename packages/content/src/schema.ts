import { z } from 'zod';

export const categorySchema = z.enum(['social', 'weather', 'mystery', 'violence', 'intimacy']);
export const needSchema = z.enum(['hunger', 'energy', 'social', 'safety']);
const comparisonShape = { operator: z.enum(['gte', 'lte']), value: z.number().finite() };
export const conditionSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('flag'), key: z.string().min(1), value: z.boolean() }),
  z.strictObject({ type: z.literal('age'), minimum: z.number().int().min(18), maximum: z.number().int().min(18).optional() }),
  z.strictObject({ type: z.literal('weather'), values: z.array(z.enum(['clear', 'cloudy', 'fog', 'rain', 'snow', 'storm'])).min(1) }),
  z.strictObject({ type: z.literal('need'), key: needSchema, ...comparisonShape }),
  z.strictObject({ type: z.literal('personality'), key: z.enum(['sociability', 'diligence', 'courage', 'curiosity']), ...comparisonShape }),
  z.strictObject({ type: z.literal('relationship'), key: z.enum(['affinity', 'trust']), ...comparisonShape }),
  z.strictObject({ type: z.literal('inventory'), itemId: z.string().min(1), owner: z.enum(['actor', 'player']) }),
  z.strictObject({ type: z.literal('knowledge'), id: z.string().min(1) }),
  z.strictObject({ type: z.literal('time'), startHour: z.number().int().min(0).max(23), endHour: z.number().int().min(0).max(24) }),
  z.strictObject({ type: z.literal('biome'), values: z.array(z.enum(['coast', 'town', 'forest', 'wetland', 'island'])).min(1) }),
  // Consent is a persistent, explicit flag scoped to this player and actor.
  z.strictObject({ type: z.literal('consent'), key: z.string().min(1) }),
]);
export const consequenceSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('flag'), key: z.string().min(1), value: z.boolean() }),
  z.strictObject({ type: z.literal('relationship'), affinity: z.number().finite().min(-100).max(100), trust: z.number().finite().min(-100).max(100) }),
  z.strictObject({ type: z.literal('memory'), kind: z.string().min(1), text: z.string().min(1), importance: z.number().min(0).max(1) }),
  z.strictObject({ type: z.literal('need'), key: needSchema, delta: z.number().finite().min(-100).max(100) }),
  z.strictObject({ type: z.literal('knowledge'), id: z.string().min(1) }),
  z.strictObject({ type: z.literal('money'), from: z.enum(['actor', 'player']), to: z.enum(['actor', 'player']), amountCents: z.number().int().positive(), reason: z.string().min(1) }),
  z.strictObject({ type: z.literal('item'), itemId: z.string().min(1), from: z.enum(['actor', 'player']), to: z.enum(['actor', 'player']) }),
  z.strictObject({ type: z.literal('followup'), eventId: z.string().min(1), delayMinutes: z.number().int().min(1).max(525600) }),
]);
export const textSchema = z.strictObject({
  id: z.string().min(1), locale: z.string().min(2), category: categorySchema,
  tags: z.array(z.string()).default([]), weight: z.number().positive().default(1), priority: z.number().int().default(0),
  conditions: z.array(conditionSchema).default([]), variables: z.array(z.string()).default([]), text: z.string().min(1),
});
export const choiceSchema = z.strictObject({
  id: z.string().min(1), labelId: z.string().min(1), conditions: z.array(conditionSchema).default([]),
  consequences: z.array(consequenceSchema),
});
export const eventSchema = z.strictObject({
  id: z.string().min(1), category: categorySchema, tags: z.array(z.string()).default([]),
  probability: z.number().min(0).max(1), cooldownMinutes: z.number().int().min(1),
  radiusMetres: z.number().positive().default(250), automatic: z.boolean().default(false),
  conditions: z.array(conditionSchema).default([]),
  modifiers: z.array(z.strictObject({ conditions: z.array(conditionSchema), factor: z.number().finite().min(0).max(100) })).default([]),
  textIds: z.array(z.string().min(1)).min(1), fallbackTextId: z.string().min(1),
  consequences: z.array(consequenceSchema).default([]), choices: z.array(choiceSchema).default([]),
});
export const contentPackSchema = z.strictObject({
  version: z.literal(1), locales: z.array(z.string().min(2)).min(1),
  events: z.array(eventSchema), texts: z.array(textSchema),
});
export type ContentCategory = z.infer<typeof categorySchema>;
export type NarrativeCondition = z.infer<typeof conditionSchema>;
export type NarrativeConsequence = z.infer<typeof consequenceSchema>;
export type NarrativeChoice = z.infer<typeof choiceSchema>;
export type NarrativeText = z.infer<typeof textSchema>;
export type NarrativeEvent = z.infer<typeof eventSchema>;
export type ContentPack = z.infer<typeof contentPackSchema>;

export interface ContentPreferences {
  /** Defaults exclude violence and intimacy. All interactions still require adult characters. */
  allowedCategories: ContentCategory[];
  hiddenCategories: ContentCategory[];
}
export const defaultContentPreferences: ContentPreferences = {
  allowedCategories: ['social', 'weather', 'mystery'], hiddenCategories: [],
};
