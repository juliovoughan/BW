import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runEndurance07 } from '../tools/benchmark/phase07-endurance';
import { runPhase09 } from '../tools/benchmark/phase09-run';

describe('Phase09 observed endurance runner', () => {
  it('resumes the actual checkpoint without changing the canonical result or duplicating hourly observations', async () => {
    const root = await mkdtemp(join(tmpdir(), 'blackwater-audit09-'));
    try {
      const base = { population: 10, seed: 'phase09-observer-continuity', durationMinutes: 180, blockMinutes: 60, turnMinutes: 60, recovery: true };
      const plain = await runEndurance07({ ...base, directory: join(root, 'plain'), workload: 'phase09' });
      expect(plain.status).toBe('PASSED');
      const directory = join(root, 'observed');
      const first = await runPhase09({ ...base, directory, maxBlocks: 1 });
      expect(first.status).toBe('INCOMPLETE'); expect(first.manifest?.completedMinutes).toBe(60);
      const resumed = await runPhase09({ directory, resume: true });
      expect(resumed.status).toBe('PASSED');
      expect(resumed.manifest?.boundary.portableSha256).toBe(plain.manifest?.boundary.portableSha256);
      const boundary = resumed.manifest!.boundary;
      const observed = JSON.parse(await readFile(join(directory, 'audit09', `observer-${boundary.commitId}.json`), 'utf8'));
      expect(observed.state.at).toBe(boundary.time); expect(observed.state.hourlySamples).toBe(4);
      const entries = await readdir(join(directory, 'audit09', resumed.attemptId));
      expect(entries).not.toContain('actors.jsonl');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it('persists recovery disabled and rejects a resume that changes the behavior configuration', async () => {
    const root = await mkdtemp(join(tmpdir(), 'blackwater-audit09-off-'));
    try {
      const directory = join(root, 'observed');
      const first = await runPhase09({ directory, population: 3, seed: 'phase09-observer-disabled', durationMinutes: 120, blockMinutes: 60, recovery: false, maxBlocks: 1 });
      expect(first.status).toBe('INCOMPLETE'); expect(first.manifest?.config.recovery).toBe(false);
      const selectedBefore = await readFile(join(directory, 'progress.json'), 'utf8');
      await expect(runPhase09({ directory, resume: true, recovery: true })).rejects.toThrow('configuration changed');
      expect(await readFile(join(directory, 'progress.json'), 'utf8')).toBe(selectedBefore);
      const resumed = await runPhase09({ directory, resume: true });
      expect(resumed.status).toBe('PASSED'); expect(resumed.manifest?.config.recovery).toBe(false);
      const lines = (await readFile(join(directory, 'audit09', resumed.attemptId, 'hourly.jsonl'), 'utf8')).trim().split('\n');
      const last = JSON.parse(lines.at(-1)!);
      expect(last.recovery.enabled).toBe(false); expect(last.recovery.version).toBe(1);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
