import { z } from 'zod';
import { personalityDefinition } from '@blackwater/core';
import rawCatalog from './catalog.json';

const identifier = z.string().min(1).max(80).regex(/^[a-z][a-z0-9-]*$/);
export const appearanceSchema = z.strictObject({
  gender: z.enum(['female', 'male', 'nonbinary']), hairStyle: identifier, face: identifier,
  skin: z.number().int().min(0).max(0xffffff), hair: z.number().int().min(0).max(0xffffff), shirt: z.number().int().min(0).max(0xffffff),
});
const characterSchema = z.strictObject({
  name: z.string().trim().min(1).max(64).refine(name => !/\p{Cc}/u.test(name), 'Names cannot contain control characters.'),
  age: z.number().int().min(18).max(120), appearance: appearanceSchema,
});
export const creationOptionsSchema = z.discriminatedUnion('mode', [
  characterSchema.extend({ mode: z.literal('custom'), scenarioId: identifier, extraTraitId: identifier.optional() }).strict(),
  z.strictObject({ mode: z.literal('challenge'), challengeId: identifier }),
]);
export type CreationOptions = z.infer<typeof creationOptionsSchema>;
const objectiveSchema = z.strictObject({
  id: identifier, label: z.string().min(1), kind: z.enum(['wages', 'purchases', 'goods', 'job', 'need', 'flag', 'action']),
  target: z.number().int().positive(), goodId: identifier.optional(), need: z.enum(['hunger', 'energy', 'social', 'safety']).optional(),
  flag: z.string().min(1).optional(), actionKind: z.enum(['eat', 'rest', 'wash', 'read', 'work']).optional(),
});
export const creationCatalogSchema = z.strictObject({
  version: z.literal(1), hairStyles: z.array(identifier).min(1), faces: z.array(identifier).min(1),
  traits: z.array(z.strictObject({ id: identifier, name: z.string().min(1) })), creationTraits: z.array(identifier),
  scenarios: z.array(z.strictObject({
    id: identifier, name: z.string().min(1), description: z.string().min(1), balanceCents: z.number().int().nonnegative(),
    traits: z.array(identifier), housed: z.boolean(), ownedHome: z.boolean(), rentCents: z.number().int().nonnegative(),
    employed: z.boolean(), goods: z.record(identifier, z.number().int().nonnegative()),
  })),
  challenges: z.array(z.strictObject({
    id: identifier, name: z.string().min(1), available: z.boolean(), unavailableReason: z.string().min(1).optional(),
    scenarioId: identifier, character: characterSchema, traits: z.array(identifier), rewardTraitId: identifier.optional(), objectives: z.array(objectiveSchema),
  })),
}).superRefine((pack, ctx) => {
  const error = (message: string) => ctx.addIssue({ code: 'custom', message });
  for (const [label, entries] of [['traits', pack.traits], ['scenarios', pack.scenarios], ['challenges', pack.challenges]] as const) {
    if (new Set(entries.map(entry => entry.id)).size !== entries.length) error(`Duplicate ${label} ID.`);
  }
  const traits = new Set(pack.traits.map(trait => trait.id));
  const scenarios = new Set(pack.scenarios.map(scenario => scenario.id));
  for (const id of pack.creationTraits) if (!personalityDefinition(id)) error(`Creation choices must be personality traits: ${id}.`);
  for (const id of [...pack.creationTraits, ...pack.scenarios.flatMap(scenario => scenario.traits), ...pack.challenges.flatMap(challenge => [...challenge.traits, ...(challenge.rewardTraitId ? [challenge.rewardTraitId] : [])])]) if (!traits.has(id)) error(`Unknown trait ${id}.`);
  for (const challenge of pack.challenges) {
    if (!scenarios.has(challenge.scenarioId)) error(`Unknown scenario ${challenge.scenarioId}.`);
    if (challenge.available && challenge.objectives.length === 0) error(`Available challenge ${challenge.id} has no objectives.`);
    if (!challenge.available && !challenge.unavailableReason) error(`Unavailable challenge ${challenge.id} needs a reason.`);
    if (new Set(challenge.objectives.map(objective => objective.id)).size !== challenge.objectives.length) error(`Duplicate objectives in ${challenge.id}.`);
    for (const objective of challenge.objectives) {
      if (objective.kind === 'goods' && !objective.goodId || objective.kind === 'need' && !objective.need || objective.kind === 'flag' && !objective.flag || objective.kind === 'action' && !objective.actionKind) error(`Incomplete objective ${challenge.id}/${objective.id}.`);
    }
    if (!pack.hairStyles.includes(challenge.character.appearance.hairStyle) || !pack.faces.includes(challenge.character.appearance.face)) error(`Unsupported appearance in ${challenge.id}.`);
  }
  for (const scenario of pack.scenarios) {
    if (new Set(scenario.traits).size !== scenario.traits.length) error(`Duplicate traits in ${scenario.id}.`);
    if ((!scenario.housed || scenario.ownedHome) && scenario.rentCents !== 0) error(`Invalid rent in ${scenario.id}.`);
  }
});
export const creationCatalog = creationCatalogSchema.parse(rawCatalog);
export type CreationCatalog = z.infer<typeof creationCatalogSchema>;
export type ChallengeDefinition = CreationCatalog['challenges'][number];
export type ChallengeObjective = ChallengeDefinition['objectives'][number];
