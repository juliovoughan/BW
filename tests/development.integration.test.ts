import { describe, expect, it } from 'vitest';
import { assertWorldIntegrity, parseSave, serializeSave } from '@blackwater/core';
import { createSimulation, DEFAULT_CREATION_OPTIONS, Simulation } from '@blackwater/simulation';

const DAY = 1440;
const advance = (simulation: Simulation, minutes: number) => simulation.advance(minutes, { interruptible: false });
function approach(simulation: Simulation, objectId: string): void {
  const object = simulation.world.life!.objects[objectId]!;
  for (let attempt = 0; attempt < 5; attempt++) {
    const result = simulation.movePlayer(object.position);
    expect(result.ok, result.reason).toBe(true);
    if (Math.hypot(simulation.world.player.position.x - object.position.x, simulation.world.player.position.y - object.position.y) < 1) return;
  }
  throw new Error('Could not reach the object after weather interruptions.');
}
function complete(simulation: Simulation, objectId: string, actionId: string): void {
  const action = simulation.objects.use(simulation.world.player.id, objectId, actionId);
  expect(action.ok, action.reason).toBe(true);
  advance(simulation, action.durationMinutes!);
}
function worker(seed: string): Simulation {
  return createSimulation({ seed, population: 1, creation: { ...DEFAULT_CREATION_OPTIONS, scenarioId: 'worker' } });
}
function workOnDay(simulation: Simulation, objectId: string, day: number): void {
  const target = day * DAY + 480;
  expect(target).toBeGreaterThanOrEqual(simulation.world.time);
  advance(simulation, target - simulation.world.time);
  complete(simulation, objectId, 'work');
}

describe('character development through the complete simulation', () => {
  it('rejects duplicate traits in legacy saves before migration without mutating the input', () => {
    const simulation = createSimulation({ seed: 'legacy-invalid-traits', population: 1 });
    const legacy = simulation.snapshot();
    legacy.world.life!.version = 1;
    delete legacy.world.life!.development;
    legacy.world.life!.profiles.player!.traits = [
      { id: 'patient', source: 'scenario', acquiredAt: legacy.world.time },
      { id: 'patient', source: 'scenario', acquiredAt: legacy.world.time },
    ];
    const original = JSON.stringify(legacy);
    expect(() => Simulation.fromSave(legacy)).toThrow('Duplicate trait');
    expect(JSON.stringify(legacy)).toBe(original);
    simulation.dispose();
  });

  it('requires seven distinct reading days for curiosity while every actual minute trains study', () => {
    const simulation = createSimulation({ seed: 'seven-reading-days', population: 1 });
    const bookshelf = 'object:public:bookshelf';
    approach(simulation, bookshelf);
    for (let i = 0; i < 3; i++) complete(simulation, bookshelf, 'read');
    expect(simulation.development.skill('player', 'study')).toMatchObject({ xp: 135, level: 2, learned: true });
    expect(simulation.development.personality('player').curious).toMatchObject({ active: false, supportDays: 1 });
    for (let day = 1; day < 7; day++) {
      advance(simulation, day * DAY + 480 - simulation.world.time);
      complete(simulation, bookshelf, 'read');
      expect(simulation.development.personality('player').curious!.active).toBe(day === 6);
    }
    expect(simulation.development.personality('player').curious).toMatchObject({ active: true, intensity: 50, supportDays: 7, source: 'gameplay' });
    expect(simulation.development.skill('player', 'study').xp).toBe(405);
    expect(simulation.bus.errors).toEqual([]);
    assertWorldIntegrity(simulation.world); simulation.dispose();
  });

  it('builds local reliability slowly, loses it on voluntary abandonment, and recovers through three new days', () => {
    const simulation = worker('local-reliability');
    const job = simulation.world.life!.jobs.player!;
    const workstation = `object:${job.workplaceId}:workstation`;
    const community = simulation.world.buildings[job.workplaceId]!.position.regionId;
    const otherCommunity = Object.keys(simulation.world.regions).find(id => id !== community)!;
    approach(simulation, workstation);
    for (let day = 0; day < 5; day++) {
      workOnDay(simulation, workstation, day);
      expect(simulation.development.reputation('player', community).reliable!.active).toBe(day === 4);
    }
    expect(simulation.development.reputation('player', otherCommunity)).toEqual({});

    for (const cause of ['weather', 'system'] as const) {
      const action = simulation.objects.use('player', workstation, 'work'); expect(action.ok, action.reason).toBe(true);
      advance(simulation, 7);
      expect(simulation.objects.cancel('player', cause).ok).toBe(true);
      advance(simulation, 0);
      expect(simulation.development.reputation('player', community).reliable!.active).toBe(true);
    }
    expect(simulation.objects.use('player', workstation, 'work').ok).toBe(true);
    advance(simulation, 7);
    expect(simulation.cancelAction().ok).toBe(true);
    advance(simulation, 0);
    expect(simulation.development.reputation('player', community).reliable).toMatchObject({ active: false, recoveryDays: 0 });
    // Completing another commitment on the same day cannot erase the abandonment.
    complete(simulation, workstation, 'work');
    expect(simulation.development.reputation('player', community).reliable!.active).toBe(false);
    for (let day = 5; day < 8; day++) {
      workOnDay(simulation, workstation, day);
      expect(simulation.development.reputation('player', community).reliable!.active).toBe(day === 7);
    }
    const recovered = simulation.development.reputation('player', community);
    advance(simulation, DAY * 10);
    expect(simulation.development.reputation('player', community)).toEqual(recovered);
    expect(simulation.development.reputation('player', otherCommunity)).toEqual({});
    expect(simulation.bus.errors).toEqual([]);
    assertWorldIntegrity(simulation.world); simulation.dispose();
  });

  it('unlocks qualified employment through real paid practice and retains learned skills and contracts after disuse', () => {
    const simulation = worker('qualified-practice');
    const job = simulation.world.life!.jobs.player!;
    const workstation = `object:${job.workplaceId}:workstation`;
    approach(simulation, workstation);
    expect(simulation.quitJob().ok).toBe(true);
    expect(simulation.applyForJob(job.workplaceId, 'qualified-service')).toMatchObject({ ok: false });
    expect(simulation.applyForJob(job.workplaceId).ok).toBe(true);
    advance(simulation, Math.max(0, 480 - simulation.world.time));
    complete(simulation, workstation, 'work');
    expect(simulation.development.skill('player', 'service')).toMatchObject({ xp: 90, level: 1 });
    complete(simulation, workstation, 'work');
    expect(simulation.development.skill('player', 'service')).toMatchObject({ xp: 150, level: 2 });
    expect(simulation.quitJob().ok).toBe(true);
    expect(simulation.applyForJob(job.workplaceId, 'qualified-service').ok).toBe(true);
    advance(simulation, DAY * 30);
    expect(simulation.development.skill('player', 'service')).toMatchObject({ xp: 30, level: 1, learned: true });
    expect(simulation.world.life!.jobs.player!.roleId).toBe('qualified-service');
    expect(simulation.bus.errors).toEqual([]);
    assertWorldIntegrity(simulation.world); simulation.dispose();
  });

  it('restores mid-practice and queued consequences exactly without duplicate experience or evidence', () => {
    const original = createSimulation({ seed: 'practice-checkpoint', population: 1 });
    const bookshelf = 'object:public:bookshelf'; approach(original, bookshelf);
    expect(original.objects.use('player', bookshelf, 'read').ok).toBe(true);
    advance(original, 17);
    const checkpoint = serializeSave(original.snapshot());
    const restored = Simulation.fromSave(parseSave(checkpoint));
    expect(serializeSave(restored.snapshot())).toBe(checkpoint);
    for (const simulation of [original, restored]) {
      expect(simulation.objects.cancel('player', 'system').ok).toBe(true);
      expect(simulation.world.life!.development!.pending).toHaveLength(1);
    }
    const pendingCheckpoint = serializeSave(original.snapshot());
    const restoredPending = Simulation.fromSave(parseSave(pendingCheckpoint));
    expect(serializeSave(restoredPending.snapshot())).toBe(pendingCheckpoint);
    for (const simulation of [original, restored, restoredPending]) {
      advance(simulation, 0);
      expect(simulation.development.skill('player', 'study')).toMatchObject({ xp: 17, level: 0, learned: false });
      expect(simulation.world.life!.development!.pending).toEqual([]);
      complete(simulation, bookshelf, 'read');
      expect(simulation.development.skill('player', 'study')).toMatchObject({ xp: 62, level: 1, learned: true });
      expect(simulation.bus.errors).toEqual([]);
      assertWorldIntegrity(simulation.world);
    }
    expect(serializeSave(restored.snapshot())).toBe(serializeSave(original.snapshot()));
    expect(serializeSave(restoredPending.snapshot())).toBe(serializeSave(original.snapshot()));
    original.dispose(); restored.dispose(); restoredPending.dispose();
  });
});
