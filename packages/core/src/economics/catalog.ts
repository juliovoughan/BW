import { z } from 'zod';
import raw from './catalog.json';

const positiveInteger = z.number().int().positive();
export const economicSettingsSchema = z.strictObject({
  marketIntervalMinutes: positiveInteger, businessIntervalMinutes: positiveInteger.min(1440), projectMinutes: positiveInteger,
  machineBatchesPerHour: z.number().positive(), workerMinutesPerBatch: z.number().positive(), storagePerOven: positiveInteger,
  desiredReserveDays: z.number().positive(), maxPriceChangePerHour: z.number().positive().max(1),
  minimumPriceMultiplier: z.number().positive(), maximumPriceMultiplier: z.number().positive(), targetMargin: z.number().nonnegative(),
  fixedCostPerDayCents: z.number().int().nonnegative(), insolvencyGraceDays: positiveInteger,
  equipmentPriceCents: positiveInteger, materialPriceCents: positiveInteger, materialsPerOven: positiveInteger,
  maxOvens: positiveInteger, hiringReserveDays: z.number().positive(), enableEntry: z.boolean(), staffMealBenefit: z.boolean(),
}).refine(s => s.maximumPriceMultiplier > s.minimumPriceMultiplier, 'Economic price limits must be ordered');
export const economicCatalogSchema = z.strictObject({
  version: z.literal(1),
  goods: z.array(z.strictObject({ id: z.enum(['cracker', 'oven', 'building-material']), name: z.string().min(1), basePriceCents: positiveInteger, nutrition: z.number().min(0).max(100) })).length(3),
  settings: economicSettingsSchema,
}).refine(c => new Set(c.goods.map(g => g.id)).size === c.goods.length, 'Duplicate economic good');
export const economicCatalog = economicCatalogSchema.parse(raw);
