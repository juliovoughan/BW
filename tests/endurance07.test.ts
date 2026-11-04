import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { CheckpointStore } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { NodeCheckpointStorage, nodeSha256 } from '../tools/storage/node';
import { inspectEndurance07, runEndurance07, type EnduranceManifest } from '../tools/benchmark/phase07-endurance';

const execute = promisify(execFile), directories: string[] = [];
async function executeWorker(arguments_: string[]) {
  try { return await execute(process.execPath, arguments_); }
  catch (error) {
    const output = error as Error & { stdout?: string; stderr?: string };
    throw new Error(`${output.message}\nWorker stdout:\n${output.stdout ?? ''}\nWorker stderr:\n${output.stderr ?? ''}`, { cause: error });
  }
}
const fixture = { seed: 'phase07-endurance-real-runtime', population: 8, workload: 'phase04' as const, durationMinutes: 120, blockMinutes: 60, turnMinutes: 30 };
async function directory() { const path = await mkdtemp(join(tmpdir(), 'blackwater-endurance07-')); directories.push(path); return path; }
async function progress(path: string): Promise<EnduranceManifest> { return JSON.parse(await readFile(join(path, 'progress.json'), 'utf8')) as EnduranceManifest; }
afterEach(async () => { for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true }); });

describe('Phase07 explicit resumable endurance runner', () => {
  it('produces identical complete state across real process restarts and preserves attempt evidence', async () => {
    const directDirectory = await directory(), splitDirectory = await directory();
    const direct = await runEndurance07({ directory: directDirectory, ...fixture });
    expect(direct.status, direct.failure?.message).toBe('PASSED');
    const runner = fileURLToPath(new URL('../tools/benchmark/phase07-endurance.ts', import.meta.url));
    const loader = fileURLToPath(new URL('../node_modules/tsx/dist/loader.mjs', import.meta.url));
    await executeWorker(['--import', loader, runner, '--directory', splitDirectory, '--population', String(fixture.population), '--seed', fixture.seed,
      '--workload', fixture.workload, '--minutes', String(fixture.durationMinutes), '--block-minutes', '60', '--turn-minutes', '30', '--max-blocks', '1']);
    const prefix = await progress(splitDirectory); expect(prefix.status).toBe('INCOMPLETE'); expect(prefix.completedMinutes).toBe(60);
    const oldAttempt = await readFile(join(splitDirectory, 'attempts', prefix.lastAttemptId, 'ended.json'), 'utf8');
    await executeWorker(['--import', loader, runner, '--directory', splitDirectory, '--resume', 'true']);
    const resumed = await progress(splitDirectory); expect(resumed.status).toBe('PASSED'); expect(resumed.boundary.time).toBe(direct.manifest!.boundary.time);
    expect(resumed.boundary.portableSha256).toBe(direct.manifest!.boundary.portableSha256); expect(resumed.boundary.portableBytes).toBe(direct.manifest!.boundary.portableBytes);
    expect(await readFile(join(splitDirectory, 'attempts', prefix.lastAttemptId, 'ended.json'), 'utf8')).toBe(oldAttempt);
    const inspected = await inspectEndurance07(splitDirectory); expect(inspected.attempts.map(a => a.status).sort()).toEqual(['INCOMPLETE', 'PASSED']);
  });

  it('retains the prior manifest through orphan checkpoint writes and incomplete attempts', async () => {
    const path = await directory(), prefix = await runEndurance07({ directory: path, ...fixture, maxBlocks: 1 });
    expect(prefix.status, prefix.failure?.message).toBe('INCOMPLETE');
    const committed = await readFile(join(path, 'progress.json'), 'utf8'), manifest = prefix.manifest!;
    const store = new CheckpointStore(new NodeCheckpointStorage(join(path, 'checkpoints')), nodeSha256, { cacheBytes: 0, maxSegmentBytes: manifest.config.segmentBytes });
    const orphan = await Simulation.fromCheckpoint(store, manifest.boundary.slot); expect(orphan).toBeDefined();
    try { orphan!.advance(30, { interruptible: false }); await orphan!.checkpoint(store, 'orphan-write-before-manifest'); }
    finally { orphan?.dispose(); }
    await writeFile(join(path, 'progress.json.interrupted.tmp'), '{unfinished');
    const attemptId = randomUUID(); await mkdir(join(path, 'attempts', attemptId));
    await writeFile(join(path, 'attempts', attemptId, 'started.json'), JSON.stringify({ startedAt: new Date().toISOString() }));
    expect(await readFile(join(path, 'progress.json'), 'utf8')).toBe(committed);
    const unknown = (await inspectEndurance07(path)).attempts.find(a => a.attemptId === attemptId)!;
    expect(unknown.status).toBe('INCOMPLETE'); expect(unknown.stopReason).toContain('unproven');
    const resumed = await runEndurance07({ directory: path, resume: true }); expect(resumed.status, resumed.failure?.message).toBe('PASSED');
    const direct = await runEndurance07({ directory: await directory(), ...fixture });
    expect(resumed.manifest!.boundary.portableSha256).toBe(direct.manifest!.boundary.portableSha256);
    expect(await readdir(join(path, 'attempts', attemptId))).toEqual(['started.json']);
  });

  it('refuses workload/source changes without overwriting confirmed progress', async () => {
    const path = await directory(), prefix = await runEndurance07({ directory: path, ...fixture, maxBlocks: 1 });
    expect(prefix.status, prefix.failure?.message).toBe('INCOMPLETE');
    const committed = await readFile(join(path, 'progress.json'), 'utf8');
    const incompatible = await runEndurance07({ directory: path, resume: true, seed: 'another-seed' });
    expect(incompatible.status).toBe('FAILED_RUNTIME'); expect(incompatible.failure?.message).toContain('configuration mismatch');
    expect(await readFile(join(path, 'progress.json'), 'utf8')).toBe(committed);
    const changed = JSON.parse(committed) as EnduranceManifest; changed.source.runtimeSha256 = '0'.repeat(64);
    await writeFile(join(path, 'progress.json'), JSON.stringify(changed));
    const sourceChanged = await runEndurance07({ directory: path, resume: true }); expect(sourceChanged.status).toBe('FAILED_RUNTIME');
    expect(sourceChanged.failure?.message).toContain('fingerprint'); expect(await progress(path)).toEqual(changed);
  });

  it('detects complete-state checksum corruption without advancing the selected checkpoint', async () => {
    const path = await directory(), prefix = await runEndurance07({ directory: path, ...fixture, maxBlocks: 1 });
    expect(prefix.status, prefix.failure?.message).toBe('INCOMPLETE');
    const corrupted = prefix.manifest!; corrupted.boundary.portableSha256 = '0'.repeat(64);
    await writeFile(join(path, 'progress.json'), JSON.stringify(corrupted));
    const failed = await runEndurance07({ directory: path, resume: true }); expect(failed.status).toBe('FAILED_INTEGRITY');
    expect(failed.failure?.message).toContain('SHA256'); expect((await progress(path)).boundary).toEqual(corrupted.boundary);
    const adapter = new NodeCheckpointStorage(join(path, 'checkpoints')); expect(await adapter.active(corrupted.boundary.slot)).toBe(corrupted.boundary.commitId);
  });

  it('distinguishes cooperative timeout, caller cancellation and tests not run', async () => {
    expect((await inspectEndurance07(join(await directory(), 'never-started'))).status).toBe('NOT_RUN');
    const timeoutDirectory = await directory(), timeout = await runEndurance07({ directory: timeoutDirectory, ...fixture, budgetMs: 0 });
    expect(timeout.status, timeout.failure?.message).toBe('TIMED_OUT'); expect(timeout.manifest!.completedMinutes).toBe(0);
    const resume = await runEndurance07({ directory: timeoutDirectory, resume: true }); expect(resume.status, resume.failure?.message).toBe('PASSED');
    const controller = new AbortController(); controller.abort(new Error('Caller requested stop'));
    const cancelled = await runEndurance07({ directory: await directory(), ...fixture, signal: controller.signal });
    expect(cancelled.status, cancelled.failure?.message).toBe('INCOMPLETE'); expect(cancelled.stopReason).toContain('cause not inferred');
  });

  it('collects optional profiling without changing the canonical final hash', async () => {
    const direct = await runEndurance07({ directory: await directory(), ...fixture });
    const profiled = await runEndurance07({ directory: await directory(), ...fixture, profilePopulation: true });
    expect(direct.status, direct.failure?.message).toBe('PASSED'); expect(profiled.status, profiled.failure?.message).toBe('PASSED');
    expect(profiled.manifest!.boundary.portableSha256).toBe(direct.manifest!.boundary.portableSha256);
    const ended = JSON.parse(await readFile(join(profiled.directory, 'attempts', profiled.attemptId, 'ended.json'), 'utf8')) as { operationalProfile: { events: Record<string, number> }; turns: { count: number; p95Ms: number } };
    expect(ended.operationalProfile.events['world.changed']).toBeGreaterThan(0); expect(ended.turns.count).toBeGreaterThan(0); expect(ended.turns.p95Ms).toBeGreaterThan(0);
  });

  it('recovers a reused Linux PID lock while refusing a live owner', async () => {
    if (process.platform !== 'linux') return;
    const path = await directory();
    await writeFile(join(path, 'run.lock'), JSON.stringify({ pid: process.pid, bootId: 'previous-environment', startTick: '0' }));
    const recovered = await runEndurance07({ directory: path, ...fixture, maxBlocks: 0 });
    expect(recovered.status, recovered.failure?.message).toBe('INCOMPLETE');
    await writeFile(join(path, 'run.lock'), JSON.stringify({ pid: process.pid }));
    await expect(runEndurance07({ directory: path, resume: true })).rejects.toThrow('Another endurance process owns');
  });

  it('reports corrupt resume as integrity failure even when the confirmed manifest is retained', async () => {
    const path = await directory(), prefix = await runEndurance07({ directory: path, ...fixture, maxBlocks: 1 });
    expect(prefix.status, prefix.failure?.message).toBe('INCOMPLETE');
    const corrupted = prefix.manifest!; corrupted.boundary.portableSha256 = '0'.repeat(64);
    const before = JSON.stringify(corrupted); await writeFile(join(path, 'progress.json'), before);
    const supervisor = fileURLToPath(new URL('../tools/benchmark/phase07-endurance-supervisor.ts', import.meta.url));
    const loader = fileURLToPath(new URL('../node_modules/tsx/dist/loader.mjs', import.meta.url));
    await expect(execute(process.execPath, ['--import', loader, supervisor, '--directory', path, '--resume', 'true'])).rejects.toMatchObject({ code: 1 });
    const names = await readdir(join(path, 'controllers')), reportName = names.find(name => name.endsWith('.json'))!;
    const report = JSON.parse(await readFile(join(path, 'controllers', reportName), 'utf8')) as { status: string; attemptResult: { status: string }; confirmedBoundary: EnduranceManifest['boundary'] };
    expect(report.status).toBe('FAILED_INTEGRITY'); expect(report.attemptResult.status).toBe('FAILED_INTEGRITY');
    expect(report.confirmedBoundary).toEqual(corrupted.boundary); expect(await readFile(join(path, 'progress.json'), 'utf8')).toBe(before);
  });

  it('supervises a proved hard deadline without labelling an unstarted worker as an engine failure', async () => {
    const path = await directory(), supervisor = fileURLToPath(new URL('../tools/benchmark/phase07-endurance-supervisor.ts', import.meta.url));
    const loader = fileURLToPath(new URL('../node_modules/tsx/dist/loader.mjs', import.meta.url));
    await execute(process.execPath, ['--import', loader, supervisor, '--directory', path, '--population', '8', '--minutes', '120', '--hard-timeout-ms', '0', '--kill-grace-ms', '100']);
    const names = await readdir(join(path, 'controllers')), reportName = names.find(name => name.endsWith('.json'))!;
    const report = JSON.parse(await readFile(join(path, 'controllers', reportName), 'utf8')) as { status: string; deadlineFiredAt: string; fatalOomDiagnostic?: string };
    expect(report.status).toBe('TIMED_OUT'); expect(report.deadlineFiredAt).toBeTruthy(); expect(report.fatalOomDiagnostic).toBeUndefined();
    expect(['NOT_RUN', 'INCOMPLETE', 'EXTERNALLY_INTERRUPTED']).toContain((await inspectEndurance07(path)).status);
  });
});
