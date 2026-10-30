import type { RandomSnapshot } from './contracts';

/** FNV-1a stream derivation followed by Mulberry32. State is exactly one uint32 per stream. */
export class RandomStreams {
  private readonly states = new Map<string, number>();
  constructor(readonly seed: string) {
    if (typeof seed !== 'string' || !seed.length) throw new Error('RNG seed must be a non-empty string');
  }
  private initial(stream: string): number {
    let hash = 0x811c9dc5;
    for (const char of `${this.seed}\u0000${stream}`) {
      hash ^= char.codePointAt(0)!;
      hash = Math.imul(hash, 0x01000193);
    }
    return hash >>> 0;
  }
  next(stream: string): number {
    if (!stream) throw new Error('RNG stream name must not be empty');
    const state = ((this.states.get(stream) ?? this.initial(stream)) + 0x6d2b79f5) >>> 0;
    this.states.set(stream, state);
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  }
  int(stream: string, min: number, max: number): number {
    if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min > max || max - min >= 4294967296) {
      throw new Error('RNG integer bounds must be ordered safe integers spanning at most 2^32 values');
    }
    const range = max - min + 1;
    const limit = Math.floor(4294967296 / range) * range;
    let sample: number;
    do { sample = this.next(stream) * 4294967296; } while (sample >= limit);
    return min + sample % range;
  }
  pick<T>(stream: string, values: readonly T[]): T {
    if (!values.length) throw new Error('Cannot choose from an empty collection');
    return values[this.int(stream, 0, values.length - 1)]!;
  }
  snapshot(): RandomSnapshot {
    return { seed: this.seed, streams: Object.fromEntries([...this.states.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) };
  }
  static fromSnapshot(snapshot: RandomSnapshot): RandomStreams {
    const result = new RandomStreams(snapshot.seed);
    if (!snapshot.streams || typeof snapshot.streams !== 'object' || Array.isArray(snapshot.streams)) throw new Error('Invalid RNG streams');
    for (const [name, state] of Object.entries(snapshot.streams)) {
      if (!name || !Number.isInteger(state) || state < 0 || state > 0xffffffff) throw new Error(`Invalid RNG state: ${name}`);
      result.states.set(name, state);
    }
    return result;
  }
}
