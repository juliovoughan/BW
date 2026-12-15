import { describe, expect, it } from 'vitest';
import { CitizenSpatialIndex } from './spatial-index';

const point = (id: string, x: number, y: number, regionId = 'coast') => ({ id, alive: true, position: { x, y, regionId } });
type Actor = ReturnType<typeof point>;

// Independent oracle: rebuild the occupied cells from the current actors, not from index internals.
// Preserve the 16.0 per-cell sampling contract, not an unrestricted k-nearest search.
function reference(actors: Actor[], size: number, origin: Actor['position'], radius: number, limit: number, exclude: string, budget: number) {
  const cells: Actor[][] = [];
  const residents = actors.filter(a => a.alive && a.position.regionId === origin.regionId)
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  for (let x = Math.floor((origin.x - radius) / size); x <= Math.floor((origin.x + radius) / size); x++) {
    for (let y = Math.floor((origin.y - radius) / size); y <= Math.floor((origin.y + radius) / size); y++) {
      const members = residents.filter(a => Math.floor(a.position.x / size) === x && Math.floor(a.position.y / size) === y);
      if (members.length) cells.push(members);
    }
  }
  const cap = Math.max(1, Math.floor(budget / Math.max(1, cells.length)));
  const sample = cells.flatMap(cell => {
    const start = cell.findIndex(a => a.id >= exclude);
    return (start < 0 ? cell : cell.slice(start).concat(cell.slice(0, start))).slice(0, cap);
  }).slice(0, limit ? budget : 0);
  const hits = sample.filter(a => a.id !== exclude).map(a => ({
    id: a.id, distance: Math.hypot(a.position.x - origin.x, a.position.y - origin.y),
  })).filter(hit => hit.distance <= radius);
  hits.sort((a, b) => a.distance - b.distance || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { ids: hits.slice(0, limit).map(hit => hit.id), examined: sample.length };
}

describe('phase 16.2: bounded proximity over moving citizens', () => {
  it('keeps exact boundaries, subnormal distances, and ID ties without resampling rejects', () => {
    const index = new CitizenSpatialIndex(10), origin = point('origin', 0, 0).position;
    for (const actor of [point('a', 6, 0), point('b', 0, 6), point('c', 4, 4), point('d', 3, 4),
      point('e', -4, 3), point('f', 5, 0), point('g', 0, -5), point('h', 5 + Number.EPSILON * 4, 0),
      point('i', 0, -0), point('j', Number.MIN_VALUE, 0), point('k', 0, 0, 'forest')]) index.upsert(actor);
    expect(index.query(origin, 0)).toEqual(['i']);
    expect(index.query(origin, Number.MIN_VALUE)).toEqual(['i', 'j']);
    expect(index.query(origin, 5)).toEqual(['i', 'j', 'd', 'e', 'f', 'g']);
    // Two other occupied cells precede the dense one; its first two candidates are both outside.
    expect(index.query(origin, 5, 12, undefined, 6)).toEqual(['e', 'g']);
    expect(index.lastQueryExamined).toBe(4);
  });

  it('matches fresh scans and reversed reloads through movement, region changes, death and readmission', () => {
    const actors = Array.from({ length: 75 }, (_, n) => point('npc-' + n, n % 8 - 3.25, n % 5 - 2, n % 13 ? 'coast' : 'forest'));
    const index = new CitizenSpatialIndex(3.5);
    for (const actor of actors) index.upsert(actor);
    const target = actors[7]!;
    for (const update of [point(target.id, 4.5, 0), point(target.id, -3.5, 0), point(target.id, -3.5, 0, 'forest'),
      { ...point(target.id, 0, 0, 'forest'), alive: false }, point(target.id, 0, 0)]) {
      Object.assign(target, update);
      index.upsert(target);
      const reload = new CitizenSpatialIndex(index.bucketSize);
      for (const actor of JSON.parse(JSON.stringify(actors)).reverse()) reload.upsert(actor);
      for (const region of ['coast', 'forest']) {
        const origin = point('o', 0, 0, region).position;
        expect(index.regionIds(region)).toEqual(actors.filter(a => a.alive && a.position.regionId === region).map(a => a.id).sort());
        for (const radius of [0, 1.25, 3.5, 6.25]) for (const budget of [1, 7, 64, 256]) for (const exclude of ['', 'npc-7', 'zz']) {
          const expected = reference(actors, index.bucketSize, origin, radius, 12, exclude, budget);
          for (const live of [index, reload]) {
            expect(live.query(origin, radius, 12, exclude, budget)).toEqual(expected.ids);
            expect(live.lastQueryExamined).toBe(expected.examined);
          }
        }
      }
    }
  });

  it('refreshes cloned positions within a cell and evicts an invalid replacement as before', () => {
    const index = new CitizenSpatialIndex(), actor = point('a', 1, 1), origin = point('o', 0, 0).position;
    index.upsert(actor);
    actor.position.x = 2;
    index.upsert(actor);
    actor.position.x = 1;
    expect(index.query(origin, 2)).toEqual([]);
    expect(index.query(origin, Math.hypot(2, 1))).toEqual(['a']);
    expect(() => index.upsert(point(actor.id, NaN, 1))).toThrow(RangeError);
    expect(index.size).toBe(0);
    expect(index.regionIds('coast')).toEqual([]);
    expect(index.query(origin, 5)).toEqual([]);
  });

  it('uses a bounded regional sample when a finite coordinate cannot advance by one cell', () => {
    const x = 2 ** 53, index = new CitizenSpatialIndex(1);
    const actors = [point('a', x, -1), point('b', x, 0), point('c', x, 1), point('d', 0, 0), point('e', x, 0, 'forest')];
    const origin = actors[1]!.position;
    for (const actor of actors) index.upsert(actor);
    expect(index.query(origin, 0)).toEqual(['b']);
    expect(index.query(origin, 1, 12, 'b')).toEqual(['a', 'c']);
    expect(index.lastQueryExamined).toBe(4);
    // Start at b, count the exclusion and stop after c, without wrapping to a.
    expect(index.query(origin, 1, 12, 'b', 2)).toEqual(['c']);
    expect(index.lastQueryExamined).toBe(2);
    const rebuilt = new CitizenSpatialIndex(1);
    for (const actor of JSON.parse(JSON.stringify(actors)).reverse()) rebuilt.upsert(actor);
    expect(rebuilt.query(origin, 1, 12, 'b', 2)).toEqual(['c']);
    index.upsert(point('c', 0, 1));
    expect(index.query(origin, 1, 12, 'b')).toEqual(['a']);
    expect(index.query(point('o', x, 0, 'empty').position, 0)).toEqual([]);
    expect(index.lastQueryExamined).toBe(0);
  });

  it('handles unsafe y bounds, negative extremes and overflow in the cell quotient', () => {
    for (const size of [160, Number.MIN_VALUE]) {
      const index = new CitizenSpatialIndex(size);
      for (const y of [Number.MAX_VALUE, -Number.MAX_VALUE]) {
        const actor = point('a', 0, y);
        index.upsert(actor);
        expect(index.query(actor.position, 0)).toEqual(['a']);
        expect(index.lastQueryExamined).toBe(1);
      }
    }
  });

  it('keeps safe endpoints on the ordinary grid even with a one-ID budget', () => {
    const index = new CitizenSpatialIndex(1);
    index.upsert(point('a', 0, 0));
    const edge = point('z', Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
    index.upsert(edge);
    expect(index.query(edge.position, 0, 1, undefined, 1)).toEqual(['z']);
    expect(() => index.query(point('o', 0, 0).position, 1000)).toThrow(/too many buckets/);
  });
});
