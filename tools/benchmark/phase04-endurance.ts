import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';

const args = argumentsMap(), population = integerArgument(args, 'population', 300), days = integerArgument(args, 'days', 90);
const output = args.get('output') ?? `artifacts/phases/phase-04/endurance-${population}-${days}d.json`;
await mkdir(dirname(output), { recursive: true });
const started = performance.now(), executions = [];
const reports: { normalizedSha256: string; final: unknown; compaction?: unknown; samples: unknown[]; assertions: string[]; maxRssMiB: number }[] = [];
for (const mode of ['continuous', 'checkpointed']) {
  const destination = output.replace(/\.json$/, `.${mode}.json`), startedAt = new Date().toISOString(), runAt = performance.now();
  const command = ['--import', fileURLToPath(new URL('../../node_modules/tsx/dist/loader.mjs', import.meta.url)), fileURLToPath(new URL('./phase04-endurance-worker.ts', import.meta.url)), ...process.argv.slice(2), '--mode', mode, '--output', destination];
  const child = spawn(process.execPath, command, { stdio: 'inherit' });
  const code = await new Promise<number>((resolve, reject) => { child.on('error', reject); child.on('close', exitCode => resolve(exitCode ?? 1)); });
  executions.push({ mode, command: [process.execPath, ...command], startedAt, endedAt: new Date().toISOString(), durationMs: performance.now() - runAt, exitCode: code, report: destination });
  await writeFile(output.replace(/\.json$/, '.executions.json'), JSON.stringify({ executions }, null, 2) + '\n');
  if (code) throw new Error(`Endurance ${mode} failed with exit ${code}. Partial evidence was retained.`);
  reports.push(JSON.parse(await readFile(destination, 'utf8')) as typeof reports[number]);
}
assert.equal(reports[0]!.normalizedSha256, reports[1]!.normalizedSha256, 'Complete normalized future states diverged.');
const report = {
  at: new Date().toISOString(), command: ['tsx tools/benchmark/phase04-endurance.ts', ...process.argv.slice(2)].join(' '), population, days,
  workload: 'phase04-expanded-v1', seed: args.get('seed') ?? 'phase04-endurance-v1', splitDays: integerArgument(args, 'split-days', Math.max(1, Math.floor(days / 2))),
  totalVerificationMs: performance.now() - started, normalizedContinuousSha256: reports[0]!.normalizedSha256, normalizedResumedSha256: reports[1]!.normalizedSha256,
  final: reports[0]!.final, compaction: reports[1]!.compaction, maxRssMiB: Math.max(...reports.map(r => r.maxRssMiB)), samples: reports.flatMap(r => r.samples), executions,
  assertions: [...reports[0]!.assertions, 'Independent continuous and compacted-checkpoint processes produce identical complete normalized saves'],
  limitations: ['Each mode runs in its own process; no previous simulation is retained during the replay.', 'Hashing streams the exact normalized JSON; it does not omit world data or duplicate entire world snapshots.', 'Normalization changes receipt encoding/order only. No Android hardware or rendering is measured.'],
};
await writeFile(output, JSON.stringify(report, null, 2) + '\n'); console.log(JSON.stringify({ population, days, totalVerificationMs: report.totalVerificationMs, hash: report.normalizedContinuousSha256, final: report.final }, null, 2));
