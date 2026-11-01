import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { sourceProvenance } from './phase05-common';

const args = argumentsMap(), population = integerArgument(args, 'population', 300), days = integerArgument(args, 'days', 90), workload = args.get('workload') ?? 'phase05';
const output = args.get('output') ?? `artifacts/phase05-endurance-${population}-${days}d.json`, checkpointFormat = args.get('checkpoint-format') ?? 'segmented';
const checkpoint = args.get('checkpoint') ?? join(tmpdir(), `blackwater-phase05-${createHash('sha256').update(resolve(output)).digest('hex').slice(0, 16)}${checkpointFormat === 'segmented' ? '.checkpoint-store' : '.checkpoint.save.json'}`);
await mkdir(dirname(output), { recursive: true });
const started = performance.now(), executions = [], reports: Record<string, unknown>[] = [];
const source = await sourceProvenance();
for (const mode of ['continuous', 'prefix', 'resumed']) {
  const destination = output.replace(/\.json$/, `.${mode}.json`), startedAt = new Date().toISOString(), runAt = performance.now();
  const command = ['--import', fileURLToPath(new URL('../../node_modules/tsx/dist/loader.mjs', import.meta.url)), fileURLToPath(new URL('./phase05-endurance-worker.ts', import.meta.url)), ...process.argv.slice(2), '--mode', mode, '--workload', workload, '--checkpoint-format', checkpointFormat, '--checkpoint', checkpoint, '--output', destination];
  if (mode === 'resumed') command.push('--initial-totals', JSON.stringify(reports[1]!.initialTotals));
  const child = spawn(process.execPath, command, { stdio: 'inherit' });
  const code = await new Promise<number>((resolve, reject) => { child.on('error', reject); child.on('close', exitCode => resolve(exitCode ?? 1)); });
  executions.push({ mode, command: [process.execPath, ...command], startedAt, endedAt: new Date().toISOString(), durationMs: performance.now() - runAt, exitCode: code, report: destination });
  await writeFile(output.replace(/\.json$/, '.executions.json'), JSON.stringify({ executions }, null, 2) + '\n');
  if (code) throw new Error(`Endurance ${mode} failed with exit ${code}; partial reports and last valid checkpoint retained.`);
  const report = JSON.parse(await readFile(destination, 'utf8')) as Record<string, unknown>;
  assert.equal((report.source as {runtimeSha256:string}).runtimeSha256, source.runtimeSha256, 'Runtime source changed between isolated endurance workers.');
  reports.push(report);
}
assert.equal(reports[0]!.normalizedSha256, reports[2]!.normalizedSha256, 'Continuous and checkpoint/replay complete states diverged.');
const report = { at: new Date().toISOString(), source, command: ['tsx tools/benchmark/phase05-endurance.ts', ...process.argv.slice(2)].join(' '), population, days, workload, checkpointFormat, checkpoint, seed: args.get('seed') ?? 'phase05-endurance-v1',
  splitDays: integerArgument(args, 'split-days', Math.max(1, Math.floor(days / 2))), totalVerificationMs: performance.now() - started,
  normalizedContinuousSha256: reports[0]!.normalizedSha256, normalizedResumedSha256: reports[2]!.normalizedSha256, final: reports[0]!.final, checkpointWrite: reports[1]!.checkpointWrite,
  processPeakRssBytes: Math.max(...reports.map(r => (r.memoryPeak as { processMaxRssBytes: number }).processMaxRssBytes)), executions,
  samples: reports.flatMap(r => r.samples as unknown[]), workerStages: reports.map(r => ({ mode: r.mode, stages: r.stages, memoryPeak: r.memoryPeak, gc: r.gc })),
  assertions: [...reports[0]!.assertions as string[], 'Complete normalized continuous and resumed world/RNG/scheduler states are identical'],
  limitations: ['Continuous, checkpoint-prefix and resumed workers execute in separate processes with no deliberately retained original world.', 'The one-day case restores after its final day; future post-load continuity is covered by multi-day cases.', 'No GC or larger Node heap is forced. Histories are never discarded to pass verification.', 'Segmented persistence avoids a whole save string and extra ownership clone, but reconstructs the complete operational world; no selective simulation claim.'] };
await writeFile(output, JSON.stringify(report, null, 2) + '\n'); console.log(JSON.stringify({ population, days, workload, normalizedSha256: report.normalizedContinuousSha256, final: report.final }, null, 2));
