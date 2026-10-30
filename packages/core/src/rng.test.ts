import { describe, expect, it } from 'vitest';
import { RandomStreams } from './rng';

describe('deterministic independent random streams', () => {
  it('replays stream state exactly after serializing', () => {
    const a = new RandomStreams('blackwater');
    Array.from({ length: 30 }, () => a.next('weather'));
    const b = RandomStreams.fromSnapshot(JSON.parse(JSON.stringify(a.snapshot())));
    expect(Array.from({ length: 200 }, () => a.next('weather'))).toEqual(Array.from({ length: 200 }, () => b.next('weather')));
  });
  it('isolates narrative draws from population/environment decisions', () => {
    const a = new RandomStreams('blackwater'), b = new RandomStreams('blackwater');
    for (let i = 0; i < 1000; i++) a.next('narrative');
    expect(a.next('population')).toBe(b.next('population'));
    expect(a.next('environment')).toBe(b.next('environment'));
  });
  it('handles inclusive integer bounds and rejects invalid use', () => {
    const random = new RandomStreams('integer');
    const values = Array.from({ length: 100 }, () => random.int('d6', 1, 6));
    expect(new Set(values).size).toBe(6);
    expect(values.every(value => Number.isInteger(value) && value >= 1 && value <= 6)).toBe(true);
    expect(random.int('constant', -5, -5)).toBe(-5);
    expect(() => random.int('invalid', 2, 1)).toThrow();
    expect(() => random.pick('empty', [])).toThrow();
    expect(() => RandomStreams.fromSnapshot({ seed: 'bad', streams: { weather: NaN } })).toThrow();
  });
});
