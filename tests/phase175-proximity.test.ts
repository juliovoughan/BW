import { describe, expect, it } from 'vitest';
import { serializeSave } from '@blackwater/core';
import { createSimulation } from '@blackwater/simulation';
import { CitizenSpatialIndex } from '../packages/simulation/src/population/spatial-index';
import {
  acceleratable, BOX_TOLERANCE, MIN_ACCELERATED_MAGNITUDE, conservativeBoxCounts, exactBoxCounts, type ProximityAccelerator,
} from '../packages/simulation/src/population/proximity-accelerator';

const point = (id: string, x: number, y: number, regionId = 'coast') => ({ id, alive: true, position: { x, y, regionId } });

/** Tiny deterministic generator, independent of the simulation RNG. */
function lcg(seed: number) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); }

/** Every citizen whose exact float64 box holds nobody else must get the same result from skipQuery as from query. */
function checkSkipParity(index: CitizenSpatialIndex, actors: ReturnType<typeof point>[], radius: number, limit = 12, budget = 64) {
  let skippable = 0;
  const regions = [...new Set(actors.map(a => a.position.regionId))];
  for (const region of regions) {
    const members = actors.filter(a => a.position.regionId === region).sort((a, b) => a.id < b.id ? -1 : 1);
    const counts = exactBoxCounts(members.map(a => a.position.x), members.map(a => a.position.y), radius);
    members.forEach((actor, i) => {
      if (counts[i] !== 1) return;
      skippable++;
      const real = index.query(actor.position, radius, limit, actor.id, budget), examined = index.lastQueryExamined;
      const skipped = index.skipQuery(actor.position, radius, limit, budget);
      expect(skipped).toEqual(real); expect(real).toEqual([]);
      expect(index.lastQueryExamined).toBe(examined);
    });
  }
  return skippable;
}

describe('17.5 proximity: skipQuery is an exact reproduction of an empty query', () => {
  it('matches query for sparse, dense, boundary, coincident, negative and huge coordinates', () => {
    const random = lcg(175);
    for (const size of [10, 160]) for (const radius of [0, 5, 80, 400].filter(r => r / size <= 20)) {
      const index = new CitizenSpatialIndex(size), actors: ReturnType<typeof point>[] = [];
      for (let i = 0; i < 300; i++) {
        const region = i % 7 === 0 ? 'forest' : 'coast';
        // A mix of clusters (dense cells beyond the sampling budget) and isolated points.
        const clustered = i % 3 === 0, x = clustered ? 50 + random() * 4 : (random() - 0.5) * 6000, y = clustered ? -50 + random() * 4 : (random() - 0.5) * 6000;
        actors.push(point(`c${String(i).padStart(4, '0')}`, x, y, region));
      }
      for (const actor of actors) index.upsert(actor);
      checkSkipParity(index, actors, radius);
    }
    // Exact boundary: a neighbour exactly `radius` away on an axis passes the box, so its owner is never skippable.
    const index = new CitizenSpatialIndex(10), edge = [point('a', 0, 0), point('b', 5, 0), point('c', 0.1 + 0.2, 100), point('d', 0.3, 100.5), point('e', -1e9, 1e9), point('f', -1e9 + 1, 1e9)];
    edge.forEach(actor => index.upsert(actor));
    expect(exactBoxCounts(edge.map(a => a.position.x), edge.map(a => a.position.y), 5)).toEqual(Uint32Array.from([2, 2, 2, 2, 2, 2]));
    checkSkipParity(index, edge, 0.25);
    expect(checkSkipParity(index, edge, 0.5)).toBeGreaterThan(0);
  });

  it('keeps limit zero, argument errors and the bucket limit identical to query', () => {
    const index = new CitizenSpatialIndex(1); index.upsert(point('a', 0, 0));
    const origin = point('a', 0, 0).position;
    expect(index.skipQuery(origin, 1e9, 0, 64)).toEqual([]); expect(index.lastQueryExamined).toBe(0);
    expect(() => index.query(origin, 1e9, 12, 'a', 64)).toThrow('too many buckets');
    expect(() => index.skipQuery(origin, 1e9, 12, 64)).toThrow('too many buckets');
    // An invalid or over-wide query must leave the previous lastQueryExamined untouched, as before 17.5. Only the bucket-limit
    // error happens after the reset, exactly like the original single-method query.
    index.lastQueryExamined = 77;
    for (const bad of [[NaN, 1, 12, 64], [0, -1, 12, 64], [0, 1, -1, 64], [0, 1, 12, 0], [Infinity, 1, 12, 64]] as const) {
      expect(() => index.query({ ...origin, x: bad[0] }, bad[1], bad[2], 'a', bad[3])).toThrow('Invalid spatial query');
      expect(index.lastQueryExamined).toBe(77);
      expect(() => index.skipQuery({ ...origin, x: bad[0] }, bad[1], bad[2], bad[3])).toThrow('Invalid spatial query');
      expect(index.lastQueryExamined).toBe(77);
    }
    for (const bad of [[NaN, 1, 12, 64], [0, -1, 12, 64], [0, 1, -1, 64], [0, 1, 12, 0], [Infinity, 1, 12, 64]] as const) {
      expect(() => index.query({ ...origin, x: bad[0] }, bad[1], bad[2], 'a', bad[3])).toThrow('Invalid spatial query');
      expect(() => index.skipQuery({ ...origin, x: bad[0] }, bad[1], bad[2], bad[3])).toThrow('Invalid spatial query');
    }
  });

  it('changes version only on real movement, removal or insertion', () => {
    const index = new CitizenSpatialIndex(10); index.upsert(point('a', 1, 1));
    const v = index.version; index.upsert(point('a', 1, 1)); expect(index.version).toBe(v);
    index.upsert(point('a', 1, 2)); expect(index.version).toBe(v + 1);
    index.remove('missing'); expect(index.version).toBe(v + 1);
    index.remove('a'); expect(index.version).toBe(v + 2);
  });
});

describe('17.5 proximity: the conservative float32 count never undercounts the exact box test', () => {
  it('covers the exact float64 result for random and adversarial coordinates', () => {
    const random = lcg(7);
    const scenes: { xs: number[]; ys: number[]; radius: number }[] = [];
    for (const scale of [1, 80, 1e4, 1e8, 1e12]) {
      const xs: number[] = [], ys: number[] = [], radius = 80;
      for (let i = 0; i < 120; i++) { xs.push((random() - 0.5) * scale); ys.push((random() - 0.5) * scale); }
      // Neighbours placed on, one ulp inside and one ulp outside the radius, at every scale.
      for (const base of [0, scale / 3, -scale / 7]) for (const d of [radius, radius * (1 - 2 ** -52), radius * (1 + 2 ** -52), radius * 1.0000001, radius * 0.9999999]) {
        xs.push(base, base + d); ys.push(base, base);
      }
      scenes.push({ xs, ys, radius });
    }
    for (const { xs, ys, radius } of scenes) {
      const exact = exactBoxCounts(xs, ys, radius);
      const approx = conservativeBoxCounts(Float32Array.from(xs), Float32Array.from(ys), radius);
      exact.forEach((count, i) => expect(approx[i]).toBeGreaterThanOrEqual(count));
    }
  });

  it('still never undercounts when every float32 operation and operand is flushed to zero if subnormal, on accepted inputs', () => {
    const MIN_NORMAL = 1.1754943508222875e-38;
    const g = (v: number) => { const r = Math.fround(v); return Math.abs(r) < MIN_NORMAL ? 0 : r; };
    const ftz = (xs: Float32Array, ys: Float32Array, radius: number) => {
      const n = xs.length, r = g(radius), counts = new Uint32Array(n);
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
        const tx = g(g(BOX_TOLERANCE) * g(g(g(Math.abs(g(xs[i]!))) + g(Math.abs(g(xs[j]!)))) + r));
        const ty = g(g(BOX_TOLERANCE) * g(g(g(Math.abs(g(ys[i]!))) + g(Math.abs(g(ys[j]!)))) + r));
        if (g(Math.abs(g(g(xs[j]!) - g(xs[i]!)))) <= g(r + tx) && g(Math.abs(g(g(ys[j]!) - g(ys[i]!)))) <= g(r + ty)) counts[i] = counts[i]! + 1;
      }
      return counts;
    };
    const random = lcg(31);
    let accepted = 0;
    // Magnitudes at, just above and below the acceptance threshold, mixed with exact zeros and signs.
    const pool = [0, -0, 1e-30, -1e-30, 1.5e-30, 2e-30, 1e-29, -3e-29, 1e-31, 5e-39, 1e-40, 1.2e-38, 2.4e-38, 1e-20];
    const acceptedPool = pool.filter(value => value === 0 || Math.abs(value) >= MIN_ACCELERATED_MAGNITUDE);
    for (let scene = 0; scene < 400; scene++) {
      const samplePool = scene % 2 === 0 ? acceptedPool : pool;
      const xs: number[] = [], ys: number[] = [];
      for (let i = 0; i < 12; i++) { xs.push(samplePool[Math.floor(random() * samplePool.length)]!); ys.push(samplePool[Math.floor(random() * samplePool.length)]!); }
      const radius = Math.abs(samplePool[Math.floor(random() * samplePool.length)]!);
      if (radius < 0 || !acceleratable(xs, ys, radius)) continue;
      accepted++;
      const exact = exactBoxCounts(xs, ys, radius), flushed = ftz(Float32Array.from(xs), Float32Array.from(ys), radius);
      exact.forEach((count, i) => expect(flushed[i]).toBeGreaterThanOrEqual(count));
    }
    expect(accepted).toBeGreaterThan(20);
  });

  it('rejects inputs float32 cannot carry conservatively', () => {
    expect(acceleratable([0, 1], [0, 1], 80)).toBe(true);
    expect(acceleratable([0, 1e16], [0, 1], 80)).toBe(false);
    expect(acceleratable([0, NaN], [0, 1], 80)).toBe(false);
    expect(acceleratable([0], [0], Infinity)).toBe(false);
    expect(acceleratable([0], [0], -1)).toBe(false);
    // Subnormal or near-subnormal float32 magnitudes may be flushed to zero by a GPU: CPU path only.
    expect(acceleratable([0, 1e-40], [0, 0], 80)).toBe(false);
    expect(acceleratable([0, 1e-31], [0, 0], 80)).toBe(false);
    expect(acceleratable([0, 1], [0, 0], 1e-40)).toBe(false);
    expect(acceleratable([0, -0, 1e-30, -1e15], [0, 1e15, 0, 0], 0)).toBe(true);
    expect(acceleratable([0, -1e-30], [0, 1], 1e-30)).toBe(true);
    expect(acceleratable([Number.MIN_VALUE], [0], 1)).toBe(false);
  });
});

/** A backend that is correct (the float32 reference) unless a test overrides it. */
const reference = (overrides: Partial<ProximityAccelerator> = {}): ProximityAccelerator & { calls: number } => {
  const backend = { calls: 0, minBatch: 1, maxBatch: 8192,
    boxCounts(xs: Float32Array, ys: Float32Array, radius: number) { backend.calls++; return conservativeBoxCounts(xs, ys, radius); }, ...overrides };
  return backend as ProximityAccelerator & { calls: number };
};

function run(seed: string, minutes: number, configure?: (s: ReturnType<typeof createSimulation>) => void) {
  const s = createSimulation({ seed, population: 120 });
  configure?.(s);
  s.advance(minutes, { interruptible: false });
  const out = { save: serializeSave(s.snapshot()), metrics: { ...s.social!.metrics, totalMs: 0, maxMs: 0 }, proximity: { ...s.social!.proximity } };
  s.dispose();
  return out;
}

describe('17.5 proximity: accelerated runs are identical to CPU-only runs', () => {
  const minutes = 1440;
  const cpu = run('phase175-parity', minutes);

  it('produces the same save and the same examined/attempted/completed counts with a correct backend', () => {
    const backend = reference();
    const fast = run('phase175-parity', minutes, s => s.social!.setProximityAccelerator(backend));
    expect(backend.calls).toBeGreaterThan(0);
    expect(fast.save).toBe(cpu.save);
    expect(fast.metrics).toEqual(cpu.metrics);
    expect(fast.proximity.mismatches).toBe(0); expect(fast.proximity.disabled).toBe(false);
    expect(fast.proximity.confirmed).toBe(fast.proximity.provedAlone); // there is no unchecked path
  });

  it('with default sampling still matches exactly', () => {
    const fast = run('phase175-parity', minutes, s => s.social!.setProximityAccelerator(reference()));
    expect(fast.save).toBe(cpu.save); expect(fast.metrics).toEqual(cpu.metrics);
  });

  it('is never used below minBatch or above maxBatch, and the CPU path runs unchanged', () => {
    const backend = reference({ minBatch: 100000, maxBatch: 200000 });
    const fast = run('phase175-parity', minutes, s => s.social!.setProximityAccelerator(backend));
    expect(backend.calls).toBe(0); expect(fast.save).toBe(cpu.save); expect(fast.proximity.provedAlone).toBe(0);
  });

  it('falls back, and stays disabled, when the backend throws, answers the wrong size, or answers an impossible count', () => {
    const cases: [string, Partial<ProximityAccelerator>, string][] = [
      ['throws', { boxCounts() { throw new Error('device lost'); } }, 'backend-error'],
      ['null', { boxCounts: () => null }, 'invalid-result'],
      ['short', { boxCounts: xs => new Uint32Array(xs.length - 1).fill(1) }, 'invalid-result'],
      ['zero', { boxCounts: xs => new Uint32Array(xs.length) }, 'invalid-result'],
      ['too-large', { boxCounts: xs => new Uint32Array(xs.length).fill(xs.length + 1) }, 'invalid-result'],
    ];
    for (const [, overrides, reason] of cases) {
      const fast = run('phase175-parity', minutes, s => s.social!.setProximityAccelerator(reference(overrides)));
      expect(fast.save).toBe(cpu.save); expect(fast.proximity.disabled).toBe(true); expect(fast.proximity.reason).toBe(reason);
      expect(fast.proximity.provedAlone).toBe(0);
    }
  });

  it('a backend that wrongly claims "alone" is caught by verification and cannot change the result', () => {
    const fast = run('phase175-parity', minutes, s => s.social!.setProximityAccelerator(reference({ boxCounts: xs => new Uint32Array(xs.length).fill(1) })));
    expect(fast.save).toBe(cpu.save); expect(fast.metrics).toEqual(cpu.metrics);
    expect(fast.proximity.disabled).toBe(fast.proximity.mismatches > 0);
    expect(fast.proximity.confirmed).toBe(fast.proximity.provedAlone);
  });

  it('discards a batch the index outgrew before it was used', () => {
    const fast = run('phase175-parity', minutes, s => {
      const social = s.social as unknown as { index: CitizenSpatialIndex }; let moves = 0;
      s.social!.setProximityAccelerator(reference({
        boxCounts(xs, ys, radius) {
          const counts = conservativeBoxCounts(xs, ys, radius);
          // Move one real citizen inside the derived index only, which invalidates the batch.
          const id = [...Object.keys(s.world.citizens)][0]!, citizen = s.world.citizens[id]!;
          social.index.upsert({ id, alive: true, position: { ...citizen.position, x: citizen.position.x + 0.5 * ++moves } });
          return counts;
        },
      }));
    });
    expect(fast.proximity.stale).toBeGreaterThan(0); expect(fast.proximity.provedAlone).toBe(0);
  });

  it('is off by default', () => {
    expect(cpu.proximity).toMatchObject({ batches: 0, provedAlone: 0, disabled: false });
  });
});
