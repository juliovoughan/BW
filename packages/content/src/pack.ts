import data from './data/prototype.json';
import { contentPackSchema } from './schema';

/** Content files are parsed at the boundary; author errors fail before a world is changed. */
export const contentPack = contentPackSchema.parse(data);
