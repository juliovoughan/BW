import { describe, expect, it } from 'vitest';
import { NumericCitizenStore, advanceNumericObjects, type NumericCitizenRecord } from '../packages/core/src/memory/numeric-store';
import { cloneCitizenForWrite } from '../packages/core/src/memory/citizen-draft';
import { createWorld } from '../packages/simulation/src/world';

const person = (id: string, n = 0): NumericCitizenRecord => ({ id, regionId: n % 2 ? 'forest' : 'coast', alive: true, resident: true, hunger: 10 + n / 17, energy: 90 - n / 19, social: 70, safety: 50, health: 100, x: n * 15.5, y: -n * 1.3, nextDecisionAt: 100 + n, lastUpdateAt: n });
const canonical = (rows: NumericCitizenRecord[]) => rows.sort((a, b) => a.id.localeCompare(b.id));
describe('isolated Float64 numeric citizen representation', () => {
  it('preserves exact JS precision and never exposes mutable column aliases', () => {
    const store = new NumericCitizenStore(), input = { ...person('precise'), x: 1.0000000000000002, y: -0, nextDecisionAt: Number.MAX_SAFE_INTEGER, health: Number.MIN_VALUE };
    store.add(input); expect(store.get(input.id)).toEqual(input); expect(Object.is(store.get(input.id).y, -0)).toBe(true);
    input.hunger = 99; const result = store.get(input.id); result.energy = -20;
    expect(store.get(input.id).hunger).toBe(10); expect(store.get(input.id).energy).toBe(90);
    expect(() => store.update(input.id, { health: NaN })).toThrow(); expect(store.get(input.id).health).toBe(Number.MIN_VALUE);
  });
  it('uses stable IDs through growth, slot reuse and compaction, including dead and emigrated identities', () => {
    const store = new NumericCitizenStore(1); for (let i = 0; i < 33; i++) store.add(person(`npc:${i}`, i));
    store.remove('npc:2'); store.remove('npc:31'); store.add(person('new', 100)); store.die('npc:5'); store.setResident('npc:7', false);
    const before = canonical(store.records()), allocated = store.bufferBytes; store.compact();
    expect(canonical(store.records())).toEqual(before); expect(store.bufferBytes).toBeLessThan(allocated); expect(store.size).toBe(32);
    expect(store.get('npc:5')).toMatchObject({ alive: false, resident: false }); expect(() => store.setResident('npc:5', true)).toThrow('dead'); expect(() => store.update('npc:5', { alive: true })).toThrow('dead');
    const prior = store.get('npc:7'); store.setResident('npc:7', true); expect(store.get('npc:7')).toEqual({ ...prior, resident: true });
    expect(() => store.add(person('new'))).toThrow('Duplicate'); expect(() => store.get('npc:2')).toThrow('Unknown');
  });
  it('matches the object control exactly across numeric changes, migration, death and serialization', () => {
    const objects = Array.from({ length: 300 }, (_, n) => person(`npc:${n}`, n)), store = new NumericCitizenStore(); objects.forEach(record => store.add(record));
    objects[15]!.alive = false; objects[15]!.resident = false; store.die(objects[15]!.id);
    objects[26]!.resident = false; store.setResident(objects[26]!.id, false);
    for (let i = 0; i < 27; i++) { store.advanceActive(.125); advanceNumericObjects(objects, .125); }
    objects[26]!.resident = true; store.setResident(objects[26]!.id, true); store.compact();
    for (let i = 0; i < 11; i++) { store.advanceActive(17); advanceNumericObjects(objects, 17); }
    expect(canonical(store.records())).toEqual(canonical(objects));
    const restored = new NumericCitizenStore(); for (const record of JSON.parse(JSON.stringify(store.records())) as NumericCitizenRecord[]) restored.add(record);
    expect(canonical(restored.records())).toEqual(canonical(objects));
  });
});

describe('conservative selective citizen copy experiment', () => {
  it('detaches mutable unchanged branches and command inputs, including historical references', () => {
    const citizen = Object.values(createWorld('cow-isolation', 4).citizens)[0]!, before = structuredClone(citizen), patch = { needs: { ...citizen.needs, hunger: 45 } };
    const next = cloneCitizenForWrite(citizen, patch);
    next.memories.push({ id: 'later', kind: 'test', at: 1, summary: 'later', importance: 1 }); next.personality.courage = 0; patch.needs.hunger = 100;
    expect(citizen).toEqual(before); expect(next.needs.hunger).toBe(45);
    const after = cloneCitizenForWrite(next, { health: 50 }); after.memories[0]!.summary = 'changed';
    expect(next.memories[0]!.summary).not.toBe('changed'); expect(Object.isFrozen(citizen.memories)).toBe(false);
  });
  it('shares only recursively immutable branches and does not freeze source during aborted work', () => {
    const citizen = Object.values(createWorld('cow-frozen', 4).citizens)[0]!;
    citizen.memories = [{ id: 'immutable', kind: 'test', at: 1, summary: 'old', importance: 1 }];
    Object.freeze(citizen.memories[0]!); Object.freeze(citizen.memories);
    Object.freeze(citizen.personality); Object.freeze(citizen.goals); // shallow freeze is insufficient if goals contain mutable entries
    const next = cloneCitizenForWrite(citizen, { health: 80 });
    expect(JSON.stringify(next)).toBe(JSON.stringify({ ...citizen, health: 80 }));
    expect(next.memories).toBe(citizen.memories); expect(next.personality).toBe(citizen.personality);
    expect(() => { next.memories[0]!.summary = 'retroactive'; }).toThrow();
    if (citizen.goals.length) { expect(next.goals).not.toBe(citizen.goals); next.goals[0]!.priority = 1000; expect(citizen.goals[0]!.priority).not.toBe(1000); }
    expect(Object.isFrozen(citizen.skills)).toBe(false); expect(citizen.health).not.toBe(80);
  });
});
