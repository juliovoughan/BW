import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('retains a paid autonomous checkout under pressure and resumes both acknowledgement boundaries in fresh processes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'blackwater-143-retention-'));
  const worker = 'tools/audit/phase143-queue-retention.ts';
  const invoke = (action: string, args: string[] = []) => JSON.parse(execFileSync(process.execPath,
    ['--import', 'tsx', worker, '--directory', directory, '--action', action, ...args], { encoding: 'utf8', timeout: 20_000 }));
  try {
    const reference = invoke('prepare');
    expect(reference.status).toBe('PASSED');
    expect(reference.pressure).toMatchObject({ rejectedAtLiveCapacity: true });
    expect(reference.boundaries['before-ack']).toMatchObject({ goalStatus: 'active', stepStatus: 'running', retained: true, owned: 3 });
    expect(reference.boundaries['after-ack']).toMatchObject({ goalStatus: 'completed', stepStatus: 'completed', retained: true, owned: 3 });
    expect(reference.final).toMatchObject({ goalStatus: 'completed', retained: false, owned: 3, goalReference: reference.resultId });
    expect(reference.final.purchases).toHaveLength(1);
    const processIds = new Set<number>([reference.processId]);
    for (const boundary of ['before-ack', 'after-ack']) {
      const resumed = invoke('replay', ['--boundary', boundary]);
      expect(resumed.status).toBe('PASSED');
      expect(resumed.restored).toEqual(reference.boundaries[boundary]);
      expect(resumed.final).toEqual(reference.final);
      processIds.add(resumed.processId);
    }
    expect(processIds.size).toBe(3);
  } finally { await rm(directory, { force: true, recursive: true }); }
}, 60_000);
