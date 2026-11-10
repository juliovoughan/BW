import { mkdtemp, readFile, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runEndurance07 } from '../tools/benchmark/phase07-endurance';
import { replayAudit08 } from '../tools/audit/phase08-replay';

describe('Phase08 controlled checkpoint recovery without engine changes', () => {
  it('restores a real intermediate checkpoint and reproduces its complete future, ignoring an unselected orphan', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'blackwater08-replay-'));
    try {
      const first = await runEndurance07({ directory, population: 3, seed: 'audit08-replay-purity', workload: 'phase06', durationMinutes: 4320, turnMinutes: 60, maxBlocks: 1 });
      expect(first.status).toBe('INCOMPLETE');
      const second = await runEndurance07({ directory, resume: true, maxBlocks: 1 }); expect(second.status).toBe('INCOMPLETE');
      const run = await runEndurance07({ directory, resume: true }); expect(run.status).toBe('PASSED');
      const before = await readFile(join(directory, 'progress.json'), 'utf8');
      const orphan = join(directory, 'attempts', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'); await mkdir(orphan);
      await writeFile(join(orphan, 'block-0000002.json'), JSON.stringify({ boundary: { ...run.manifest!.boundary,
        time: run.manifest!.startTime + 2880, index: 2, commitId: 'a'.repeat(64), portableSha256: 'b'.repeat(64) } }));
      await writeFile(join(orphan, 'block-9999999.json'), '{broken orphan');
      const selectedCopy = await readFile(join(directory, 'attempts', first.attemptId, 'block-0000001.json'), 'utf8');
      await writeFile(join(orphan, 'block-0000001.json'), selectedCopy);
      const report = await replayAudit08({ directory, prefixDay: 1, minutes: 1440, output: join(directory, 'recovery.json') });
      expect(report.status).toBe('PASSED'); expect(report.completedMinutes).toBe(1440);
      expect(report.verification).toMatchObject({ initialFullPortableHashAndBytes: true, finalFullPortableHashAndBytes: true,
        rngAndSchedulerIncludedInPortableHash: true, initialIntegrityAndConservationAgainstRunManifest: true, finalIntegrityAndConservationAgainstRunManifest: true });
      expect(report.ownership).toMatchObject({ releasedOperationalEngineBeforeReport: true });
      expect(report.references).toMatchObject({ selectedCommittedBoundaries: 4, ignoredMetadata: expect.any(Array) });
      expect((report.references as { ignoredMetadata: unknown[] }).ignoredMetadata.length).toBe(3);
      expect(await readFile(join(directory, 'progress.json'), 'utf8')).toBe(before);
      expect(JSON.parse(await readFile(join(directory, 'recovery.json'), 'utf8')).final).toEqual(report.final);
      // A resumed chain cannot silently become a new initial attempt if its load metadata disappears.
      await rm(join(directory, 'attempts', run.attemptId, 'load.json'));
      const truncated = await replayAudit08({ directory, prefixDay: 2, minutes: 1440, output: join(directory, 'truncated-chain.json') });
      expect(truncated.status).toBe('FAILED_INTEGRITY'); expect(truncated.initial).toBeUndefined();
      expect(truncated.failure).toMatchObject({ message: expect.stringContaining('initial checkpoint') });
      await writeFile(join(directory, 'attempts', run.attemptId, 'load.json'), '{broken selected load');
      const corrupted = await replayAudit08({ directory, prefixDay: 2, minutes: 1440, output: join(directory, 'corrupted-chain.json') });
      expect(corrupted.status).toBe('FAILED_INTEGRITY'); expect(corrupted.initial).toBeUndefined();
      expect(corrupted.failure).toMatchObject({ message: expect.stringContaining('metadata is unreadable') });
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
  it('refuses a concurrent operational world before loading and preserves its lock', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'blackwater08-replay-lock-'));
    try {
      const lock = JSON.stringify({ pid: process.pid, purpose: 'active-principal-test' });
      await writeFile(join(directory, 'run.lock'), lock);
      const report = await replayAudit08({ directory, prefixDay: 0, minutes: 0, output: join(directory, 'refused.json') });
      expect(report.status).toBe('INCOMPLETE'); expect(report.stage).toBe('guard'); expect(report.completedMinutes).toBe(0);
      expect(report.initial).toBeUndefined(); expect(await readFile(join(directory, 'run.lock'), 'utf8')).toBe(lock);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
});
