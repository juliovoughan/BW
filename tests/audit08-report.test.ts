import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { gzipSync } from 'node:zlib';
import { audit08Cli } from '../tools/audit/phase08-run';
import { collectAudit08, writeAuditReports08 } from '../tools/audit/phase08-report';

describe('Phase08 reports admit only the confirmed recovery chain', () => {
  it('reanalyses compressed original hourly streams without inflating a world or double-counting a plain duplicate', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'blackwater-audit08-gzip-'));
    const quiet = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const result = await audit08Cli(['--directory', directory, '--population', '3', '--minutes', '120', '--seed', 'audit08-gzip']);
      expect(result?.status).toBe('PASSED');
      const path = join(directory, 'audit', result!.attemptId, 'hourly.jsonl');
      await writeFile(`${path}.gz`, gzipSync(await readFile(path)));
      const duplicate = await collectAudit08(directory); expect(duplicate.hours.size).toBe(3);
      await rm(path);
      const compressed = await collectAudit08(directory);
      expect([...compressed.hours]).toEqual([...duplicate.hours]); expect(compressed.issues).toEqual([]);
    } finally { quiet.mockRestore(); await rm(directory, { recursive: true, force: true }); }
  });
  it('combines actual resumed observations while excluding orphan and future diagnostic rows', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'blackwater-audit08-report-'));
    const quiet = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const first = await audit08Cli(['--directory', directory, '--population', '3', '--days', '2', '--seed', 'audit08-report-lineage', '--max-blocks', '1']);
      expect(first?.status).toBe('INCOMPLETE');
      const second = await audit08Cli(['--directory', directory, '--resume', 'true']);
      expect(second?.status).toBe('PASSED');
      const before = await collectAudit08(directory), endpoint = before.hours.get(second!.manifest!.boundary.time)!;
      const orphan = join(directory, 'audit', '00000000-0000-0000-0000-000000000000'); await mkdir(orphan);
      await writeFile(join(orphan, 'hourly.jsonl'), JSON.stringify({ ...endpoint, residents: 999999 }) + '\n');
      const orphanAttempt = join(directory, 'attempts', '00000000-0000-0000-0000-000000000000'); await mkdir(orphanAttempt);
      const selectedBlock = JSON.parse(await readFile(join(directory, 'attempts', second!.attemptId, 'block-0000002.json'), 'utf8'));
      // Re-execution after an orphan write can produce the same content hash.
      // The progress selector's slot identifies which attempt actually won.
      selectedBlock.boundary.slot = 'b2-00000000-0000-0000-0000-000000000000';
      await writeFile(join(orphanAttempt, 'block-0000002.json'), JSON.stringify(selectedBlock));
      await appendFile(join(directory, 'audit', second!.attemptId, 'hourly.jsonl'), JSON.stringify({ ...endpoint, at: endpoint.at + 60, residents: 888888 }) + '\n');
      const after = await collectAudit08(directory);
      expect(after.hours.size).toBe(49); expect(after.hours.get(endpoint.at)?.residents).toBe(endpoint.residents);
      expect(Object.keys(after.admittedAttempts)).toHaveLength(2); expect(after.ignoredDiagnosticRows).toBeGreaterThanOrEqual(2);
      expect(after.issues).toEqual([]);
      const summary = await writeAuditReports08(directory, join(directory, 'reports'));
      expect(summary.completedDays).toBe(2); expect(summary.confirmedDailyRows).toBe(3); expect(summary.canonicalBoundary.portableSha256).toBe(second!.manifest!.boundary.portableSha256);
      const daily = JSON.parse(await readFile(join(directory, 'reports', 'daily-metrics.json'), 'utf8')) as { measuredTurns: number }[];
      expect(daily.slice(1).map(row => row.measuredTurns)).toEqual([24, 24]);
      expect(summary.statisticalConvention).toContain('average the two middle');
    } finally { quiet.mockRestore(); await rm(directory, { recursive: true, force: true }); }
  });

  it('reports a selected one-day prefix as incomplete despite successful later raw attempts', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'blackwater-audit08-report-rollback-'));
    const quiet = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const first = await audit08Cli(['--directory', directory, '--population', '3', '--days', '2', '--seed', 'audit08-report-rollback', '--max-blocks', '1']);
      const completed = await audit08Cli(['--directory', directory, '--resume', 'true']); expect(completed?.status).toBe('PASSED');
      // This fixture explicitly restores only the progress selector. Later raw
      // sidecars remain on disk and must not turn the old selector into success.
      await writeFile(join(directory, 'progress.json'), JSON.stringify(first!.manifest));
      const summary = await writeAuditReports08(directory, join(directory, 'reports'));
      expect(summary.status).toBe('INCOMPLETE'); expect(summary.completedDays).toBe(1); expect(summary.hourlySamples).toBe(25);
      const daily = JSON.parse(await readFile(join(directory, 'reports', 'daily-metrics.json'), 'utf8')) as { day: number; status: string; sha256: string | null }[];
      expect(daily.find(row => row.day === 2)).toMatchObject({ status: 'NOT_RUN', sha256: null });
    } finally { quiet.mockRestore(); await rm(directory, { recursive: true, force: true }); }
  });
});
