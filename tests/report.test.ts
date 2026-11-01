import { describe, expect, it, afterEach } from 'vitest';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { archiveManifest, parseLogTotals, parseVitest, renderConsolidated, verifyManifest, type PhaseManifest } from '../tools/report/library';
import { bootstrapHistory, git } from '../tools/report/history';

const temporary: string[] = [];
const repository = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// Source archives contain verified historical reports, but deliberately omit .git.
const hasHistoricalGit = spawnSync('git', ['cat-file', '-e', 'b1084d6^{commit}'], { cwd: repository, stdio: 'ignore' }).status === 0;
afterEach(async () => { await Promise.all(temporary.splice(0).map(path => rm(path, { recursive: true, force: true }))); });
async function directory(): Promise<string> { const path = await mkdtemp(join(tmpdir(), 'blackwater-reports-')); temporary.push(path); return path; }
const metadata = (phase: number): Omit<PhaseManifest, 'version' | 'reports' | 'tests' | 'timezone'> => ({
  phase, title: `Phase ${phase}`, kind: 'current', implementationCommit: 'a'.repeat(40), implementationAt: '2026-10-30T12:00:00Z', recordedAt: '2026-10-30T12:05:00Z', changelog: ['Implemented a tested engine change.'], limitations: ['No fabricated historical measurements.'],
});
const log = (tests = 1) => `Test Files  1 passed (1)\n     Tests  ${tests} passed (${tests})\n`;
const json = () => JSON.stringify({ numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, numPendingTests: 0, testResults: [{ name: 'engine.test.ts', assertionResults: [{ fullName: 'engine preserves identity', status: 'passed', duration: 2.5, failureMessages: [] }] }] });
async function phase(root: string, n: number, individual = false): Promise<string> {
  const path = join(root, `phase-${String(n).padStart(2, '0')}`); await mkdir(path, { recursive: true });
  await writeFile(join(path, 'checks.log'), log());
  if (individual) await writeFile(join(path, 'vitest.json'), json());
  await archiveManifest(path, metadata(n)); return path;
}

describe('faithful phase reporting', () => {
  it('parses historical aggregate totals without manufacturing individual measurements', () => {
    expect(parseLogTotals('noise\n Test Files  9 passed (9)\n Tests  98 passed (98)\n Duration 3.64s\n')).toEqual({ tests: 98, passed: 98, failed: 0, pending: 0, files: 9 });
    expect(parseLogTotals('not a test result')).toBeUndefined();
    expect(() => parseLogTotals('Tests 3 passed (4)')).toThrow(/Inconsistent/);
  });
  it('validates nominal Vitest results against declared totals including failed/pending cases', () => {
    const input = JSON.parse(json());
    input.numTotalTests = 3; input.numPassedTests = 1; input.numFailedTests = 1;
    input.testResults[0].assertionResults.push({ title: 'failure', status: 'failed', duration: 3, failureMessages: ['actual failure'] }, { title: 'pending', status: 'pending', duration: null });
    expect(parseVitest(JSON.stringify(input)).totals).toEqual({ tests: 3, passed: 1, failed: 1, pending: 1, files: 1 });
    input.numPassedTests = 3;
    expect(() => parseVitest(JSON.stringify(input))).toThrow(/disagree/);
  });
  it('embeds every original report in chronological order and renders deterministically', async () => {
    const root = await directory(); await phase(root, 1); const second = await phase(root, 2, true);
    const original = await readFile(join(second, 'vitest.json'), 'utf8');
    const text = await renderConsolidated(root);
    expect(text.indexOf('FASE 01')).toBeLessThan(text.indexOf('FASE 02'));
    expect(text).toContain(original); expect(text).toContain('PASS'); expect(text).toContain('2.5 ms');
    expect(text).toContain('não registado nos relatórios históricos');
    expect(text).toContain('Europe/Lisbon'); expect(text).not.toContain('\r');
    expect(await renderConsolidated(root)).toBe(text);
  });
  it('rejects omitted phases rather than silently producing an incomplete history', async () => {
    const root = await directory(); await phase(root, 1); await phase(root, 3);
    await expect(renderConsolidated(root)).rejects.toThrow(/Missing or misnumbered/);
  });
  it('detects modification, deletion and additions to archived evidence', async () => {
    const root = await directory(); const path = await phase(root, 1);
    await writeFile(join(path, 'checks.log'), log() + 'changed\n');
    await expect(verifyManifest(path)).rejects.toThrow(/changed/);
    await writeFile(join(path, 'checks.log'), log());
    await writeFile(join(path, 'extra.log'), 'unregistered');
    await expect(verifyManifest(path)).rejects.toThrow(/additional/);
    await rm(join(path, 'extra.log')); await rm(join(path, 'checks.log'));
    await expect(verifyManifest(path)).rejects.toThrow(/Missing/);
  });
  it('does not overwrite a previously registered manifest with changed metadata', async () => {
    const root = await directory(); const path = await phase(root, 1);
    await expect(archiveManifest(path, { ...metadata(1), title: 'Changed history' })).rejects.toThrow(/immutable/);
    expect((await verifyManifest(path)).title).toBe('Phase 1');
  });
  it('rejects mixed aggregate/individual test runs', async () => {
    const root = await directory(); await writeFile(join(root, 'checks.log'), log(2)); await writeFile(join(root, 'vitest.json'), json());
    await expect(archiveManifest(root, metadata(1))).rejects.toThrow(/mix different/);
  });
  it('rejects malformed command metadata and report path traversal', async () => {
    const root = await directory(); const path = await phase(root, 1);
    const manifest = JSON.parse(await readFile(join(path, 'manifest.json'), 'utf8')) as PhaseManifest;
    manifest.reports[0]!.path = '../checks.log';
    await writeFile(join(path, 'manifest.json'), JSON.stringify(manifest));
    await expect(verifyManifest(path)).rejects.toThrow();
    const another = await directory(); await writeFile(join(another, 'checks.log'), log());
    await writeFile(join(another, 'commands.json'), JSON.stringify({ commands: [{ command: 'test', exitCode: 'success' }] }));
    await expect(archiveManifest(another, metadata(1))).rejects.toThrow(/exit code/);
  });
  it.skipIf(!hasHistoricalGit)('extracts both real historical phases from Git including all preserved reports', async () => {
    const root = await directory();
    await bootstrapHistory(repository, root);
    const a = await verifyManifest(join(root, 'phase-01')), b = await verifyManifest(join(root, 'phase-02'));
    expect(a.tests.tests).toBe(98); expect(b.tests.tests).toBe(141);
    expect(a.reports.some(r => r.path === 'benchmarks.json')).toBe(true);
    expect(b.reports.some(r => r.path === 'life-browser-checks.json')).toBe(true);
    expect(a.evidenceCommit).toMatch(/^b1084d6/); expect(b.evidenceCommit).toMatch(/^b122acb/);
    const text = await renderConsolidated(root);
    expect(text).toContain('3689');
    const originalLog = git(repository, ['show', 'b1084d6:artifacts/checks.log']);
    expect(await readFile(join(root, 'phase-01/checks.log'), 'utf8')).toBe(originalLog);
    expect(text).toContain(originalLog);
    await bootstrapHistory(repository, root);
    expect(await renderConsolidated(root)).toBe(text);
  });
});
