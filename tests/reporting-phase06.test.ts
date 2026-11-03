import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { mutableReportOutput } from '../tools/report/mutable-output';

let directory: string;
beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'blackwater-report-output06-')); });
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });
async function registerArchive(path: string): Promise<void> {
  await mkdir(path, { recursive: true });
  await writeFile(join(path, 'manifest.json'), JSON.stringify({ version: 1, phase: 6, implementationCommit: 'a'.repeat(40), reports: [] }));
}

describe('phase report output protects registered evidence', () => {
  it('accepts a new run path without creating directories or files during the check', async () => {
    const output = join(directory, 'runs', 'phase-06', 'benchmark-latest.json');
    expect(await mutableReportOutput(output)).toBe(resolve(output));
    await expect(access(join(directory, 'runs'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects a registered archive through nested paths and preserves existing report bytes', async () => {
    const archive = join(directory, 'phase-06'), existing = join(archive, 'checks.log');
    await registerArchive(archive); await writeFile(existing, 'historical evidence\n');
    await expect(mutableReportOutput(existing)).rejects.toThrow('immutable');
    await expect(mutableReportOutput(join(archive, 'future', 'nested', 'report.json'))).rejects.toThrow('immutable');
    expect(await readFile(existing, 'utf8')).toBe('historical evidence\n');
  });

  it('rejects symlinked archive parents and existing output-file links', async () => {
    const archive = join(directory, 'phase-06'), inside = join(archive, 'nested');
    await registerArchive(archive); await mkdir(inside);
    const alias = join(directory, 'alias');
    await symlink(inside, alias, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(mutableReportOutput(join(alias, 'new', 'report.json'))).rejects.toThrow('immutable');
    if (process.platform !== 'win32') {
      const existing = join(inside, 'report.json'), outputAlias = join(directory, 'report-link.json');
      await writeFile(existing, '{"historical":true}\n'); await symlink(existing, outputAlias, 'file');
      await expect(mutableReportOutput(outputAlias)).rejects.toThrow('immutable');
      expect(await readFile(existing, 'utf8')).toBe('{"historical":true}\n');
    }
  });

  it('permits phase assembly before registration and refuses an unreadable existing manifest', async () => {
    const archive = join(directory, 'phase-06'), output = join(archive, 'report.json');
    await mkdir(archive); expect(await mutableReportOutput(output)).toBe(output);
    await writeFile(join(archive, 'manifest.json'), 'not valid JSON');
    await expect(mutableReportOutput(output)).rejects.toThrow('Cannot inspect existing manifest');
    expect(await readFile(join(archive, 'manifest.json'), 'utf8')).toBe('not valid JSON');
  });
});
