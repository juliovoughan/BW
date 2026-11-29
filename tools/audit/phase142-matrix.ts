import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, open, readFile, statfs } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { argumentsMap } from '../../apps/tools/src/arguments';
import type { EnduranceManifest } from '../benchmark/phase07-endurance';
import matrix from '../../artifacts/phases/phase-14/14.2-stabilization/matrix.json' with { type: 'json' };

const args = argumentsMap();
const root = args.get('directory'), control = args.get('control'), candidate = args.get('candidate');
assert(root && control && candidate, 'Use --directory PATH --control CHECKOUT --candidate CHECKOUT [--scenario small|urban-historical|urban-second]');
const roots = { control: resolve(control), candidate: resolve(candidate) };
const revisions = {
  control: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: roots.control, encoding: 'utf8' }).trim(),
  candidate: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: roots.candidate, encoding: 'utf8' }).trim(),
};
const output = resolve(root), scenarioId = args.get('scenario');
const cases = matrix.scenarios.filter(entry => !scenarioId || entry.id === scenarioId);
assert(cases.length, 'Unknown matrix scenario');
await mkdir(output, { recursive: true });

const runner = 'tools/audit/phase14-run.ts';
const nodeOptions = process.env.NODE_OPTIONS ?? '--max-old-space-size=5120';
const minimumFreeBytes = 384 * 1024 ** 2;

async function manifest(directory: string): Promise<EnduranceManifest | undefined> {
  try {
    return JSON.parse(await readFile(join(directory, 'progress.json'), 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}

async function invoke(cwd: string, name: string, options: string[]) {
  const disk = await statfs(output);
  assert(disk.bavail * disk.bsize >= minimumFreeBytes, 'Insufficient persistent storage to admit the next matrix block');
  const log = await open(join(output, `${name}.log`), 'a');
  const command = ['--import', 'tsx', runner, ...options];
  const identity = { name, cwd, node: process.version, nodeOptions, command: [process.execPath, ...command], at: new Date().toISOString() };
  console.log(JSON.stringify(identity));
  try {
    await log.write(JSON.stringify(identity) + '\n');
    const child = spawn(process.execPath, command, { cwd, env: { ...process.env, NODE_OPTIONS: nodeOptions }, stdio: ['ignore', log.fd, log.fd] });
    const exit = await new Promise<{ code: number | null; signal: string | null }>((settle, reject) => {
      child.on('error', reject);
      child.on('exit', (code, signal) => settle({ code, signal }));
    });
    await log.write(JSON.stringify({ ...exit, at: new Date().toISOString() }) + '\n');
    assert.equal(exit.code, 0, `Check ${name}.log for exit ${exit.code ?? exit.signal}`);
  } finally {
    await log.close();
  }
}

const failures: { name: string; message: string }[] = [];
for (const scenario of cases) {
  for (const [index, seed] of scenario.seeds.entries()) {
    const order = index % 2 === 0 ? ['control', 'candidate'] as const : ['candidate', 'control'] as const;
    for (const arm of order) {
      const name = `${scenario.id}-${seed}-${arm}`;
      const directory = join(output, name);
      const initial = ['--directory', directory];
      try {
        const confirm = (progress: EnduranceManifest) => {
          assert.equal(progress.config.workload, matrix.workload);
          assert.equal(progress.config.population, scenario.population);
          assert.equal(progress.config.seed, seed);
          assert.equal(progress.config.durationMinutes, scenario.days * matrix.blockMinutes);
          assert.equal(progress.startTime, matrix.startMinute);
          assert.equal(progress.config.turnMinutes, matrix.turnMinutes);
          assert.equal(progress.config.blockMinutes, matrix.blockMinutes);
          assert.equal(progress.config.recovery, matrix.recoveryEnabled);
          assert.equal(progress.config.checkpointEncoding, 'gzip-v1');
          assert.equal(progress.source.commit, revisions[arm], 'Run belongs to a different pinned checkout');
          assert.equal(progress.source.runtimeDirty, false, 'Run began with local runtime modifications');
          if (arm === 'control') assert.equal(progress.source.runtimeSha256, matrix.referenceRuntimeSha256);
        };
        let progress = await manifest(directory);
        if (progress) confirm(progress);
        if (!progress) {
          await invoke(roots[arm], name, [...initial, '--workload', matrix.workload, '--population', String(scenario.population),
            '--days', String(scenario.days), '--seed', seed, '--sample-size', String(matrix.sampleSize), '--compact', 'true',
            ...('interimDay' in scenario ? ['--max-blocks', String(scenario.interimDay)] : [])]);
          progress = await manifest(directory);
          assert(progress, `No checkpoint confirmed for ${name}`);
          confirm(progress);
        }
        if (['INCOMPLETE', 'TIMED_OUT', 'EXTERNALLY_INTERRUPTED'].includes(progress.status)) {
          await invoke(roots[arm], name, [...initial, '--resume']);
          progress = await manifest(directory);
          assert(progress, `Confirmed progress went missing for ${name}`);
          confirm(progress);
        }
        assert.equal(progress.status, 'PASSED');
        assert.equal(progress.boundary.time, progress.targetTime);
        console.log(JSON.stringify({ name, status: progress.status, completedDays: progress.completedDays, sha256: progress.boundary.portableSha256 }));
      } catch (error) {
        failures.push({ name, message: String(error) });
        console.error(JSON.stringify(failures.at(-1)));
      }
    }
  }
}
if (failures.length) process.exitCode = 1;
