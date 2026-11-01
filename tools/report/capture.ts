import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { access, copyFile, mkdir, writeFile } from 'node:fs/promises';
import { arch, cpus, platform, release, totalmem } from 'node:os';
import { join } from 'node:path';

// Capture real sequential executions; registration/immutability remains a separate explicit step.
const phase = process.argv[2] ?? '03';
if (!/^\d{2}$/.test(phase) || Number(phase) < 3) throw new Error('Use a phase number from 03 onwards.');
const directory = join('artifacts/phases', `phase-${phase}`);
await mkdir(directory, { recursive: true });
try { await access(join(directory, 'manifest.json')); throw new Error('This phase is already archived. Use a new phase.'); }
catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
const commands: { command: string; exitCode: number; startedAt: string; endedAt: string; durationMs: number; stdoutFile: string; stderrFile: string }[] = [];
const checks = createWriteStream(join(directory, 'checks.log'));
await writeFile(join(directory, 'environment.json'), JSON.stringify({ at: new Date().toISOString(), node: process.version, platform: platform(), release: release(), arch: arch(), cpu: cpus()[0]?.model, logicalCpus: cpus().length, totalMemoryGiB: totalmem() / 1024 ** 3, note: 'Visible container resources; quotas may be smaller. Browser mobile tests use emulation, not Android hardware.' }, null, 2) + '\n');

async function run(name: string, args: string[], check = false): Promise<void> {
  const command = ['npm', ...args].join(' '), startedAt = new Date().toISOString(), start = performance.now();
  const stdoutFile = `${name}.stdout.log`, stderrFile = `${name}.stderr.log`;
  const stdout = createWriteStream(join(directory, stdoutFile)), stderr = createWriteStream(join(directory, stderrFile));
  console.log(`Executing ${command}`);
  const child = spawn('npm', args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' } });
  child.stdout.on('data', (data: Buffer) => { stdout.write(data); process.stdout.write(data); if (check) checks.write(data); });
  child.stderr.on('data', (data: Buffer) => { stderr.write(data); process.stderr.write(data); if (check) checks.write(data); });
  const code = await new Promise<number>((resolve, reject) => { child.on('error', reject); child.on('close', code => resolve(code ?? 1)); });
  await Promise.all([new Promise<void>(resolve => stdout.end(resolve)), new Promise<void>(resolve => stderr.end(resolve))]);
  commands.push({ command, startedAt, endedAt: new Date().toISOString(), durationMs: performance.now() - start, exitCode: code, stdoutFile, stderrFile });
  await writeFile(join(directory, 'commands.json'), JSON.stringify({ recordedAt: new Date().toISOString(), commands }, null, 2) + '\n');
  if (code !== 0) throw new Error(`Command failed (${code}): ${command}`);
}
try {
  await run('typecheck', ['run', 'typecheck'], true);
  await run('vitest', ['test', '--', '--reporter=default', '--reporter=json', `--outputFile=${join(directory, 'vitest.json')}`], true);
  await run('content', ['run', 'validate:content'], true);
  await run('build', ['run', 'build'], true);
  for (const [script, report] of [
    ['test:browser', 'browser-checks.json'], ['test:life-browser', 'life-browser-checks.json'], ['test:development-browser', 'development-browser-checks.json'],
  ] as const) {
    await run(script.replaceAll(':', '-'), ['run', script]);
    await copyFile(join('artifacts', report), join(directory, report));
  }
  await run('benchmark', ['run', 'benchmark', '--', '--minutes', '1440', '--step', '60', '--populations', '100,300,1000,3000,10000']);
  await copyFile('artifacts/benchmarks.json', join(directory, 'benchmarks.json'));
  await run('endurance', ['run', 'test:endurance', '--', '--population', '300', '--days', '8']);
  await copyFile('artifacts/endurance.json', join(directory, 'endurance.json'));
  console.log(`Verification completed. Reports: ${directory}. Commit the implementation before registering this phase.`);
} finally { await new Promise<void>(resolve => checks.end(resolve)); }
