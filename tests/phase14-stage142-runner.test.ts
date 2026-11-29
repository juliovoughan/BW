import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { confirmedPhase14Evidence } from '../tools/audit/phase14-read';
import { runPhase14 } from '../tools/audit/phase14-run';

it('reads confirmed compressed telemetry across resumes and keeps the same portable save as plain unobserved execution', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'bw142-runner-'));
  try {
    const config = { population: 8, seed: 'phase142-runner-test', durationMinutes: 180, blockMinutes: 60, sampleSize: 8 };
    const compact = join(directory, 'compact');
    const first = await runPhase14({ ...config, directory: compact, compact: true, maxBlocks: 1 });
    expect(first.status, first.failure?.message).toBe('INCOMPLETE');
    const resume = await runPhase14({ directory: compact, resume: true });
    expect(resume.status, resume.failure?.message).toBe('PASSED');
    const plain = await runPhase14({ ...config, directory: join(directory, 'plain'), observe: false });
    expect(plain.status, plain.failure?.message).toBe('PASSED');
    expect(resume.manifest?.boundary).toMatchObject({
      commitId: plain.manifest!.boundary.commitId,
      portableSha256: plain.manifest!.boundary.portableSha256,
      portableBytes: plain.manifest!.boundary.portableBytes,
    });
    const observed = await confirmedPhase14Evidence(compact);
    const hours: { at: number; phase142?: { markets?: unknown[] } }[] = [];
    for await (const row of observed.rows<typeof hours[number]>('hourly')) hours.push(row);
    const initial = resume.manifest!.startTime;
    expect(hours.map(row => row.at)).toEqual([initial, initial + 60, initial + 120, initial + 180]);
    for (const row of hours) expect(row.phase142?.markets).toBeInstanceOf(Array);
    const active = join(compact, 'checkpoints', 'slots', `${resume.manifest!.boundary.slot}.active`);
    const before = await readFile(active, 'utf8');
    expect(before.trim()).toBe(resume.manifest!.boundary.commitId);
    const logs = join(compact, 'diagnostics', first.attemptId);
    expect(await readdir(logs)).toContain('hourly.jsonl.gz');
    const manifestPath = join(compact, 'checkpoints', 'manifests', before.trim());
    await writeFile(manifestPath, Buffer.from([0x1f, 0x8b]));
    const bad = await runPhase14({ directory: compact, resume: true });
    expect(bad.status).toBe('FAILED_INTEGRITY');
    expect(await readFile(active, 'utf8')).toBe(before);
    expect(bad.manifest?.boundary).toEqual(resume.manifest?.boundary);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
