import { describe, expect, it } from 'vitest';
import { assertWorldIntegrity, parseSave, serializeSave, type WorldCommand } from '@blackwater/core';
import { createSimulation, Simulation } from '@blackwater/simulation';

function commit(s: Simulation, commands: WorldCommand[]) {
  return s.resolver.resolve([{ id: `fixture:${s.world.revision}`, source: 'integration', priority: 100, commands }]);
}
describe('autonomous society in the real runtime', () => {
  it('develops directed contacts and exchanges information across all distances without player input', () => {
    const s = createSimulation({ seed: 'social-population', population: 100 });
    const initial = structuredClone(s.world.society!);
    s.advance(1440 * 3, { interruptible: false });
    const social = s.world.society!;
    expect(social.stats.encounters).toBeGreaterThan(0); expect(social.stats.transmissions).toBeGreaterThan(0);
    expect(Object.values(s.world.citizens).some(c => c.brain === 'simple' && social.actors[c.id]!.updates > 0)).toBe(true);
    expect(Object.values(s.world.citizens).filter(c => c.origin === 'manual').every(c => c.brain === 'individual')).toBe(true);
    const changed = Object.values(social.actors).some(a => Object.values(a.contacts).some(c => c.lastInteraction > (initial.actors[a.actorId]!.contacts[c.actorId]?.lastInteraction ?? -1)));
    expect(changed).toBe(true);
    expect(Object.values(social.facts).every(f => f.transmissions <= social.settings.maxFactTransmissions)).toBe(true);
    expect(Object.values(social.actors).every(a => Object.values(a.knowledge).every(k => k.hops <= social.settings.maxRumorHops))).toBe(true);
    const asymmetric = Object.values(social.actors).some(a => Object.values(a.contacts).some(c => social.actors[c.actorId]?.contacts[a.actorId]?.trust !== c.trust));
    expect(asymmetric).toBe(true);
    expect(s.bus.errors).toEqual([]); assertWorldIntegrity(s.world); s.dispose();
  });

  it('separates objective facts from distorted beliefs and never informs an absent third person', () => {
    const initial = createSimulation({ seed: 'witnesses', population: 6 }).snapshot();
    initial.world.society!.settings.distortionChance = 1;
    const s = Simulation.fromSave(initial), [a, b, absent] = Object.keys(s.world.citizens);
    const position = { x: 500, y: 500, regionId: 'coast' };
    expect(commit(s, [{ type: 'entity.move', actorId: a!, to: position, reason: 'arriving at public meeting place' }, { type: 'entity.move', actorId: b!, to: position, reason: 'arriving at public meeting place' }]).rejected).toEqual([]);
    expect(commit(s, [{ type: 'social.fact', fact: { id: 'aaa:observed-incident', at: s.world.time, regionId: 'coast', entityIds: [a!], claim: { type: 'incident', subjectId: a!, label: 'Found a lost wallet' }, origin: 'observation', importance: 1, disclosure: 'public', transmissions: 0 }, witnessIds: [a!] }]).rejected).toEqual([]);
    expect(s.world.society!.actors[b!]!.knowledge['aaa:observed-incident']).toBeUndefined();
    expect(s.social!.encounter(a!, b!).ok).toBe(true);
    const truth = s.world.society!.facts['aaa:observed-incident']!, learned = s.world.society!.actors[b!]!.knowledge[truth.id]!;
    expect(learned.source).toEqual({ kind: 'person', id: a }); expect(learned.receivedClaim).not.toEqual(truth.claim);
    expect(s.world.society!.actors[b!]!.beliefs[truth.id]!.claim).toEqual(learned.receivedClaim);
    expect(truth.claim).toMatchObject({ label: 'Found a lost wallet' });
    expect(s.world.society!.actors[absent!]!.knowledge[truth.id]).toBeUndefined();
    expect(learned.hops).toBe(1); expect(truth.transmissions).toBe(1);
    const before = serializeSave(s.snapshot());
    expect(s.social!.encounter(a!, b!).ok).toBe(false); expect(serializeSave(s.snapshot())).toBe(before);
    assertWorldIntegrity(s.world); s.dispose();
  });

  it('rejects unobserved facts and remote meetings atomically without RNG or knowledge changes', () => {
    const s = createSimulation({ seed: 'remote-proof', population: 10 }), ids = Object.keys(s.world.citizens), a = ids[0]!, b = ids[1]!;
    commit(s, [{ type: 'entity.move', actorId: b, to: { x: 2500, y: 2500, regionId: 'forest' }, reason: 'travelling away' }]);
    const before = serializeSave(s.snapshot()); expect(s.social!.encounter(a, b).ok).toBe(false);
    expect(commit(s, [{ type: 'social.fact', fact: { id: 'false-witness', at: s.world.time, regionId: 'coast', entityIds: [a], claim: { type: 'incident', subjectId: a, label: 'Private experience' }, origin: 'observation', importance: .5, disclosure: 'private', transmissions: 0 }, witnessIds: [b] }]).rejected).toHaveLength(1);
    expect(serializeSave(s.snapshot())).toBe(before); s.dispose();
  });

  it('rejects a save claiming information from a source that never possessed it', () => {
    const s = createSimulation({ seed: 'causal-save-proof', population: 6 }), save = s.snapshot(), actors = Object.values(save.world.society!.actors);
    const informed = actors.find(a => Object.keys(a.knowledge).length > 0)!, info = structuredClone(Object.values(informed.knowledge)[0]!);
    const receiver = actors.find(a => !a.knowledge[info.factId])!, absentSource = actors.find(a => a.actorId !== receiver.actorId && !a.knowledge[info.factId])!;
    info.source = { kind: 'person', id: absentSource.actorId }; info.hops = 1;
    receiver.knowledge[info.factId] = info;
    receiver.beliefs[info.factId] = { factId: info.factId, claim: info.receivedClaim, confidence: info.certainty, source: info.source, updatedAt: save.world.time };
    expect(() => Simulation.fromSave(save)).toThrow(/causal source/); s.dispose();
  });

  it('enforces bilateral adult consent and prevents contradictory formal bonds', () => {
    const s = createSimulation({ seed: 'formal-bonds', population: 4 }), [a, b, c] = Object.keys(s.world.citizens);
    const bond = { id: 'marriage:one', a: a!, b: b!, kind: 'marriage' as const, establishedAt: s.world.time };
    expect(commit(s, [{ type: 'social.bond', bond, consentIds: [a!] }]).rejected).toHaveLength(1);
    expect(commit(s, [{ type: 'social.bond', bond, consentIds: [a!, b!] }]).rejected).toEqual([]);
    expect(s.social!.inspect(a!).bonds).toHaveLength(1); expect(s.social!.inspect(b!).bonds).toHaveLength(1);
    const before = serializeSave(s.snapshot());
    expect(commit(s, [{ type: 'social.bond', bond: { ...bond, id: 'marriage:two', b: c! }, consentIds: [a!, c!] }]).rejected).toHaveLength(1);
    expect(serializeSave(s.snapshot())).toBe(before); assertWorldIntegrity(s.world); s.dispose();
  });

  it('preserves exact social state after chunked time and JSON restoration, with pure detached inspection', () => {
    const direct = createSimulation({ seed: 'social-replay', population: 50 }); direct.advance(733, { interruptible: false });
    const checkpoint = serializeSave(direct.snapshot()), resumed = Simulation.fromSave(parseSave(checkpoint));
    expect(serializeSave(resumed.snapshot())).toBe(checkpoint);
    const before = serializeSave(resumed.snapshot()), id = Object.keys(resumed.world.citizens)[0]!;
    const page = resumed.social!.inspect(id, { offset: 0, limit: 2 }); page.memories.splice(0);
    resumed.autonomy!.inspect(id); resumed.population.profiling.snapshot(id); resumed.ecology!.inspect(); resumed.transport!.inspect();
    expect(serializeSave(resumed.snapshot())).toBe(before);
    direct.advance(1440, { interruptible: false }); for (let i = 0; i < 24; i++) resumed.advance(60, { interruptible: false });
    expect(serializeSave(resumed.snapshot())).toBe(serializeSave(direct.snapshot()));
    expect(resumed.bus.errors).toEqual([]); direct.dispose(); resumed.dispose();
  });

  it('does not invent qualification knowledge when loading a newly signed employment contract', () => {
    const s = createSimulation({ seed: 'new-job-knowledge-checkpoint', population: 100 });
    const candidate = Object.values(s.world.citizens).find(c => c.alive && c.age < 65 && !s.world.life!.jobs[c.id])!;
    const workplace = Object.values(s.world.buildings).find(b => b.kind !== 'home' && b.position.regionId === candidate.position.regionId && b.jobs > b.employees.length)!;
    expect(s.social!.knowsJob(candidate.id, workplace.id)).toBe(false);
    expect(s.employment.apply(candidate.id, workplace.id).ok).toBe(true);
    const saved = serializeSave(s.snapshot()), restored = Simulation.fromSave(s.snapshot());
    expect(restored.social!.knowsJob(candidate.id, workplace.id)).toBe(false);
    expect(serializeSave(restored.snapshot())).toBe(saved); s.dispose(); restored.dispose();
  });

  it('preserves the complete social and personal state when the observer moves across cognitive boundaries', () => {
    const s = createSimulation({ seed: 'brain-social-continuity', population: 50 });
    s.advance(600, { interruptible: false });
    const citizen = Object.values(s.world.citizens).find(c => c.origin === 'procedural' && c.brain === 'individual' && c.promotedUntil <= s.world.time)!;
    const personal = structuredClone({ goals: citizen.goals, memories: citizen.memories, activity: citizen.activity, development: s.world.life!.development!.actors[citizen.id], social: s.world.society!.actors[citizen.id], autonomy: s.world.autonomy!.actors[citizen.id] });
    expect(commit(s, [{ type: 'entity.move', actorId: s.world.player.id, to: { x: citizen.position.x + 6000, y: citizen.position.y, regionId: 'forest' }, reason: 'Observer relocation for cognitive continuity verification' }]).rejected).toEqual([]);
    s.advance(0, { interruptible: false });
    const changed = s.world.citizens[citizen.id]!;
    expect(changed.brain).toBe('simple');
    expect({ goals: changed.goals, memories: changed.memories, activity: changed.activity, development: s.world.life!.development!.actors[citizen.id], social: s.world.society!.actors[citizen.id], autonomy: s.world.autonomy!.actors[citizen.id] }).toEqual(personal);
    expect(s.world.citizens['npc-00001']!.brain).toBe('individual');
    assertWorldIntegrity(s.world); s.dispose();
  });
});
