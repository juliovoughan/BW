import { describe, expect, it, vi } from 'vitest';
import { encodeJsonBounded, jsonByteLengthBounded, jsonChunks, StorageBudgetExceeded } from '../packages/core/src/storage/stream';

describe('16.6 finite numeric save sizing', () => {
  it('preserves exact bytes and budget edges at exponent, integer and subnormal boundaries', () => {
    const magnitudes = [0, Number.MIN_VALUE, 2.225073858507201e-308, 2.2250738585072014e-308,
      1e-7, 9.999999999999997e-7, 1e-6, 1.0000000000000002e-6, 0.1, 0.1 + 0.2,
      Number.MAX_SAFE_INTEGER, 2 ** 53, 1e20, 999999999999999900000, 1e21, 1.0000000000000001e21, Number.MAX_VALUE];
    for (const n of magnitudes.flatMap(value => [value, -value])) {
      const expected = Buffer.from(JSON.stringify([n]));
      expect(jsonByteLengthBounded([n], expected.length)).toBe(expected.length);
      expect(Buffer.from(encodeJsonBounded([n], expected.length))).toEqual(expected);
      expect(Buffer.concat([...jsonChunks([n], { chunkBytes: 1 })])).toEqual(expected);
      expect(() => jsonByteLengthBounded([n], expected.length - 1)).toThrow(StorageBudgetExceeded);
      expect(() => encodeJsonBounded([n], expected.length - 1)).toThrow(StorageBudgetExceeded);
    }
  });

  it('sizes mixed binary64 values without serializing every scalar separately', () => {
    const bits = new DataView(new ArrayBuffer(8)), numbers: number[] = [];
    // Vary mantissas and sign across every finite binary exponent.
    for (let exponent = 0; exponent < 2047; exponent++) {
      bits.setUint32(0, ((exponent & 1) << 31) | (exponent << 20) | (Math.imul(exponent, 2654435761) & 0xfffff));
      bits.setUint32(4, Math.imul(exponent + 1, 2246822519));
      numbers.push(bits.getFloat64(0));
    }
    const value = { tag: '🌊', numbers }, expected = Buffer.from(JSON.stringify(value));
    const native = vi.spyOn(JSON, 'stringify');
    try {
      const length = jsonByteLengthBounded(value, expected.length);
      const encoded = encodeJsonBounded(value, expected.length);
      const calls = native.mock.calls.slice();
      expect(calls).toHaveLength(1);
      expect(calls[0]![0]).toBe(value);
      expect(length).toBe(expected.length);
      expect(Buffer.compare(encoded, expected)).toBe(0);
    } finally { native.mockRestore(); }
  });

  it('still rejects nonfinite inputs and preserves the first failing check', () => {
    for (const n of [NaN, Infinity, -Infinity]) {
      for (const scan of [jsonByteLengthBounded, encodeJsonBounded]) {
        expect(() => scan([n, 123456789], 3)).toThrow('Nonfinite numbers cannot be persisted');
        expect(() => scan([123456789, n], 3)).toThrow(StorageBudgetExceeded);
      }
      expect(() => [...jsonChunks({ n })]).toThrow('Nonfinite numbers cannot be persisted');
    }
  });
});
