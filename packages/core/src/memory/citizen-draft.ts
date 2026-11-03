import type { Citizen, CitizenPatch } from '../model';

const immutable = new WeakSet<object>();
/** Freezing is never performed here: a failed transaction must not freeze its source. */
function deeplyImmutable(value: object, visiting = new Set<object>()): boolean {
  if (immutable.has(value) || visiting.has(value)) return true;
  if (!Object.isFrozen(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) return false;
  visiting.add(value);
  for (const key of Reflect.ownKeys(value)) {
    const property = Object.getOwnPropertyDescriptor(value, key)!;
    if (!('value' in property)) return false;
    if (property.value && typeof property.value === 'object' && !deeplyImmutable(property.value as object, visiting)) return false;
  }
  immutable.add(value); return true;
}

/**
 * Conservative selective-copy experiment: only proven deeply frozen branches may
 * be shared. All mutable branches and every incoming patch are detached.
 * This is intentionally not installed in StateResolver without runtime evidence.
 */
export function cloneCitizenForWrite(source: Citizen, patch: CitizenPatch = {}): Citizen {
  const result = { ...source };
  const mutable: Record<string, unknown> = {};
  const fields = Object.keys(source) as (keyof Citizen)[];
  for (const field of fields) {
    if (Object.hasOwn(patch, field)) continue;
    const value = source[field];
    if (value && typeof value === 'object' && !deeplyImmutable(value)) mutable[field] = value;
  }
  return Object.assign(result, structuredClone(mutable), structuredClone(patch));
}
