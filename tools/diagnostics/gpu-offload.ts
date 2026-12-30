/**
 * Offload controller diagnostic, opt-in: node --import tsx tools/diagnostics/gpu-offload.ts --synthetic | --kernel
 *
 * --synthetic  The real policy against a fake backend with SIMULATED costs. No GPU, no compiler, no real timing: it shows
 *              which placement follows from given costs, not how fast anything is.
 * --kernel     Short benchmark of the real box-count kernel: transient-full, pooled-full and pooled-delta uploads.
 *              Needs --confirm-idle true, 4 GiB of free memory and no running Skyrim. [--reps R] (default 15, at most 50)
 *
 * No flag is a usage error and touches nothing. Every kernel answer is checked; a mismatch or a missing backend exits 1.
 */
import { execFileSync } from 'node:child_process';
import { freemem } from 'node:os';
import { join } from 'node:path';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { OFFLOAD_MODES, type AdapterCapabilities, type OffloadMode, type OffloadRequest, type TransferStrategy } from '../../packages/simulation/src/offload/contract';
import { acceleratable, conservativeBoxCounts, exactBoxCounts } from '../../packages/simulation/src/population/proximity-accelerator';
import { boxCountSession, readBoxAdapter, type BoxCountRun } from '../offload/box-session';
import { startGpuBoxCountBridge } from './gpu-boxcount';

const args = argumentsMap();
const mode = args.has('kernel') ? 'kernel' : args.has('synthetic') ? 'synthetic' : null;
if (!mode || (args.has('kernel') && args.has('synthetic'))) throw new Error('Expected exactly one of --synthetic or --kernel.');
for (const name of args.keys()) if (!['kernel', 'synthetic', 'confirm-idle', 'reps'].includes(name)) throw new Error(`Unknown option --${name}.`);

const report = (value: unknown, failed: boolean) => { console.log(JSON.stringify(value, null, 1)); if (failed) process.exitCode = 1; };

// ---- synthetic -------------------------------------------------------------------------------------------------------

interface Scenario {
  name: string; cpuMs(work: number): number; gpuMs(work: number): number;
  advisory?: boolean; renderer?: boolean; unknownMemory?: boolean; failAt?: number;
  /** Modes in which no GPU call may happen. cpu-only never may. */
  forbidden?: readonly OffloadMode[];
}
const scenarios: Scenario[] = [
  { name: 'gpu-cheaper', cpuMs: work => work / 1000, gpuMs: work => 1 + work / 10_000 },
  { name: 'cpu-cheaper', cpuMs: work => work / 4000, gpuMs: work => 3 + work / 2000 },
  { name: 'cpu-work-too-small', cpuMs: work => work / 1e6, gpuMs: () => 0.001, forbidden: OFFLOAD_MODES },
  { name: 'advisory', cpuMs: work => work / 1000, gpuMs: () => 0.1, advisory: true, forbidden: OFFLOAD_MODES },
  { name: 'renderer-active', cpuMs: work => work / 1000, gpuMs: work => 1 + work / 10_000, renderer: true, forbidden: ['essential'] },
  { name: 'memory-unknown', cpuMs: work => work / 1000, gpuMs: () => 0.1, unknownMemory: true, forbidden: OFFLOAD_MODES },
  { name: 'device-lost', cpuMs: work => work / 1000, gpuMs: work => 1 + work / 10_000, failAt: 40 },
];
const MiB = 2 ** 20, GiB = 2 ** 30;
const fakeAdapter: AdapterCapabilities = { api: 'synthetic', adapterKey: 'synthetic', adapterClass: 'discrete', vendorId: null, sharedMemory: false,
  maxBufferBytes: 128 * MiB, completion: true, doubles: false, strategies: ['pooled-full'], operations: ['synthetic/1'] };

async function synthetic(): Promise<void> {
  const { createOffloadPolicy } = await import('../../packages/simulation/src/offload/policy');
  const startupMs = 1500, calls = 3000, problems: string[] = [], rows: unknown[] = [];
  for (const scenario of scenarios) for (const offloadMode of OFFLOAD_MODES) {
    const policy = createOffloadPolicy({ mode: offloadMode, presetMemoryBytes: GiB, startupEstimateMs: startupMs });
    let simulatedMs = 0, cpuOnlyMs = 0, gpuCalls = 0, failed = false;
    for (let i = 0; i < calls; i++) {
      const work = [2000, 4000, 8000][i % 3]!, cpuMs = scenario.cpuMs(work);
      const request: OffloadRequest = { operation: { id: 'synthetic/1', authority: scenario.advisory ? 'advisory' : 'verified' }, work,
        uploadBytes: 8 * work, readbackBytes: 4 * work, deviceBytes: 16 * work, dirtyBytes: null };
      cpuOnlyMs += cpuMs;
      if (policy.shouldStart()) { policy.attach(fakeAdapter, startupMs); simulatedMs += startupMs; }
      policy.observe({ deviceBudgetBytes: scenario.unknownMemory ? null : 6 * GiB, deviceUsageBytes: 64 * MiB, hostAvailableBytes: 8 * GiB, rendererActive: !!scenario.renderer });
      const decision = policy.decide(request);
      if (decision.path === 'gpu') {
        const gpuMs = scenario.gpuMs(work);
        if (failed) problems.push(`${scenario.name}/${offloadMode}: GPU used after it failed`);
        gpuCalls++; simulatedMs += gpuMs;
        if (gpuCalls !== scenario.failAt) { policy.observeGpu(decision, { totalMs: gpuMs, verifyMs: 0 }); continue; }
        failed = true;
        policy.failGpu(decision, 'device-lost', gpuMs);
        simulatedMs += cpuMs; // the same request again, on the CPU
      } else { policy.observeCpu(request, cpuMs); simulatedMs += cpuMs; }
    }
    if (gpuCalls && (offloadMode === 'cpu-only' || scenario.forbidden?.includes(offloadMode))) problems.push(`${scenario.name}/${offloadMode}: ${gpuCalls} GPU calls where none is allowed`);
    rows.push({ scenario: scenario.name, mode: offloadMode, calls, gpuCalls, simulatedMs, cpuOnlyMs, policy: policy.snapshot() });
  }
  report({ mode, evidence: 'simulated', status: problems.length ? 'failed' : 'passed', problems: problems.slice(0, 20), rows,
    note: 'All costs are invented inputs. Nothing here measures a GPU or the game.' }, problems.length > 0);
}

// ---- kernel ----------------------------------------------------------------------------------------------------------

/** Why the real GPU must not be used now, or null. Checked before anything is compiled or started. */
function refusal(): string | null {
  if (args.get('confirm-idle') !== 'true') return 'needs --confirm-idle true: no game or other GPU work may be running';
  if (process.platform !== 'win32') return 'not-windows';
  if (freemem() < 4 * GiB) return 'less than 4 GiB of free memory';
  let list: string;
  try {
    list = execFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tasklist.exe'), ['/fo', 'csv', '/nh'],
      { encoding: 'utf8', timeout: 20_000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch { return 'the process list could not be read'; }
  const names = [...list.matchAll(/^"([^"]+)"/gm)].map(match => match[1]!.toLowerCase());
  if (!names.length) return 'the process list could not be read';
  const game = names.find(name => ['skyrimse.exe', 'skyrimvr.exe', 'tesv.exe'].includes(name));
  return game ? `${game} is running` : null;
}

const median = (values: number[]) => values.length ? [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]! : null;
const time = <T>(run: () => T): [T, number] => { const at = performance.now(); const value = run(); return [value, performance.now() - at]; };
function lcg(seed: number) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); }

const variants: { strategy: TransferStrategy; dirty: number }[] = [
  { strategy: 'transient-full', dirty: 0.1 }, { strategy: 'pooled-full', dirty: 0.1 }, { strategy: 'pooled-delta', dirty: 0.01 }, { strategy: 'pooled-delta', dirty: 0.1 },
];
const warmups = 3, radius = 80;

function kernel(): void {
  const reps = integerArgument(args, 'reps', 15);
  if (reps < 1 || reps > 50) throw new Error('--reps must be from 1 to 50.');
  const refused = refusal();
  if (refused) return report({ mode, status: 'refused', reason: refused }, true);
  const [bridge, startupMs] = time(() => startGpuBoxCountBridge({ helperLifetimeMs: 180_000 }));
  if ('unavailable' in bridge) return report({ mode, status: 'unavailable', reason: bridge.unavailable }, true);
  const failures: string[] = [], rows: unknown[] = [];
  let compileMs = 0;
  try {
    const adapter = readBoxAdapter(bridge);
    if ('unavailable' in adapter || !adapter.capabilities.strategies.length) return report({ mode, status: 'unavailable', reason: 'unavailable' in adapter ? adapter.unavailable : adapter.note }, true);
    const session = boxCountSession(bridge);
    for (const n of [64, 256, 1024, 2048]) for (const { strategy, dirty } of variants) {
      // Every variant sees the same scene and the same kind of changes: up to eight runs of neighbouring points.
      const random = lcg(1750 + n), side = Math.sqrt(n) * radius * 1.5;
      const xs = Array.from({ length: n }, () => (random() - 0.5) * side), ys = Array.from({ length: n }, () => (random() - 0.5) * side);
      const changed = Math.max(1, Math.round(n * dirty)), blocks = Math.min(8, changed);
      const runs: BoxCountRun[] = [], cpuExact: number[] = [], cpuFloat32: number[] = [];
      for (let rep = 0; rep < warmups + reps; rep++) {
        for (let k = 0; k < changed; k++) {
          const i = (Math.floor((k % blocks) * n / blocks) + Math.floor(k / blocks)) % n;
          xs[i] = (random() - 0.5) * side; ys[i] = (random() - 0.5) * side;
        }
        const label = `${strategy}/${n}/${dirty}#${rep}`;
        if (!acceleratable(xs, ys, radius)) { failures.push(`${label}: scene is not acceleratable`); continue; }
        const f32x = Float32Array.from(xs), f32y = Float32Array.from(ys);
        const [exact, exactMs] = time(() => exactBoxCounts(xs, ys, radius)), [reference, referenceMs] = time(() => conservativeBoxCounts(f32x, f32y, radius));
        const run = session.run(strategy, f32x, f32y, radius);
        compileMs += run.compileMs;
        for (let i = 0; i < n; i++) {
          if (run.counts[i]! < exact[i]!) failures.push(`${label}[${i}]: UNDERCOUNT gpu=${run.counts[i]} exact=${exact[i]}`);
          else if (run.counts[i] !== reference[i]) failures.push(`${label}[${i}]: gpu=${run.counts[i]} float32 reference=${reference[i]}`);
        }
        if (rep < warmups) continue;
        runs.push(run); cpuExact.push(exactMs); cpuFloat32.push(referenceMs);
      }
      const ran = runs.reduce<Record<string, number>>((sum, run) => { sum[run.strategy] = (sum[run.strategy] ?? 0) + 1; return sum; }, {});
      rows.push({ n, requested: strategy, dirtyFraction: dirty, ran, stale: runs.filter(run => run.stale).length, uploadBytes: median(runs.map(run => run.uploadBytes)),
        medianMs: { hostWall: median(runs.map(run => run.outcome.totalMs)), helper: median(runs.map(run => run.helperMs)),
          kernel: median(runs.flatMap(run => run.outcome.parts?.kernelMs ?? [])), cpuExactFloat64: median(cpuExact), cpuFloat32Reference: median(cpuFloat32) } });
    }
    session.trim();
    const after = readBoxAdapter(bridge);
    report({ mode, status: failures.length ? 'failed' : 'measured', failures: failures.slice(0, 20), failureCount: failures.length, reps, warmups, radius,
      startup: { bridgeMs: startupMs, shaderCompileMs: compileMs }, adapter: { ...adapter.capabilities, adapterKey: 'redacted' },
      memory: { before: adapter.memory, afterTrim: 'unavailable' in after ? null : after.memory }, rows,
      note: 'hostWall includes diffing, base64, the worker hop, pipes, GPU and parsing. The CPU columns are whole-batch O(n^2) tests, not the engine\'s spatial index. The counts are advisory, so none of this is a saving in the game.',
    }, failures.length > 0);
  } catch (error) {
    report({ mode, status: 'failed', failures: [...failures.slice(0, 20), (error as Error).message], rows }, true);
  } finally { bridge.dispose(); }
}

if (mode === 'kernel') kernel(); else await synthetic();
