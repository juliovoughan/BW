import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { compactSave, expandSaveReceipts, serializeSave } from '@blackwater/core';
import { createSimulation } from '@blackwater/simulation';
import { normalizedSaveDigest } from '../tools/benchmark/canonical-save';

describe('streamed complete-save verification', () => {
  it('matches the complete native normalized JSON for compacted and unpacked worlds without modifying either input', () => {
    const s = createSimulation({ seed: 'streamed-save-digest', population: 30 });
    for (const id of ['10', '2', '0', '01', '4294967294', '4294967295']) expect(s.development.record({ id, actorId: 'player', kind: 'practice', targetId: 'study', at: s.world.time, minutes: 1 }).ok).toBe(true);
    s.advance(1440, { interruptible: false });
    const snapshot = s.snapshot(), compacted = compactSave(snapshot).save;
    for (const save of [snapshot, compacted]) {
      const before = serializeSave(save), normalized = serializeSave(expandSaveReceipts(save));
      expect(normalizedSaveDigest(save)).toEqual({ sha256: createHash('sha256').update(normalized).digest('hex'), bytes: Buffer.byteLength(normalized) });
      expect(serializeSave(save)).toBe(before);
    }
    s.dispose();
  });
});
