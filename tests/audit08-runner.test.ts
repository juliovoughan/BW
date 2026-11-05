import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runEndurance07 } from '../tools/benchmark/phase07-endurance';
import { audit08Cli } from '../tools/audit/phase08-run';

describe('Phase08 observer-only runner integration', () => {
  it('keeps exact canonical results and observation state through a real checkpoint resume', async () => {
    const root = await mkdtemp(join(tmpdir(), 'blackwater-audit08-'));
    try {
      const plain = await runEndurance07({ directory: join(root, 'plain'), population: 4, seed: 'audit08-full-runner', workload: 'phase06', durationMinutes: 2880, turnMinutes: 60 });
      expect(plain.status).toBe('PASSED');
      const directory = join(root, 'observed');
      const first = await audit08Cli(['--directory', directory, '--population', '4', '--seed', 'audit08-full-runner', '--days', '2', '--workload', 'phase06', '--max-blocks', '1']);
      expect(first?.status).toBe('INCOMPLETE');
      const second = await audit08Cli(['--directory', directory, '--resume', 'true']);
      expect(second?.status).toBe('PASSED');
      expect(second?.manifest?.boundary.portableSha256).toBe(plain.manifest?.boundary.portableSha256);
      const boundary = second!.manifest!.boundary;
      const state = JSON.parse(await readFile(join(directory, 'audit', `observer-${boundary.commitId}.json`), 'utf8'));
      expect(state.state.at).toBe(boundary.time); expect(state.state.hourlySamples).toBe(49);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it('retains the original daily hash grid after a checkpoint at a partial logical day', async () => {
    const root = await mkdtemp(join(tmpdir(), 'blackwater-audit08-grid-'));
    try {
      const base = { population: 3, seed: 'audit08-grid', workload: 'phase06' as const, durationMinutes: 1440, turnMinutes: 60, alignBlocksToStart: true };
      const plain = await runEndurance07({ ...base, directory: join(root, 'plain') });
      const stop = new AbortController(); let turns = 0;
      const first = await runEndurance07({ ...base, directory: join(root, 'split'), signal: stop.signal, diagnostics: { turn() { if (++turns === 3) stop.abort(); } } });
      expect(first.manifest?.completedMinutes).toBe(180);
      const resumed = await runEndurance07({ directory: join(root, 'split'), resume: true, alignBlocksToStart: true });
      expect(resumed.status).toBe('PASSED'); expect(resumed.manifest?.completedDays).toBe(1);
      expect(resumed.manifest?.boundary.portableSha256).toBe(plain.manifest?.boundary.portableSha256);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
