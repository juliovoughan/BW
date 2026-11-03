import { z } from 'zod';
import raw from './catalog.json';
import type { IndustryRecipe } from './model';

const positive = z.number().int().positive();
const quantities = z.record(z.string().min(1), positive).refine(v => Object.keys(v).length > 0, 'Empty recipe side');
export const industryRecipeSchema = z.strictObject({
  id: z.string().min(1), name: z.string().min(1), inputs: quantities, outputs: quantities,
  workerMinutesPerBatch: positive, machineBatchesPerHour: positive, equipmentGoodId: z.string().min(1),
  outputGoodId: z.string().min(1), inputReserveBatches: positive, storageUnits: positive,
}).refine(r => !!r.outputs[r.outputGoodId], 'Primary output is missing')
  .refine(r => !Object.keys(r.inputs).some(id => id in r.outputs), 'Recipe cannot consume its own output');
export const industrySettingsSchema = z.strictObject({
  productionIntervalMinutes: positive, reviewIntervalMinutes: positive, demandLifetimeMinutes: positive,
  maxPriceChangeFraction: z.number().positive().max(1), minimumPriceMultiplier: z.number().positive(),
  maximumPriceMultiplier: z.number().positive(), wageCentsPerMinute: positive, staffingTarget: positive,
  hiringReserveDays: z.number().positive(),
}).refine(s => s.maximumPriceMultiplier > s.minimumPriceMultiplier, 'Price bounds inverted');
export const industryCatalogSchema = z.strictObject({
  version: z.literal(1),
  goods: z.array(z.strictObject({ id: z.string().min(1), name: z.string().min(1), basePriceCents: positive, nutrition: z.literal(0) })),
  recipes: z.array(industryRecipeSchema).min(1), settings: industrySettingsSchema,
  facilities: z.array(z.strictObject({ id: z.string().min(1), name: z.string().min(1), regionId: z.string().min(1), recipeId: z.string().min(1) })).min(1),
}).superRefine((c, ctx) => {
  for (const [key, values] of [['good', c.goods], ['recipe', c.recipes], ['facility', c.facilities]] as const) {
    if (new Set(values.map(v => v.id)).size !== values.length) ctx.addIssue({ code: 'custom', message: `Duplicate industry ${key}` });
  }
  for (const f of c.facilities) if (!c.recipes.some(r => r.id === f.recipeId)) ctx.addIssue({ code: 'custom', message: `Unknown facility recipe ${f.recipeId}` });
});
export const industryCatalog = industryCatalogSchema.parse(raw);
export function validateIndustryRecipes(recipes: Record<string, IndustryRecipe>, goodIds: ReadonlySet<string>): void {
  for (const [id, recipe] of Object.entries(recipes)) {
    const parsed = industryRecipeSchema.parse(recipe);
    if (parsed.id !== id) throw new Error('Industry recipe identity mismatch');
    for (const goodId of [...Object.keys(parsed.inputs), ...Object.keys(parsed.outputs), parsed.equipmentGoodId]) {
      if (!goodIds.has(goodId)) throw new Error(`Industry recipe references unknown good ${goodId}`);
    }
  }
}
