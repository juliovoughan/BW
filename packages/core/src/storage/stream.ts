/** Platform-neutral JSON streaming. No complete object or save-sized JSON string is built. */
export interface JsonStreamOptions { chunkBytes?: number; maxDepth?: number }
export interface JsonSink { write(chunk: Uint8Array): Promise<void> | void; close?(): Promise<void> | void; abort?(reason: unknown): Promise<void> | void }
export class StorageBudgetExceeded extends Error { constructor(readonly budgetBytes: number) { super(`JSON segment exceeds its ${budgetBytes}-byte budget`); this.name = 'StorageBudgetExceeded'; } }

function* quoted(value: string): Generator<string> {
  yield '"';
  // Quoting the fallback path never builds an unbounded primitive string.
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
  // Native serialization is used only after an exact, bounded proof. Large
  // containers stop the scan at 16 KiB and recurse into independently bounded
  // children. No whole-save or unbounded record string is ever constructed.
  try {
    boundedLength(value, 16384, true, maxDepth - depth, true);
    yield JSON.stringify(value); return;
  } catch (error) { if (!(error instanceof StorageBudgetExceeded) && !(error instanceof NativeEncodingUnavailable)) throw error; }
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
  // Ledger exports often stream one small transaction at a time. Allocate its
  // exact byte length instead of a full 16 KiB buffer and an additional slice.
  try {
    const bound = boundedLength(value, Math.min(size, 16384), true, maxDepth, true), data = new TextEncoder().encode(JSON.stringify(value));
    if (data.byteLength > bound) throw new Error('Bounded JSON changed during encoding');
    yield data; return;
  } catch (error) { if (!(error instanceof StorageBudgetExceeded) && !(error instanceof NativeEncodingUnavailable)) throw error; }
  let buffer = new Uint8Array(size), used = 0;
  // Small punctuation/key tokens dominate saves. Encoding each token through
  // TextEncoder allocated millions of transient buffers; write UTF-8 directly.
  for (const token of tokens(value, new Set(), 0, maxDepth)) {
    for (let at = 0; at < token.length; at++) {
      let code = token.charCodeAt(at);
      if (code < 0x80) {
        buffer[used++] = code;
        if (used === size) { yield buffer; buffer = new Uint8Array(size); used = 0; }
        continue;
      }
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = token.charCodeAt(at + 1);
        if (next >= 0xdc00 && next <= 0xdfff) { code = 0x10000 + ((code - 0xd800) << 10) + next - 0xdc00; at++; }
        else code = 0xfffd;
      } else if (code >= 0xdc00 && code <= 0xdfff) code = 0xfffd;
      const length = code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
      for (let index = 0; index < length; index++) {
        buffer[used++] = index === 0 ? (length === 2 ? 0xc0 : length === 3 ? 0xe0 : 0xf0) | (code >> (6 * (length - 1))) : 0x80 | ((code >> (6 * (length - index - 1))) & 0x3f);
        if (used === size) { yield buffer; buffer = new Uint8Array(size); used = 0; }
      }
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
/** Exact, short-circuit sizing for a bounded plain-data subtree. Never serializes it. */
export function jsonByteLengthBounded(value: unknown, maxBytes: number): number {
  return boundedLength(value, maxBytes, false);
}
class NativeEncodingUnavailable extends Error {}
function boundedLength(value: unknown, maxBytes: number, native: boolean, maxDepth = 256, conservative = false): number {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new RangeError('Invalid JSON segment budget');
  let bytes = 0;
  const ancestors = new Set<object>();
  const hasHook = (prototype: object) => { const descriptor = Object.getOwnPropertyDescriptor(prototype, 'toJSON'); return !!descriptor && (!('value' in descriptor) || typeof descriptor.value === 'function'); };
  const objectHook = native && hasHook(Object.prototype), arrayHook = native && hasHook(Array.prototype);
  const add = (amount: number) => { bytes += amount; if (bytes > maxBytes) throw new StorageBudgetExceeded(maxBytes); };
  const string = (text: string) => {
    // Six bytes per UTF-16 code unit covers every JSON escape and UTF-8 case.
    // Streaming only needs a safe upper bound; exact checkpoint page sizing
    // retains the character scan below. This avoids rescanning all text.
    if (conservative) { add(2 + text.length * 6); return; }
    add(2);
    for (let at = 0; at < text.length; at++) {
      const code = text.charCodeAt(at);
      if (code === 34 || code === 92 || code === 8 || code === 9 || code === 10 || code === 12 || code === 13) add(2);
      else if (code < 32) add(6);
      else if (code < 128) add(1);
      else if (code < 2048) add(2);
      else if (code >= 0xd800 && code <= 0xdbff) { const next = text.charCodeAt(at + 1); if (next >= 0xdc00 && next <= 0xdfff) { add(4); at++; } else add(6); }
      else if (code >= 0xdc00 && code <= 0xdfff) add(6);
      else add(3);
    }
  };
  function visit(field: unknown, depth: number, arrayItem = false): void {
    if (depth > maxDepth) throw new RangeError('JSON nesting exceeds streaming depth limit');
    if (field === null || field === undefined && arrayItem) { add(4); return; }
    if (typeof field === 'string') { string(field); return; }
    if (typeof field === 'number') {
      if (!Number.isFinite(field)) throw new TypeError('Nonfinite numbers cannot be persisted');
      // Finite JSON numbers use the same ASCII decimal as String (including -0 → "0").
      // Only count here; the actual page is still encoded by the native serializer.
      add(String(field).length); return;
    }
    if (typeof field === 'boolean') { add(field ? 4 : 5); return; }
    if (!field || typeof field !== 'object') throw new TypeError(`Unsupported JSON value: ${typeof field}`);
    if (ancestors.has(field)) throw new TypeError('Cyclic JSON value');
    const array = Array.isArray(field), prototype = Object.getPrototypeOf(field);
    if (!array && prototype !== Object.prototype && prototype !== null) throw new TypeError('Only plain JSON records can be persisted');
    // Native JSON must never invoke a hook or getter which the streaming format
    // does not invoke, nor observe an accessor twice while proving its budget.
    if (native) {
      const hook = Object.getOwnPropertyDescriptor(field, 'toJSON');
      if (hook && (!('value' in hook) || typeof hook.value === 'function') || objectHook || array && (arrayHook || prototype !== Array.prototype && prototype !== null)) throw new NativeEncodingUnavailable();
    }
    ancestors.add(field); add(2);
    try {
      if (array) {
        for (let at = 0; at < field.length; at++) {
          if (native) {
            let owner: object | null = field;
            while (owner) {
              const descriptor = Object.getOwnPropertyDescriptor(owner, String(at));
              if (descriptor) { if (!('value' in descriptor)) throw new NativeEncodingUnavailable(); break; }
              owner = Object.getPrototypeOf(owner) as object | null;
            }
          }
          if (at) add(1); visit(field[at], depth + 1, true);
        }
      } else {
        let entries = 0;
        for (const key of Object.keys(field)) {
          if (native) { const descriptor = Object.getOwnPropertyDescriptor(field, key)!; if (!('value' in descriptor)) throw new NativeEncodingUnavailable(); }
          const entry = (field as Record<string, unknown>)[key]; if (entry === undefined) continue;
          if (entries++) add(1); string(key); add(1); visit(entry, depth + 1);
        }
      }
    } finally { ancestors.delete(field); }
  }
  visit(value, 0); return bytes;
}
export function encodeJsonBounded(value: unknown, maxBytes: number, chunkBytes = 16384): Uint8Array {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new RangeError('Invalid JSON segment budget');
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 1 || chunkBytes > 16 * 1024 * 1024) throw new RangeError('Invalid JSON chunk budget');
  try {
    // The exact scan stops at the budget, before JSON.stringify can see a world-
    // sized value. Only a proven bounded, accessor-free subtree uses the native
    // serializer. Its temporary string and UTF-8 output are limited by maxBytes.
    const expected = boundedLength(value, maxBytes, true);
    const text = JSON.stringify(value), data = new Uint8Array(expected);
    const encoded = new TextEncoder().encodeInto(text, data);
    if (encoded.written !== expected || encoded.read !== text.length) throw new Error('Bounded JSON changed during encoding');
    return data;
  } catch (error) { if (!(error instanceof NativeEncodingUnavailable)) throw error; }
  // Accessors retain the original one-pass streaming semantics.
  const chunks: Uint8Array[] = []; let bytes = 0;
  for (const chunk of jsonChunks(value, { chunkBytes: Math.min(maxBytes, chunkBytes) })) { bytes += chunk.byteLength; if (bytes > maxBytes) throw new StorageBudgetExceeded(maxBytes); chunks.push(chunk); }
  const data = new Uint8Array(bytes); let offset = 0;
  for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.byteLength; }
  return data;
}
