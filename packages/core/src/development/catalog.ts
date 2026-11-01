import { z } from 'zod';
import raw from './catalog.json';

const identifier = z.string().min(1).max(80).regex(/^[a-z][a-z0-9-]*$/);
const positive = z.number().int().positive();
const definition = z.strictObject({ id: identifier, name: z.string().min(1) });
export const developmentCatalogSchema = z.strictObject({
  version: z.literal(1),
  personalityRules: z.strictObject({ acquisitionDays: positive, initialIntensity: z.number().int().min(1).max(100), reinforcementPerDay: positive, contradictionPerDay: positive, minimumContradictionDays: positive }),
  skillRules: z.strictObject({ acquisitionXp: positive, maxLevel: z.number().int().min(1).max(100), levelFactor: positive, graceMinutes: positive, decayXpPerDay: positive, xpPerMinute: positive }),
  socialRules: z.strictObject({ acquisitionDays: positive, recoveryDays: positive }),
  personalities: z.array(definition.extend({ modifiers: z.strictObject({ sociability: z.number().min(-100).max(100).optional(), diligence: z.number().min(-100).max(100).optional(), courage: z.number().min(-100).max(100).optional(), curiosity: z.number().min(-100).max(100).optional() }) })).min(1),
  skills: z.array(definition).min(1), social: z.array(definition).min(1), backgrounds: z.array(identifier), milestones: z.array(identifier),
}).superRefine((catalog, context) => {
  const all = [...catalog.personalities, ...catalog.skills, ...catalog.social].map(d => d.id).concat(catalog.backgrounds, catalog.milestones);
  if (new Set(all).size !== all.length) context.addIssue({ code: 'custom', message: 'Development IDs must be unique across categories.' });
  if (catalog.socialRules.recoveryDays > catalog.socialRules.acquisitionDays) context.addIssue({ code: 'custom', message: 'Recovery cannot require more support days than initial acquisition.' });
});
export const developmentCatalog = developmentCatalogSchema.parse(raw);
export type DevelopmentCatalog = z.infer<typeof developmentCatalogSchema>;
const personalities = new Map(developmentCatalog.personalities.map(d => [d.id, d]));
const skills = new Map(developmentCatalog.skills.map(d => [d.id, d]));
const socials = new Map(developmentCatalog.social.map(d => [d.id, d]));
export const personalityDefinition = (id: string) => personalities.get(id);
export const skillDefinition = (id: string) => skills.get(id);
export const socialDefinition = (id: string) => socials.get(id);
