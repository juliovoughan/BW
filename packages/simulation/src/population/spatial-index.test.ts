import { describe, expect, it } from 'vitest';
import { CitizenSpatialIndex } from './spatial-index';

const citizen = (id: string, x = 0, regionId = 'coast') => ({ id, position: { x, y: 0, regionId }, alive: true });
describe('rebuildable citizen spatial buckets', () => {
  it('locates local living citizens, follows movement and keeps regions isolated', () => {
    const index = new CitizenSpatialIndex(100);
    index.upsert(citizen('a')); index.upsert(citizen('b', 20)); index.upsert(citizen('c', 2, 'forest'));
    expect(index.query(citizen('a').position, 50, 8, 'a')).toEqual(['b']);
    index.upsert(citizen('b', 300)); expect(index.query(citizen('a').position, 50, 8, 'a')).toEqual([]);
    index.upsert({ ...citizen('b'), alive: false }); expect(index.size).toBe(2);
    index.remove('a'); expect(index.regionIds('coast')).toEqual([]);
  });
  it('rebuilds the same dense-cell sample regardless of insertion/movement order and bounds examinations', () => {
    const citizens = Array.from({ length: 3000 }, (_, n) => citizen(`npc-${String(n).padStart(5, '0')}`, n % 20));
    const a = new CitizenSpatialIndex(), b = new CitizenSpatialIndex();
    for (const actor of citizens) a.upsert(actor);
    for (const actor of [...citizens].reverse()) b.upsert(actor);
    a.upsert(citizens[100]!);
    const origin = citizens[100]!.position;
    const expected = a.query(origin, 80, 8, citizens[100]!.id, 32);
    expect(expected).toHaveLength(8);
    expect(b.query(origin, 80, 8, citizens[100]!.id, 32)).toEqual(expected);
    expect(a.lastQueryExamined).toBeLessThanOrEqual(32);
    expect(b.lastQueryExamined).toBeLessThanOrEqual(32);
  });
  it('does not expose or retain mutable caller positions and rejects unbounded invalid queries', () => {
    const index = new CitizenSpatialIndex(), actor = citizen('a'); index.upsert(actor); actor.position.x = 999;
    expect(index.query(citizen('b').position, 5)).toEqual(['a']);
    const ids = index.regionIds('coast'); ids.length = 0; expect(index.regionIds('coast')).toEqual(['a']);
    expect(() => index.query({ x: Infinity, y: 0, regionId: 'coast' }, 1)).toThrow();
    expect(() => index.query(citizen('b').position, 1000000)).toThrow();
  });
});
