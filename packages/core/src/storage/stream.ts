/** Platform-neutral JSON streaming. No complete object or save-sized JSON string is built. */
export interface JsonStreamOptions { chunkBytes?: number; maxDepth?: number }
export interface JsonSink { write(chunk: Uint8Array): Promise<void> | void; close?(): Promise<void> | void; abort?(reason: unknown): Promise<void> | void }
export class StorageBudgetExceeded extends Error { constructor(readonly budgetBytes: number) { super(`JSON segment exceeds its ${budgetBytes}-byte budget`); this.name = 'StorageBudgetExceeded'; } }

function* quoted(value: string): Generator<string> {
  yield '"';
  // JSON.stringify is restricted to bounded primitive slices, never entire records or arrays.
  for (let start = 0; start < value.length;) {
    let end = Math.min(value.length, start + 1024);
    const last = value.charCodeAt(end - 1), next = value.charCodeAt(end);
    if (end < value.length && last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end--;
    yield JSON.stringify(value.slice(start, end)).slice(1, -1); start = end;
  }
  yield '"';
}
function* tokens(value: unknown, ancestors: Set<object>, depth: number, maxDepth: number, arrayItem = false): Generator<string> {
  if (depth > maxDepth) throw new RangeError('JSON nesting exceeds streaming depth limit');
  if (value === null || value === undefined && arrayItem) { yield 'null'; return; }
  if (typeof value === 'string') { yield* quoted(value); return; }
  if (typeof value === 'number') { if (!Number.isFinite(value)) throw new TypeError('Nonfinite numbers cannot be persisted'); yield JSON.stringify(value); return; }
  if (typeof value === 'boolean') { yield value ? 'true' : 'false'; return; }
  if (!value || typeof value !== 'object') throw new TypeError(`Unsupported JSON value: ${typeof value}`);
  if (ancestors.has(value)) throw new TypeError('Cyclic JSON value');
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) throw new TypeError('Only plain JSON records can be persisted');
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      yield '[';
      for (let index = 0; index < value.length; index++) { if (index) yield ','; yield* tokens(value[index], ancestors, depth + 1, maxDepth, true); }
      yield ']';
    } else {
      yield '{'; let first = true;
      for (const key of Object.keys(value)) {
        const field = (value as Record<string, unknown>)[key];
        if (field === undefined) continue;
        if (!first) yield ','; first = false; yield* quoted(key); yield ':'; yield* tokens(field, ancestors, depth + 1, maxDepth);
      }
      yield '}';
    }
  } finally { ancestors.delete(value); }
}

/** Each yielded byte buffer is independently owned and no larger than chunkBytes. */
export function* jsonChunks(value: unknown, options: JsonStreamOptions = {}): Generator<Uint8Array> {
  const size = options.chunkBytes ?? 16384, maxDepth = options.maxDepth ?? 256;
  if (!Number.isSafeInteger(size) || size < 1 || size > 16 * 1024 * 1024) throw new RangeError('Invalid JSON chunk budget');
  if (!Number.isSafeInteger(maxDepth) || maxDepth < 1) throw new RangeError('Invalid JSON depth budget');
  const encoder = new TextEncoder(); let buffer = new Uint8Array(size), used = 0;
  for (const token of tokens(value, new Set(), 0, maxDepth)) {
    const encoded = encoder.encode(token);
    for (let offset = 0; offset < encoded.length;) {
      const length = Math.min(size - used, encoded.length - offset);
      buffer.set(encoded.subarray(offset, offset + length), used); offset += length; used += length;
      if (used === size) { yield buffer; buffer = new Uint8Array(size); used = 0; }
    }
  }
  if (used) yield buffer.slice(0, used);
}
export async function* streamJson(value: unknown, options: JsonStreamOptions = {}): AsyncGenerator<Uint8Array> { yield* jsonChunks(value, options); }
export async function writeJsonStream(value: unknown, sink: JsonSink, options: JsonStreamOptions = {}): Promise<{ bytes: number; chunks: number }> {
  let bytes = 0, chunks = 0;
  try {
    for (const chunk of jsonChunks(value, options)) { await sink.write(chunk); bytes += chunk.byteLength; chunks++; }
    await sink.close?.(); return { bytes, chunks };
  } catch (error) { await sink.abort?.(error); throw error; }
}
export { jsonByteLength } from '../memory/json-size';
export function encodeJsonBounded(value: unknown, maxBytes: number, chunkBytes = 16384): Uint8Array {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new RangeError('Invalid JSON segment budget');
  const chunks: Uint8Array[] = []; let bytes = 0;
  for (const chunk of jsonChunks(value, { chunkBytes: Math.min(maxBytes, chunkBytes) })) { bytes += chunk.byteLength; if (bytes > maxBytes) throw new StorageBudgetExceeded(maxBytes); chunks.push(chunk); }
  const data = new Uint8Array(bytes); let offset = 0;
  for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.byteLength; }
  return data;
}
