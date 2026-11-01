import { describe, expect, it } from 'vitest';
import { jsonByteLength, jsonStringByteLength } from '../packages/core/src/memory';
import { createSimulation } from '@blackwater/simulation';

describe('document-sized allocation-free JSON byte counting', () => {
  it('matches native UTF-8 for control characters, Unicode and malformed surrogate pairs', () => {
    const strings = ['', 'Blackwater Bay', 'ação café 日本語', '🌊🦊', '\u0000\u0001\b\f\n\r\t"\\', '\ud800', '\udfff', '\ud800X\udc00', '\ud800\udc00'];
    for (const string of strings) expect(jsonStringByteLength(string)).toBe(Buffer.byteLength(JSON.stringify(string)));
    const value = { strings, negativeZero: -0, numbers: [0, 1.5, 1e30, NaN, Infinity], skipped: undefined, nested: [undefined, { omitted: undefined, present: true }], sparse: Array(3), toJSON: 'ordinary data key' };
    expect(jsonByteLength(value)).toBe(Buffer.byteLength(JSON.stringify(value)));
  });
  it('measures actual saves exactly without changing world, scheduler or RNG', () => {
    const simulation = createSimulation({ seed: 'memory-json-measure', population: 40, workload: 'phase04' });
    simulation.advance(600, { interruptible: false });
    const save = simulation.snapshot(), before = JSON.stringify(save);
    expect(jsonByteLength(save)).toBe(Buffer.byteLength(before));
    expect(JSON.stringify(save)).toBe(before);
    expect(JSON.stringify(simulation.snapshot())).toBe(before);
    simulation.dispose();
  });
  it('rejects cycles and hooks instead of running arbitrary serialization behavior', () => {
    const cycle: Record<string, unknown> = {}; cycle.cycle = cycle;
    expect(() => jsonByteLength(cycle)).toThrow('Circular');
    let invoked = false;
    expect(() => jsonByteLength({ toJSON() { invoked = true; return {}; } })).toThrow('toJSON');
    expect(invoked).toBe(false);
    expect(() => jsonByteLength(new Date())).toThrow('plain');
    expect(() => jsonByteLength(2n)).toThrow('BigInt');
  });
});
