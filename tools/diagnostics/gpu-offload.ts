/**
 * Offload controller diagnostic, opt-in: node --import tsx tools/diagnostics/gpu-offload.ts --synthetic | --kernel
 *
 * --synthetic  The real policy against a fake backend with SIMULATED costs. No GPU, no compiler, no real timing: it shows
 *              which placement follows from given costs, not how fast anything is. The exit code covers functional
 *              correctness only; economic gain is reported apart and can be "not approved" (tools/offload/synthetic.ts).
 * --kernel     Short benchmark of the real box-count kernel: transient-full, pooled-full and pooled-delta uploads, with
 *              packing, unpacking and checking measured as well.
 *              Needs --confirm-idle true, 4 GiB of available memory and no running Skyrim. [--reps R] (default 15, at most 50)
 *
 * No flag is a usage error and touches nothing. Every kernel answer is checked; a mismatch or a missing backend exits 1.
 */
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { memoryRefusal } from '../../packages/simulation/src/offload/budget';
import type { DecisionReason, OffloadRequest, TransferStrategy } from '../../packages/simulation/src/offload/contract';
import { offloadTuning } from '../../packages/simulation/src/offload/policy';
import { conservativeBoxCounts, exactBoxCounts } from '../../packages/simulation/src/population/proximity-accelerator';
import { runBoxBatch, type BoxBatchResult } from '../offload/box-batch';
import { boxCountSession, readBoxAdapter } from '../offload/box-session';
import { hostAvailableBytes } from '../offload/host-memory';
import { runSynthetic } from '../offload/synthetic';
import { startGpuBoxCountBridge } from './gpu-boxcount';

const args = argumentsMap();
const mode = args.has('kernel') ? 'kernel' : args.has('synthetic') ? 'synthetic' : null;
if (!mode || (args.has('kernel') && args.has('synthetic'))) throw new Error('Expected exactly one of --synthetic or --kernel.');
for (const name of args.keys()) if (!['kernel', 'synthetic', 'confirm-idle', 'reps'].includes(name)) throw new Error(`Unknown option --${name}.`);

const report = (value: unknown, failed: boolean) => { console.log(JSON.stringify(value, null, 1)); if (failed) process.exitCode = 1; };

function synthetic(): void {
  const result = runSynthetic();
  report({ mode, ...result }, result.functional.status === 'failed');
}

// ---- kernel ----------------------------------------------------------------------------------------------------------

/** Why the real GPU must not be used now, or null. Checked before anything is compiled or started. */
function refusal(): string | null {
  if (args.get('confirm-idle') !== 'true') return 'needs --confirm-idle true: no game or other GPU work may be running';
  if (process.platform !== 'win32') return 'not-windows';
  const available = hostAvailableBytes();
  if (available === null) return 'the available memory could not be read';
  if (available < 4 * 2 ** 30) return 'less than 4 GiB of available memory';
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
    const session = boxCountSession(bridge), { memory: limits } = offloadTuning.maximum;
    // The counts are advisory, so the policy would never run them; this benchmark borrows its memory rules only.
    const forbids = (request: OffloadRequest): DecisionReason | null => {
      const current = readBoxAdapter(bridge);
      if ('unavailable' in current) return 'backend-unavailable';
      return memoryRefusal(request, { ...current.memory, hostAvailableBytes: hostAvailableBytes(), rendererActive: false }, current.capabilities, limits.capBytes, limits);
    };
    for (const n of [64, 256, 1024, 2048]) for (const { strategy, dirty } of variants) {
      // Every variant sees the same scene and the same kind of changes: up to eight runs of neighbouring points.
      const random = lcg(1750 + n), side = Math.sqrt(n) * radius * 1.5;
      const xs = Array.from({ length: n }, () => (random() - 0.5) * side), ys = Array.from({ length: n }, () => (random() - 0.5) * side);
      // Ids run against the array order, so that the way back really has to rearrange the counts.
      const ids = Array.from({ length: n }, (_, i) => String(n - i).padStart(5, '0'));
      const changed = Math.max(1, Math.round(n * dirty)), blocks = Math.min(8, changed);
      const results: Extract<BoxBatchResult, { path: 'gpu' }>[] = [], cpuExact: number[] = [], cpuFloat32: number[] = [];
      for (let rep = 0; rep < warmups + reps; rep++) {
        for (let k = 0; k < changed; k++) {
          const i = (Math.floor((k % blocks) * n / blocks) + Math.floor(k / blocks)) % n;
          xs[i] = (random() - 0.5) * side; ys[i] = (random() - 0.5) * side;
        }
        const label = `${strategy}/${n}/${dirty}#${rep}`;
        const [exact, exactMs] = time(() => exactBoxCounts(xs, ys, radius));
        const [reference, referenceMs] = time(() => conservativeBoxCounts(Float32Array.from(xs), Float32Array.from(ys), radius));
        const result = runBoxBatch(session, adapter.capabilities, strategy, { ids, xs, ys, radius, revision: rep }, { forbids });
        // The fallback answer is right, but it is not a measurement of the GPU.
        if (result.path === 'cpu') throw new Error(`${label}: fell back to the CPU: ${result.reason}`);
        compileMs += result.run.compileMs;
        for (let i = 0; i < n; i++) {
          if (result.counts[i]! < exact[i]!) failures.push(`${label}[${i}]: UNDERCOUNT gpu=${result.counts[i]} exact=${exact[i]}`);
          else if (result.counts[i] !== reference[i]) failures.push(`${label}[${i}]: gpu=${result.counts[i]} float32 reference=${reference[i]}`);
        }
        if (rep < warmups) continue;
        results.push(result); cpuExact.push(exactMs); cpuFloat32.push(referenceMs);
      }
      const ran = results.reduce<Record<string, number>>((sum, { run }) => { sum[run.strategy] = (sum[run.strategy] ?? 0) + 1; return sum; }, {});
      const part = (name: 'packMs' | 'kernelMs' | 'unpackMs') => median(results.flatMap(({ outcome }) => outcome.parts?.[name] ?? []));
      rows.push({ n, requested: strategy, dirtyFraction: dirty, ran, stale: results.filter(({ run }) => run.stale).length, uploadBytes: median(results.map(({ run }) => run.uploadBytes)),
        medianMs: { whole: median(results.map(({ outcome }) => outcome.totalMs + outcome.verifyMs)), pack: part('packMs'), session: median(results.map(({ run }) => run.outcome.totalMs)),
          helper: median(results.map(({ run }) => run.helperMs)), kernel: part('kernelMs'), unpack: part('unpackMs'), verify: median(results.map(({ outcome }) => outcome.verifyMs)),
          cpuExactFloat64: median(cpuExact), cpuFloat32Reference: median(cpuFloat32) } });
    }
    session.trim();
    const after = readBoxAdapter(bridge);
    report({ mode, status: failures.length ? 'failed' : 'measured', failures: failures.slice(0, 20), failureCount: failures.length, reps, warmups, radius,
      startup: { bridgeMs: startupMs, shaderCompileMs: compileMs }, adapter: { ...adapter.capabilities, adapterKey: 'redacted' },
      memory: { before: adapter.memory, afterTrim: 'unavailable' in after ? null : after.memory }, rows,
      note: 'whole = pack + memory check + session + unpack + verify. session includes diffing, base64, the worker hop, pipes, GPU and parsing. The CPU columns are whole-batch O(n^2) tests, not the engine\'s spatial index. The counts are advisory, so none of this is a saving in the game.',
    }, failures.length > 0);
  } catch (error) {
    report({ mode, status: 'failed', failures: [...failures.slice(0, 20), (error as Error).message], rows }, true);
  } finally { bridge.dispose(); }
}

if (mode === 'kernel') kernel(); else synthetic();
