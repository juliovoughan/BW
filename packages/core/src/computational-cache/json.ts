/** Strict, bounded JSON input; getters, class instances and undefined are refused. */
export function cacheJson(value: unknown, maxBytes: number): string {
  let nodes = 0, remaining = maxBytes;
  const visit = (item: unknown, depth: number): unknown => {
    if (++nodes > 100_000 || depth > 40) throw new Error('Computational cache value exceeds structural budget');
    if (item === null || typeof item === 'boolean') return item;
    if (typeof item === 'number') { if (!Number.isFinite(item)) throw new Error('Non-finite computational cache number'); return item; }
    if (typeof item === 'string') { remaining -= item.length; if (remaining < 0) throw new Error('Computational cache value exceeds byte budget'); return item; }
    if (typeof item !== 'object') throw new Error('Computational cache values must be JSON');
    if (Array.isArray(item)) return Array.from({ length: item.length }, (_, index) => {
      const descriptor = Object.getOwnPropertyDescriptor(item, String(index));
      if (!descriptor || !('value' in descriptor)) throw new Error('Computational cache arrays must contain data properties');
      return visit(descriptor.value, depth + 1);
    });
    const prototype: unknown = Object.getPrototypeOf(item);
    if (prototype !== null && prototype !== Object.prototype) throw new Error('Computational cache values must be plain JSON');
    const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(item).sort()) {
      const descriptor = Object.getOwnPropertyDescriptor(item, key)!;
      if (!('value' in descriptor)) throw new Error('Computational cache values cannot contain accessors');
      remaining -= key.length;
      if (remaining < 0) throw new Error('Computational cache value exceeds byte budget');
      result[key] = visit(descriptor.value, depth + 1);
    }
    return result;
  };
  const json = JSON.stringify(visit(value, 0));
  if (new TextEncoder().encode(json).byteLength > maxBytes) throw new Error('Computational cache value exceeds byte budget');
  return json;
}
