/** Short fixed 15.9 workload; never starts the separate 3000 × 60 verification. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { availableParallelism, cpus, release, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { argumentsMap } from '../../apps/tools/src/arguments';
import { sourceProvenance } from './phase05-common';
import { plan, summarize, validate, type Arm, type Row } from './phase160-protocol';
import type { Sample } from './phase160-sample';

const args = argumentsMap();
assert.ok([...args.keys()].every(k => ['candidate', 'check'].includes(k)));
assert.ok(!args.has('check') || args.get('check') === 'true');
const check = args.has('check'), paired = args.has('candidate');
assert.notEqual(args.get('candidate'), 'true', '--candidate requires a checkout path');
const roots = { reference: process.cwd(), candidate: resolve(args.get('candidate') ?? '.') };
const workerFlags = ['--expose-gc', '--max-old-space-size=6400', '--import', 'tsx'];
const files = [
  'package.json', 'package-lock.json', 'tsconfig.json', 'apps/tools/src/arguments.ts',
  'tools/benchmark/phase160.ts', 'tools/benchmark/phase160-sample.ts', 'tools/benchmark/phase160-protocol.ts',
  'tools/benchmark/phase05-common.ts', 'tools/audit/phase159-scenario.ts',
  'tools/storage/node.ts', 'tools/storage/gzip-checkpoint.ts',
  'artifacts/phases/phase-15/15.9-integration/smoke-evidence.json',
  'artifacts/phases/phase-16/16.0-baseline/controls.json',
];
async function identify(arm: Arm) {
  const cwd = roots[arm], source = await sourceProvenance(cwd);
  assert.ok(source.commit && source.runtimeDirty === false, 'Requires a clean, committed runtime');
  const git = (...argv: string[]) => execFileSync('git', argv, { cwd, encoding: 'utf8' }).trim();
  assert.equal(git('status', '--porcelain', '--untracked-files=all', '--', ...files), '', 'Dirty benchmark inputs');
  const hash = createHash('sha256');
  for (const name of files) hash.update(name).update('\0').update(await readFile(join(cwd, name))).update('\0');
  return { ...source, packagesTree: git('rev-parse', 'HEAD:packages'), harnessSha256: hash.digest('hex') };
}
const reference = await identify('reference');
const candidate = paired ? await identify('candidate') : undefined;
if (candidate) assert.equal(candidate.harnessSha256, reference.harnessSha256, 'Use identical 16.0 tooling on both arms');

const limit = (file: string) => readFile('/sys/fs/cgroup/' + file, 'utf8').then(s => s.trim(), () => null);
const startedAt = new Date().toISOString();
const environment = {
  node: process.version, v8: process.versions.v8, platform: process.platform, release: release(), arch: process.arch,
  model: cpus()[0]?.model, availableParallelism: availableParallelism(), totalMemoryBytes: totalmem(),
  cpuQuota: await limit('cpu.max'), memoryLimit: await limit('memory.max'), workerFlags,
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, externalLoad: 'uncontrolled; use an otherwise idle host',
};
const config = {
  scenario: 'phase159', workload: 'phase13', seed: 'phase151-households', population: 300, hours: check ? 3 : 72,
  features: ['spaces', 'households', 'lifeCycle', 'organizations', 'services', 'care', 'machineWear', 'beliefRevision', 'water'],
  checkpoint: { backend: 'gzip-1', cacheBytes: 0, maxSegmentBytes: 524288 },
  repetitions: check ? 0 : 4, excludedRunsPerArm: 1, freshProcess: true, warmupHoursInEachWorker: 1,
  metricScope: 'Forward scenario step only, including hourly assertions; no inspect, digest, storage or replays. Peak RSS covers whole worker.',
};
const rows: Row[] = [];
const output = 'artifacts/runs/phase160-' + randomUUID() + '.json';
await mkdir('artifacts/runs', { recursive: true });
for (const { arm, repeat } of plan(paired, check)) {
  console.error(arm, check ? 'check' : repeat === 0 ? 'warmup' : 'repeat ' + repeat);
  const raw = execFileSync(process.execPath, [...workerFlags, 'tools/benchmark/phase160-sample.ts', check ? 'check' : 'measure'], {
    cwd: roots[arm], encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, NODE_OPTIONS: '', UV_THREADPOOL_SIZE: '4' },
  });
  const sample: Sample = JSON.parse(raw);
  validate(sample, check, rows[0]?.sample);
  assert.deepEqual(await identify(arm), arm === 'reference' ? reference : candidate, 'Source changed during sampling');
  rows.push({ arm, repeat, sample });
}
const status = check ? 'INSTRUMENTATION_ONLY' : 'MEASURED';
const summary = check ? null : summarize(rows, paired);
await writeFile(output, JSON.stringify({
  schema: 'blackwater.phase160.v1', status, startedAt, endedAt: new Date().toISOString(),
  environment, config, reference, candidate, summary, rows,
}, null, 2) + '\n', { flag: 'wx', flush: true });
console.log(JSON.stringify({ status, output, summary, final: rows[0]!.sample.proofs.at(-1) }));
