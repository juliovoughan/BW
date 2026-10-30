import { z } from 'zod';
import raw from './catalog.json';
const good = z.strictObject({ id: z.string().min(1), name: z.string().min(1), basePriceCents: z.number().int().positive(), nutrition: z.number().min(0).max(100) });
const schema = z.strictObject({ version: z.literal(1), goods: z.array(good).min(1), recipes: z.array(z.strictObject({ id: z.string().min(1), input: z.string(), inputQuantity: z.number().int().positive(), output: z.string(), outputQuantity: z.number().int().positive() })) });
export const economyCatalog = schema.parse(raw);
const ids = new Set(economyCatalog.goods.map(g => g.id));
if (ids.size !== economyCatalog.goods.length || economyCatalog.recipes.some(r => !ids.has(r.input) || !ids.has(r.output))) throw new Error('Invalid economic catalog references.');
