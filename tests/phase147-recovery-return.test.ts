import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { assertWorldIntegrity, CheckpointStore, MemoryCheckpointStorage, serializeSave } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { nodeSha256 } from '../tools/storage/node';

const decisionDigest = (sim: Simulation) => createHash('sha256').update(serializeSave(sim.snapshot())).digest('hex');

describe('recovery after a physical return to the city', () => {
  it('rearms an overdue food recovery at arrival, not on a later save/load', async () => {
    const direct = Simulation.create({ seed: 'phase147-recovery-return', workload: 'phase13', population: 4 });
    const id = 'npc-00001';
    let portable: Simulation | undefined;
    let checkpoint: Simulation | undefined;
    try {
      const now = direct.world.time, home = direct.world.citizens[id]!.homeId;
      expect(direct.recovery.recordFailure({
        id: 'phase147-missing-meal', actorId: id, at: now, action: 'eat', level: 4, priority: 'HIGH',
        trueReason: 'ITEM_UNAVAILABLE', perceivedReason: 'ITEM_UNAVAILABLE', observableByActor: true,
      })).toBe(true);
      const initial = direct.scheduler.pending.filter(task => task.kind === 'recovery.cohort');
      expect(initial).toHaveLength(1);
      const key = initial[0]!.id;
      expect(direct.demography!.depart([id]).ok).toBe(true);
      const outbound = direct.world.demography!.trips[direct.world.demography!.residency[id]!.currentTripId!]!;
      direct.advance(outbound.arrivesAt - now, { interruptible: false });
      expect(direct.world.demography!.residency[id]!.status).toBe('outside');
      expect(direct.scheduler.hasTask(key)).toBe(false);
      expect(direct.recovery.actor(id)?.nextAt).toBeLessThan(direct.world.time);
      expect(direct.demography!.return([id], home).ok).toBe(true);
      const inbound = direct.world.demography!.trips[direct.world.demography!.residency[id]!.currentTripId!]!;
      direct.advance(inbound.arrivesAt - direct.world.time, { interruptible: false });
      expect(direct.world.demography!.residency[id]!.status).toBe('resident');
      const saved = direct.snapshot();
      portable = Simulation.fromSave(saved);
      const store = new CheckpointStore(new MemoryCheckpointStorage(), nodeSha256);
      await direct.checkpoint(store, 'return');
      checkpoint = await Simulation.fromCheckpoint(store, 'return');
      expect({
        live: direct.scheduler.getTask(key)?.dueAt,
        portable: portable.scheduler.getTask(key)?.dueAt,
        checkpoint: checkpoint?.scheduler.getTask(key)?.dueAt,
        portableSequence: portable.scheduler.snapshot().sequence,
        checkpointSequence: checkpoint?.scheduler.snapshot().sequence,
      }).toEqual({
        live: inbound.arrivesAt + 1,
        portable: inbound.arrivesAt + 1,
        checkpoint: inbound.arrivesAt + 1,
        portableSequence: saved.scheduler.sequence,
        checkpointSequence: saved.scheduler.sequence,
      });
      const digest = decisionDigest(direct);
      expect(decisionDigest(portable)).toBe(digest);
      expect(decisionDigest(checkpoint!)).toBe(digest);
      const executions = direct.scheduler.metrics.byKind['recovery.cohort']?.count ?? 0;
      for (const sim of [direct, portable, checkpoint!]) sim.advance(1, { interruptible: false });
      expect(direct.scheduler.metrics.byKind['recovery.cohort']?.count).toBe(executions + 1);
      expect(decisionDigest(portable)).toBe(decisionDigest(direct));
      expect(decisionDigest(checkpoint!)).toBe(decisionDigest(direct));
      assertWorldIntegrity(direct.world);
      expect(direct.bus.errors).toEqual([]);
    } finally { direct.dispose(); portable?.dispose(); checkpoint?.dispose(); }
  });
});
