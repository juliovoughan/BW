/** Count the UTF-8 bytes of JSON without building a document-sized string or buffer.
 * Supports ordinary JSON objects/arrays and JSON.stringify's undefined omission.
 * Class instances/toJSON hooks are rejected: persistent state must be plain data.
 */
export function jsonByteLength(value: unknown): number {
  const ancestors = new Set<object>();
  function count(field: unknown, arrayElement = false): number | undefined {
    if (field === null) return 4;
    switch (typeof field) {
      case 'string': return jsonStringByteLength(field);
      case 'number': return Number.isFinite(field) ? String(Object.is(field, -0) ? 0 : field).length : 4;
      case 'boolean': return field ? 4 : 5;
      case 'undefined': case 'function': case 'symbol': return arrayElement ? 4 : undefined;
      case 'bigint': throw new TypeError('BigInt is not JSON serializable.');
      case 'object': {
        if (ancestors.has(field)) throw new TypeError('Circular JSON value.');
        const prototype: unknown = Object.getPrototypeOf(field);
        if (!Array.isArray(field) && prototype !== Object.prototype && prototype !== null) throw new TypeError('JSON byte counting requires plain data.');
        if (typeof (field as Record<string, unknown>).toJSON === 'function') throw new TypeError('JSON byte counting does not invoke toJSON hooks.');
        ancestors.add(field);
        let bytes = 2, entries = 0;
        if (Array.isArray(field)) {
          for (let index = 0; index < field.length; index++) { if (entries++) bytes++; bytes += count(field[index], true)!; }
        } else {
          for (const key in field) {
            if (!Object.prototype.hasOwnProperty.call(field, key)) continue;
            const size = count((field as Record<string, unknown>)[key]);
            if (size === undefined) continue;
            if (entries++) bytes++;
            bytes += jsonStringByteLength(key) + 1 + size;
          }
        }
        ancestors.delete(field);
        if (!Number.isSafeInteger(bytes)) throw new RangeError('JSON size exceeds the exact integer range.');
        return bytes;
      }
    }
  }
  const result = count(value);
  if (result === undefined) throw new TypeError('Root value is not JSON serializable.');
  return result;
}

/** Native well-formed JSON escaping and UTF-8 size, including unpaired surrogates. */
export function jsonStringByteLength(value: string): number {
  let bytes = 2;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code === 34 || code === 92 || code === 8 || code === 9 || code === 10 || code === 12 || code === 13) bytes += 2;
    else if (code < 32) bytes += 6;
    else if (code < 128) bytes++;
    else if (code < 2048) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) { bytes += 4; index++; } else bytes += 6;
    } else if (code >= 0xdc00 && code <= 0xdfff) bytes += 6;
    else bytes += 3;
  }
  return bytes;
}
