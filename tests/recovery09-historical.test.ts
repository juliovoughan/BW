import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MemoryCheckpointStorage } from '@blackwater/core';
import { runEndurance07 } from '../tools/benchmark/phase07-endurance';
import { ReadOnlyHistoricalStorage09, runHistoricalRecovery09, selectHistoricalBoundary09 } from '../tools/benchmark/phase09-historical';

async function treeDigest(directory: string): Promise<string> {
  const hash = createHash('sha256');
  async function walk(at: string): Promise<void> {
    for (const entry of (await readdir(at, { withFileTypes: true })).sort((a, b) => a.name < b.name ? -1 : 1)) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) { hash.update(relative(directory, path)); hash.update('\0'); hash.update(await readFile(path)); hash.update('\0'); }
    }
  }
  await walk(directory); return hash.digest('hex');
}

describe('Phase09 historical checkpoint observation without rewriting evidence', () => {
  it('rejects all storage mutations and delegates only bounded reads and pointer lookups', async () => {
    const storage = new MemoryCheckpointStorage();
    await storage.put('sample', new Uint8Array([1, 2, 3]));
    const readonly = new ReadOnlyHistoricalStorage09(storage);
    expect(await readonly.read('sample', 3)).toEqual(new Uint8Array([1, 2, 3]));
    await expect(readonly.read('sample', 2)).rejects.toThrow();
    await expect(readonly.put()).rejects.toThrow('read-only');
    await expect(readonly.commit()).rejects.toThrow('read-only');
    expect(await readonly.active('absent')).toBeUndefined();
    expect(await storage.read('sample', 3)).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('verifies the original full hash before upgrade and leaves every historical file unchanged', async () => {
    const root = await mkdtemp(join(tmpdir(), 'blackwater09-historical-')), directory = join(root, 'reference');
    try {
      const original = await runEndurance07({ directory, population: 10, seed: 'phase09-historical-readonly-v1', workload: 'phase06', durationMinutes: 120, blockMinutes: 60 });
      expect(original.status).toBe('PASSED');
      const before = await treeDigest(directory);
      const conventional = await runHistoricalRecovery09({ directory, recovery: false, minutes: 60, actorIds: ['npc-00001'], output: join(root, 'off.json') });
      expect(conventional.status).toBe('PASSED'); expect(conventional.completedMinutes).toBe(60);
      expect(conventional.initialHash).toEqual({ sha256: original.manifest!.boundary.portableSha256, bytes: original.manifest!.boundary.portableBytes });
      expect(conventional.operationalWorldReleased).toBe(true);
      const recovery = await runHistoricalRecovery09({ directory, recovery: true, minutes: 60, actorIds: ['npc-00001'], output: join(root, 'on.json') });
      expect(recovery.status).toBe('PASSED');
      expect(recovery.initialHash?.sha256).not.toBe(conventional.initialHash?.sha256);
      const repeated = await runHistoricalRecovery09({ directory, recovery: true, minutes: 60, actorIds: ['npc-00001'], output: join(root, 'on-repeat.json') });
      expect(repeated.status).toBe('PASSED'); expect(repeated.finalHash).toEqual(recovery.finalHash);
      expect(await treeDigest(directory)).toBe(before);
      const anchor = await selectHistoricalBoundary09(directory, { prefixDay: 0 });
      expect(anchor.boundary.portableSha256).toBe(original.manifest!.initialSha256);
      await expect(selectHistoricalBoundary09(directory, { slot: 'orphan-slot' })).rejects.toThrow('not uniquely confirmed');
      await expect(runHistoricalRecovery09({ directory, minutes: 0, output: join(directory, 'forbidden.json') })).rejects.toThrow('outside');
      const alias = join(root, 'input-alias'); await symlink(directory, alias, 'dir');
      await expect(runHistoricalRecovery09({ directory, minutes: 0, output: join(alias, 'also-forbidden.json') })).rejects.toThrow('outside');
      expect(await treeDigest(directory)).toBe(before);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('records a proved caller cancellation as incomplete while preserving the immutable recovery point', async () => {
    const root = await mkdtemp(join(tmpdir(), 'blackwater09-historical-cancel-')), directory = join(root, 'reference');
    try {
      await runEndurance07({ directory, population: 10, seed: 'phase09-historical-cancel-v1', workload: 'phase06', durationMinutes: 60, blockMinutes: 60 });
      const before = await treeDigest(directory), controller = new AbortController(); controller.abort(Error('Controlled caller cancellation'));
      const result = await runHistoricalRecovery09({ directory, recovery: true, minutes: 60, signal: controller.signal, output: join(root, 'cancelled.json') });
      expect(result.status).toBe('INCOMPLETE'); expect(result.completedMinutes).toBe(0); expect(result.operationalWorldReleased).toBe(true);
      expect(result.stage).toBe('guard'); expect(result.measurements).not.toHaveProperty('loadVerifyAndActivate');
      expect(await treeDigest(directory)).toBe(before);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
