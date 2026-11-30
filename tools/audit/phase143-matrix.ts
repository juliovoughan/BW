import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, open, readFile, statfs } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { argumentsMap } from '../../apps/tools/src/arguments';
import { sourceProvenance } from '../benchmark/phase05-common';
import {
  acquireEnduranceDirectoryLock, type EnduranceActionSequence, type EnduranceManifest,
} from '../benchmark/phase07-endurance';
import { mutableReportOutput } from '../report/mutable-output';

const historical = 'phase06-endurance-v1';
const seeds = [historical, 'phase13-coast', 'phase13-forest', 'phase13-wetland', 'phase13-island'];
export const phase143StartTime = 420;
export const phase143DayMinutes = 1440;
const minimumFreeBytes = 384 * 1024 ** 2;
const runtimeRunner = 'tools/audit/phase14-run.ts';
type Scenario = 'pilot' | 'small' | 'restore' | 'urban';

export interface Phase143Arm {
  name: string;
  scenario: Scenario;
  population: number;
  days: number;
  seed: string;
  sequence: EnduranceActionSequence;
  clearCacheAt?: number;
  restartAfterDays?: number;
  archivalReference?: string;
  continuousReference?: string;
}

function sequence(behavioralDepth: 1 | 3 | 5, computationalDepth: 1 | 3 | 5,
  cacheMode: EnduranceActionSequence['cacheMode'] = 'enabled'): EnduranceActionSequence {
  return { behavioralDepth, computationalDepth, cacheMode };
}

const cacheModes = [
  { mode: 'c1-cold', sequence: sequence(1, 1) },
  { mode: 'c3-cold', sequence: sequence(1, 3) },
  { mode: 'c5-cold', sequence: sequence(1, 5) },
  { mode: 'c3-disabled', sequence: sequence(1, 3, 'disabled') },
  { mode: 'c3-clear', sequence: sequence(1, 3), clearCacheAt: phase143StartTime + 3 * phase143DayMinutes },
];

export const phase143Arms: readonly Phase143Arm[] = [
  { name: 'pilot-b1-c1', scenario: 'pilot', population: 20, days: 2, seed: historical, sequence: sequence(1, 1) },
  { name: 'pilot-b1-c5-off', scenario: 'pilot', population: 20, days: 2, seed: historical, sequence: sequence(1, 5, 'disabled'),
    continuousReference: 'pilot-b1-c1' },
  { name: 'pilot-b1-c3-clear', scenario: 'pilot', population: 20, days: 2, seed: historical, sequence: sequence(1, 3),
    clearCacheAt: phase143StartTime + phase143DayMinutes, restartAfterDays: 1, continuousReference: 'pilot-b1-c1' },
  ...seeds.flatMap(seed => cacheModes.map(({ mode, ...options }): Phase143Arm => ({
    name: `small-${seed}-${mode}`, scenario: 'small', population: 300, days: 6, seed,
    archivalReference: `small-${seed}-candidate`, ...options,
  }))),
  { name: 'restore-continuous-b3', scenario: 'restore', population: 300, days: 6, seed: historical, sequence: sequence(3, 3) },
  { name: 'restore-split-b3', scenario: 'restore', population: 300, days: 6, seed: historical, sequence: sequence(3, 3),
    restartAfterDays: 3, continuousReference: 'restore-continuous-b3' },
  ...([1, 3, 5] as const).map((depth): Phase143Arm => ({
    name: `urban-b${depth}`, scenario: 'urban', population: 3000, days: 7, seed: historical, sequence: sequence(depth, 3),
    ...(depth === 1 ? { archivalReference: 'urban-historical-phase06-endurance-v1-candidate' } : {}),
  })),
];

export interface Phase143Matrix {
  version: 1;
  candidate: string;
  archivalDirectory: string;
  source: Awaited<ReturnType<typeof sourceProvenance>>;
  node: string;
  nodeOptions: string;
  arms: readonly Phase143Arm[];
}

async function readJson<T>(path: string): Promise<T | undefined> {
  try { return JSON.parse(await readFile(path, 'utf8')) as T; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
}

export function assertPhase143Arm(progress: EnduranceManifest, arm: Phase143Arm, source: Phase143Matrix['source']) {
  const { config } = progress;
  assert.equal(config.workload, 'phase13');
  assert.equal(config.seed, arm.seed);
  assert.equal(config.population, arm.population);
  assert.equal(config.durationMinutes, arm.days * phase143DayMinutes);
  assert.equal(config.turnMinutes, 60);
  assert.equal(config.blockMinutes, phase143DayMinutes);
  assert.equal(config.recovery, true);
  assert.equal(config.checkpointEncoding, 'gzip-v1');
  assert.equal(progress.startTime, phase143StartTime);
  assert.deepEqual(config.actionSequence, arm.sequence);
  assert.deepEqual(progress.source, source, 'Arm runtime provenance differs from the pinned matrix candidate');
}

async function controller() {
  const args = argumentsMap();
  const directory = args.get('directory'), checkout = args.get('candidate'), archivalDirectory = args.get('baseline');
  assert(directory && checkout && archivalDirectory,
    'Use --directory NEW_RUNS --candidate CHECKOUT --baseline PHASE142_MATRIX [--scenario all|pilot|small|restore|urban] [--arm NAME]');
  const root = resolve(directory), candidate = resolve(checkout);
  const source = await sourceProvenance(candidate);
  assert(source.commit && source.runtimeDirty === false, 'Pin a clean git runtime before launching a 14.3 matrix');
  const matrixPath = await mutableReportOutput(join(root, 'matrix-config.json'));
  const matrix: Phase143Matrix = {
    version: 1, candidate, archivalDirectory: resolve(archivalDirectory), source, node: process.version,
    nodeOptions: process.env.NODE_OPTIONS ?? '--max-old-space-size=5120', arms: phase143Arms,
  };
  const scenario = args.get('scenario') ?? 'all', armName = args.get('arm');
  const arms = matrix.arms.filter(arm => (scenario === 'all' ? arm.scenario !== 'pilot' : arm.scenario === scenario)
    && (!armName || arm.name === armName));
  assert(arms.length, 'No arms match the scenario and arm selection');
  if (args.get('plan') === 'true') { console.log(JSON.stringify({ ...matrix, selectedArms: arms }, null, 2)); return; }
  await mkdir(root, { recursive: true });
  const unlock = await acquireEnduranceDirectoryLock(root);
  let activeChild: ReturnType<typeof spawn> | undefined;
  let stopped = false;
  const stop = (signal: NodeJS.Signals) => { stopped = true; activeChild?.kill(signal); };
  const onInt = () => stop('SIGINT'), onTerm = () => stop('SIGTERM');
  process.on('SIGINT', onInt);
  process.on('SIGTERM', onTerm);
  try {
    const previous = await readJson<Phase143Matrix>(matrixPath);
    if (previous) assert.deepEqual(previous, matrix, 'Matrix envelope changed; preserve this directory and choose a new one');
    else {
      const file = await open(matrixPath, 'wx');
      try { await file.writeFile(JSON.stringify(matrix, null, 2) + '\n'); await file.sync(); }
      finally { await file.close(); }
    }
    const failures: { arm: string; detail: string }[] = [];
    for (const arm of arms) {
      if (stopped) break;
      try {
        const target = join(root, arm.name), manifestPath = join(target, 'progress.json');
        let progress = await readJson<EnduranceManifest>(manifestPath);
        if (progress) assertPhase143Arm(progress, arm, source);
        while (!stopped && progress?.status !== 'PASSED') {
          if (progress) assert(['INCOMPLETE', 'TIMED_OUT', 'EXTERNALLY_INTERRUPTED'].includes(progress.status),
            `Previous attempt ended ${progress.status}; inspect its receipt before intervening`);
          else assert(!await readJson(join(target, 'diagnostics-config.json')),
            'Orphan diagnostics without a confirmed checkpoint; preserve the attempt and restart elsewhere');
          const disk = await statfs(root);
          assert(disk.bavail * disk.bsize >= minimumFreeBytes, 'Persistent storage below the checkpoint reserve');
          const split = arm.restartAfterDays !== undefined && (progress?.completedDays ?? 0) < arm.restartAfterDays
            ? arm.restartAfterDays - Math.floor(progress?.completedDays ?? 0) : undefined;
          const options = progress ? ['--resume'] : [
            '--workload', 'phase13', '--population', String(arm.population), '--days', String(arm.days), '--seed', arm.seed,
            '--compact', 'true', '--behavioral-depth', String(arm.sequence.behavioralDepth),
            '--computational-depth', String(arm.sequence.computationalDepth), '--sequence-cache', arm.sequence.cacheMode,
            ...(arm.clearCacheAt === undefined ? [] : ['--clear-cache-at', String(arm.clearCacheAt)]),
          ];
          if (split !== undefined) options.push('--max-blocks', String(split));
          const command = ['--import', 'tsx', runtimeRunner, '--directory', target, ...options];
          const identity = { arm: arm.name, cwd: candidate, node: process.version, nodeOptions: matrix.nodeOptions,
            at: new Date().toISOString(), command: [process.execPath, ...command] };
          console.log(JSON.stringify(identity));
          const log = await open(join(root, `${arm.name}.log`), 'a');
          try {
            await log.write(JSON.stringify(identity) + '\n');
            const child = spawn(process.execPath, command, {
              cwd: candidate, env: { ...process.env, NODE_OPTIONS: matrix.nodeOptions }, stdio: ['ignore', log.fd, log.fd],
            });
            activeChild = child;
            const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((complete, reject) => {
              child.once('error', reject);
              child.once('close', (code, signal) => complete({ code, signal }));
            });
            await log.write(JSON.stringify({ ...exit, at: new Date().toISOString() }) + '\n');
            if (stopped) break;
            assert.equal(exit.code, 0, `See ${arm.name}.log for exit ${exit.code ?? exit.signal}`);
          } finally {
            activeChild = undefined;
            await log.close();
          }
          progress = await readJson<EnduranceManifest>(manifestPath);
          assert(progress, 'No checkpoint was confirmed');
          assertPhase143Arm(progress, arm, source);
          if (progress.status !== 'PASSED') {
            assert(split !== undefined && progress.status === 'INCOMPLETE' && progress.completedDays === arm.restartAfterDays,
              'Arm stopped before its requested boundary; preserve the checkpoint and rerun the controller to resume');
          }
        }
        if (stopped) break;
        assert(progress && progress.status === 'PASSED' && progress.boundary.time === progress.targetTime);
        console.log(JSON.stringify({ arm: arm.name, status: progress.status, completedDays: progress.completedDays,
          sha256: progress.boundary.portableSha256, bytes: progress.boundary.portableBytes }));
      } catch (error) {
        failures.push({ arm: arm.name, detail: String(error) });
        console.error(JSON.stringify(failures.at(-1)));
      }
    }
    if (stopped || failures.length) process.exitCode = 1;
  } finally {
    process.off('SIGINT', onInt);
    process.off('SIGTERM', onTerm);
    await unlock();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await controller();
