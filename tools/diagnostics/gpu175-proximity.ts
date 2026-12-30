/**
 * 17.5 EXPERIMENT, opt-in: node --import tsx tools/diagnostics/gpu175-proximity.ts --kernel | --engine
 *   [--population N] [--minutes M] [--seed S] [--reps R]
 *
 * --kernel  Real D3D11 compute kernel on bounded batches (64..2048 points), checked against the exact float64 box test for
 *           every row, the float32 reference, adversarial payloads the helper must refuse, and timed against CPU, with the
 *           whole bridge call (packing, base64, thread hop, pipes) timed, not just the GPU.
 * --engine  The same seed advanced three times: CPU only, GPU (worker bridge), CPU only again. Saves must be identical.
 *
 * No flag is a usage error and touches nothing. Nothing here changes a default; the result is evidence, not a verdict.
 */
import { serializeSave } from '@blackwater/core';
import { createSimulation } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import {
  acceleratable, conservativeBoxCounts, exactBoxCounts, MAX_ACCELERATED_COORDINATE, MIN_ACCELERATED_MAGNITUDE,
} from '../../packages/simulation/src/population/proximity-accelerator';
import { boxCountLimits, startGpuBoxCountBridge, type GpuBoxCountBridge } from './gpu-boxcount';
import { engineProblems, kernelProblems } from './gpu175-verdict';

const args = argumentsMap();
const mode = args.has('kernel') ? 'kernel' : args.has('engine') ? 'engine' : null;
if (!mode || (args.has('kernel') && args.has('engine'))) throw new Error('Expected exactly one of --kernel or --engine.');
for (const name of args.keys()) if (!['kernel', 'engine', 'population', 'minutes', 'seed', 'reps'].includes(name)) throw new Error(`Unknown option --${name}.`);

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
const time = <T>(run: () => T): [T, number] => { const at = performance.now(); const value = run(); return [value, performance.now() - at]; };
function lcg(seed: number) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); }

function startBridge(): GpuBoxCountBridge | null {
  const started = startGpuBoxCountBridge();
  if ('unavailable' in started) { console.log(JSON.stringify({ mode, status: 'unavailable', reason: started.unavailable, gameplay: 'cpu-only' })); process.exitCode = 1; return null; }
  return started;
}

/** Region-shaped scenes: scattered, a dense cluster, and exact-boundary neighbours at the interaction radius. */
function scenes(n: number, radius: number) {
  const random = lcg(1750 + n);
  const out: { name: string; xs: number[]; ys: number[] }[] = [];
  const side = Math.sqrt(n) * radius * 1.5; // about two to three neighbours in range
  out.push({ name: 'scattered', xs: Array.from({ length: n }, () => (random() - 0.5) * side), ys: Array.from({ length: n }, () => (random() - 0.5) * side) });
  out.push({ name: 'clustered', xs: Array.from({ length: n }, (_, i) => (i % 4 ? 0 : 5000) + random() * radius * 3), ys: Array.from({ length: n }, () => random() * radius * 3) });
  const xs: number[] = [], ys: number[] = [];
  for (let i = 0; i < n; i += 4) {
    const base = (i / 4) * radius * 10;
    // On, one ulp inside, one ulp outside, and clearly outside the radius.
    for (const d of [0, radius, radius * (1 - 2 ** -52), radius * (1 + 2 ** -52)]) { xs.push(base + d); ys.push(-base); }
  }
  out.push({ name: 'boundary', xs: xs.slice(0, n), ys: ys.slice(0, n) });
  // Large magnitudes with a point exactly at the radius, and exact zeros / negative zero.
  out.push({ name: 'large-and-zero', xs: Array.from({ length: n }, (_, i) => i % 5 === 0 ? 0 : i % 5 === 1 ? -0 : 1e12 + (i % 7) * radius), ys: Array.from({ length: n }, (_, i) => i % 3 ? 1e12 : -1e12 + (i % 2) * radius) });
  return out;
}

function header(n: number, radius: number, tolerance = 1e-5, spare = 0) {
  const head = Buffer.alloc(16); head.writeInt32LE(n, 0); head.writeFloatLE(radius, 4); head.writeFloatLE(tolerance, 8); head.writeInt32LE(spare, 12); return head;
}
const floats = (...values: number[]) => { const b = Buffer.alloc(4 * values.length); values.forEach((v, i) => b.writeFloatLE(v, 4 * i)); return b; };

function kernel() {
  const bridge = startBridge(); if (!bridge) return;
  const radius = 80, reps = integerArgument(args, 'reps', 15), failures: string[] = [], rows: unknown[] = [];
  try {
    for (const n of [64, 256, 1024, boxCountLimits.maxBatch]) {
      const wall: number[] = [], helper: number[] = [], cpuExact: number[] = [], cpuF32: number[] = [];
      let overcount = 0, differsFromFloat32Reference = 0, cases = 0;
      for (const scene of scenes(n, radius)) {
        if (!acceleratable(scene.xs, scene.ys, radius)) { failures.push(`${scene.name}/${n}: scene is not acceleratable`); continue; }
        const f32x = Float32Array.from(scene.xs), f32y = Float32Array.from(scene.ys);
        const exact = exactBoxCounts(scene.xs, scene.ys, radius), reference = conservativeBoxCounts(f32x, f32y, radius);
        const gpu = bridge.boxCounts(f32x, f32y, radius);
        cases++;
        if (!gpu || gpu.length !== n) { failures.push(`${scene.name}/${n}: no or short answer`); continue; }
        for (let i = 0; i < n; i++) {
          if (gpu[i]! < exact[i]!) failures.push(`${scene.name}/${n}[${i}]: UNDERCOUNT gpu=${gpu[i]} exact=${exact[i]}`);
          if (gpu[i]! > exact[i]!) overcount += gpu[i]! - exact[i]!;
          if (gpu[i] !== reference[i]) differsFromFloat32Reference++;
        }
        if (scene.name !== 'scattered') continue;
        // Timing on the representative scene: warm-up, then reps.
        for (let r = 0; r < 3; r++) bridge.boxCounts(f32x, f32y, radius);
        for (let r = 0; r < reps; r++) {
          const before = { wall: bridge.stats.wallMs, helper: bridge.stats.helperMs };
          bridge.boxCounts(f32x, f32y, radius);
          wall.push(bridge.stats.wallMs - before.wall); helper.push(bridge.stats.helperMs - before.helper);
          cpuExact.push(time(() => exactBoxCounts(scene.xs, scene.ys, radius))[1]);
          cpuF32.push(time(() => conservativeBoxCounts(f32x, f32y, radius))[1]);
        }
      }
      rows.push({ n, cases, overcountBeyondExact: overcount, rowsDifferingFromFloat32Reference: differsFromFloat32Reference,
        medianMs: { bridgeWall: median(wall), helperMeasured: median(helper), cpuExactFloat64: median(cpuExact), cpuFloat32Reference: median(cpuF32) } });
    }

    // Adversarial payloads: the helper must refuse each with an error reply and stay alive for the next.
    const points = (xs: number[], ys: number[]) => [...floats(...xs), ...floats(...ys)];
    const good = (n: number) => Buffer.concat([header(n, radius), Buffer.from(points(Array.from({ length: n }, (_, i) => i), Array.from({ length: n }, () => 0)))]);
    const refused: Record<string, string> = {};
    const attacks: [string, Buffer][] = [
      ['subnormal-x', Buffer.concat([header(2, radius), floats(0, 1e-40, 0, 0)])],
      ['near-subnormal-x', Buffer.concat([header(2, radius), floats(0, 1e-31, 0, 0)])],
      ['subnormal-radius', Buffer.concat([header(2, 1e-40), floats(0, 1, 0, 0)])],
      ['nan-x', Buffer.concat([header(2, radius), floats(0, NaN, 0, 0)])],
      ['infinite-y', Buffer.concat([header(2, radius), floats(0, 1, 0, Infinity)])],
      ['negative-radius', Buffer.concat([header(2, -1), floats(0, 1, 0, 0)])],
      ['huge-x', Buffer.concat([header(2, radius), floats(0, 1e16, 0, 0)])],
      ['wrong-tolerance', Buffer.concat([header(2, radius, 1e-3), floats(0, 1, 0, 0)])],
      ['nonzero-spare', Buffer.concat([header(2, radius, 1e-5, 1), floats(0, 1, 0, 0)])],
      ['n-zero', header(0, radius)],
      ['n-too-large', Buffer.concat([header(boxCountLimits.maxBatch * 4 + 1, radius), Buffer.alloc(8 * (boxCountLimits.maxBatch * 4 + 1))])],
      ['short-payload', Buffer.concat([header(4, radius), floats(0, 1)])],
    ];
    for (const [name, payload] of attacks) {
      const reply = bridge.rawRequest(`boxcount ${payload.toString('base64')}`);
      refused[name] = reply;
      if (!JSON.parse(reply).error) failures.push(`${name}: the helper accepted an invalid payload`);
    }
    const after = JSON.parse(bridge.rawRequest(`boxcount ${good(8).toString('base64')}`)) as { completed?: boolean };
    if (after.completed !== true) failures.push('the helper did not survive refused payloads');
    failures.push(...kernelProblems(bridge.stats));
    console.log(JSON.stringify({
      mode, status: failures.length ? 'failed' : 'measured', failures: failures.slice(0, 20), failureCount: failures.length, radius, reps,
      limits: { ...boxCountLimits, minAcceleratedMagnitude: MIN_ACCELERATED_MAGNITUDE, maxAcceleratedCoordinate: MAX_ACCELERATED_COORDINATE },
      rows, refusedPayloads: Object.keys(refused).length, stats: { ...bridge.stats },
      note: 'bridgeWall includes packing, base64, worker hop, pipes, GPU and parsing; cpu columns are the whole-batch O(n^2) tests, not the engine queries.',
    }, null, 1));
    if (failures.length) process.exitCode = 1;
  } catch (error) {
    console.log(JSON.stringify({ mode, status: 'failed', failures: [...failures.slice(0, 20), (error as Error).message], stats: { ...bridge.stats } }));
    process.exitCode = 1;
  } finally { bridge.dispose(); }
}

function run(seed: string, population: number, minutes: number, configure?: (s: ReturnType<typeof createSimulation>) => void) {
  const s = createSimulation({ seed, population });
  configure?.(s);
  const [, ms] = time(() => s.advance(minutes, { interruptible: false }));
  const result = { ms, save: serializeSave(s.snapshot()), metrics: { ...s.social?.metrics, totalMs: 0, maxMs: 0 }, proximity: s.social ? { ...s.social.proximity } : null };
  s.dispose();
  return result;
}

function engine() {
  const seed = args.get('seed') ?? 'phase175-gpu', population = integerArgument(args, 'population', 1500), minutes = integerArgument(args, 'minutes', 720);
  const bridge = startBridge(); if (!bridge) return;
  try {
    const cpuA = run(seed, population, minutes);
    const gpu = run(seed, population, minutes, s => { if (!s.social) throw new Error('No social engine in this world.'); s.social.setProximityAccelerator(bridge); });
    const cpuB = run(seed, population, minutes);
    const identical = gpu.save === cpuA.save && cpuB.save === cpuA.save;
    const metricsIdentical = JSON.stringify(gpu.metrics) === JSON.stringify(cpuA.metrics);
    const cpuMs = Math.min(cpuA.ms, cpuB.ms);
    const problems = engineProblems({ saveIdentical: identical, metricsIdentical, proximity: gpu.proximity, bridge: bridge.stats });
    console.log(JSON.stringify({
      mode, status: problems.length ? 'failed' : 'measured', problems,
      seed, population, minutes, saveIdenticalToCpu: identical, socialMetricsIdentical: metricsIdentical,
      ms: { cpuFirst: cpuA.ms, gpuBridge: gpu.ms, cpuSecond: cpuB.ms, gpuMinusBestCpu: gpu.ms - cpuMs, gpuOverBestCpu: gpu.ms / cpuMs },
      proximity: gpu.proximity, bridge: { ...bridge.stats },
      perBatch: gpu.proximity && gpu.proximity.batches ? { backendMsEngineSide: gpu.proximity.backendMs / gpu.proximity.batches, helperMeasured: bridge.stats.helperMs / Math.max(1, bridge.stats.calls) } : null,
      verdict: 'candidate experiment only: the CPU result is always used, so any time here is pure added cost until a safe skip policy exists',
    }, null, 1));
    if (problems.length) process.exitCode = 1;
  } finally { bridge.dispose(); }
}

if (mode === 'kernel') kernel(); else engine();
