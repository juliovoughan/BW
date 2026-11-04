import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { argumentsMap } from '../../apps/tools/src/arguments';
import { mutableReportOutput } from './mutable-output';

interface Source { commit: string; runtimeSha256: string; runtimeDirty?: boolean; fingerprintFiles?: number }
interface MetricMap { [key: string]: number | undefined }
interface Worker {
  status: string; workloadVersion?: string; source: Source; seed: string; population: number; mode: string;
  intervention: boolean; minutes: number; waitBudgetMs: number; preparationOperationBudget: number; horizons: number;
  canonicalSha256: string; portableBytes: number; initialAt: number; finalAt: number; pendingTasks: number;
  elapsedMs: number; throughSimulationWallMs: number; throughSimulationCpuMs: number; totalCpuMs: number;
  processMaxRssBytes: number; actionLatenciesMs: number[];
  internalWarmup?: MetricMap; warmup?: MetricMap | boolean; wholeProcess?: MetricMap;
  preparations?: { operations: number; elapsedMs: number; reused: number; stored: number; status: string }[];
  causal?: MetricMap; cache?: MetricMap & { diskBytes: { turn: number; world: number } };
  firstSessionCache?: MetricMap; cacheTotalIo?: MetricMap; budget?: MetricMap;
  gc?: MetricMap; harness?: MetricMap; memorySamples: MetricMap[];
}
interface Execution { command?: string[]; code?: number | null; signal?: string | null; startedAt?: string; elapsedMs?: number }
interface ParentReport {
  status: string; source: Source; workloadVersion?: string; populations?: number[]; waits?: number[];
  repetitions?: number; warmups?: number; executions: Execution[];
  reports?: (Worker & { repetition?: number; warmup?: MetricMap | boolean })[];
}
interface CopiedWorker { dataset: string; raw: Worker; repetition: number; warmupRepetition: boolean; file: string; sha256: string; bytes: number }
interface DatasetDefinition { label: string; file: string }
interface Distribution { n: number; median: number | null; min: number | null; max: number | null; p95: number | null; mad: number | null; iqr: number | null; sampleSd: number | null }

const args = argumentsMap(), phase = resolve(args.get('phase-directory') ?? 'artifacts/phases/phase-07');
const snapshot = args.get('snapshot') ?? 'summary-cache-results-v1';
if (!/^[a-zA-Z0-9_-]+$/.test(snapshot)) throw Error('A safe, new report snapshot label is required');
const definitions: DatasetDefinition[] = args.get('datasets') ? JSON.parse(args.get('datasets')!) as DatasetDefinition[] : [
  { label: 'candidate', file: 'cts/final-repeated-matrix.json' },
  { label: 'corrected', file: 'cts/corrected-repeated-matrix.json' },
  { label: 'large', file: 'cts/final-3000-matrix-single.json' },
  { label: 'horizon', file: 'cts/final-horizon3-comparison.json' },
];
if (!definitions.length || definitions.some(item => !/^[a-zA-Z0-9_-]+$/.test(item.label) || typeof item.file !== 'string')) throw Error('Invalid report dataset definitions');
const output = await mutableReportOutput(join(phase, 'cts', `${snapshot}.json`));
await mkdir(dirname(output), { recursive: true });
const checksum = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const readOptional = async (file: string): Promise<Buffer | undefined> => {
  try { return await readFile(file); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
};
async function jsonFile(file: string): Promise<{ bytes: Buffer; value: ParentReport } | undefined> {
  // A running parent's progress file is rewritten in place; retry only a transient partial read.
  for (let attempt = 0; attempt < 5; attempt++) {
    const bytes = await readOptional(file); if (!bytes) return undefined;
    try { return { bytes, value: JSON.parse(bytes.toString('utf8')) as ParentReport }; }
    catch (error) { if (attempt === 4) throw error; await new Promise<void>(done => setTimeout(done, 20)); }
  }
  return undefined;
}
async function immutableCopy(file: string, bytes: Uint8Array): Promise<void> {
  const destination = await mutableReportOutput(file); await mkdir(dirname(destination), { recursive: true });
  try { await writeFile(destination, bytes, { flag: 'wx' }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    if (checksum(await readFile(destination)) !== checksum(bytes)) throw Error(`Refusing to modify existing raw evidence: ${destination}`);
  }
}
function quantile(values: readonly number[], fraction: number): number | null {
  if (!values.length) return null;
  if (fraction === .5) return values.length % 2 ? values[(values.length - 1) / 2]! : (values[values.length / 2 - 1]! + values[values.length / 2]!) / 2;
  return values[Math.max(0, Math.min(values.length - 1, Math.ceil(fraction * values.length) - 1))]!;
}
function distribution(input: (number | undefined)[]): Distribution {
  const values = input.filter((value): value is number => typeof value === 'number' && Number.isFinite(value)).sort((a, b) => a - b);
  const median = quantile(values, .5), mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return { n: values.length, median, min: values[0] ?? null, max: values.at(-1) ?? null, p95: quantile(values, .95),
    mad: median === null ? null : quantile(values.map(value => Math.abs(value - median)).sort((a, b) => a - b), .5),
    iqr: values.length ? quantile(values, .75)! - quantile(values, .25)! : null,
    sampleSd: values.length > 1 ? Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1)) : null };
}
const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);
const internalWarmup = (row: Worker): MetricMap | undefined => row.internalWarmup ?? (typeof row.warmup === 'object' ? row.warmup : undefined);
const maximum = (values: (number | undefined)[]): number | undefined => {
  const finite = values.filter((value): value is number => typeof value === 'number' && Number.isFinite(value)); return finite.length ? Math.max(...finite) : undefined;
};
const originalKey = (item: CopiedWorker): string => JSON.stringify([item.dataset, item.raw.source.runtimeSha256, item.raw.workloadVersion,
  item.raw.seed, item.raw.population, item.raw.horizons, item.raw.waitBudgetMs, item.raw.minutes, item.raw.preparationOperationBudget,
  item.raw.initialAt, item.raw.finalAt, internalWarmup(item.raw)?.population, internalWarmup(item.raw)?.minutes, item.raw.intervention, item.repetition]);
const workerIndex: Record<string, unknown>[] = [], datasets: Record<string, unknown>[] = [], copied: CopiedWorker[] = [];

for (const definition of definitions) {
  const finalPath = resolve(phase, definition.file), final = await jsonFile(finalPath);
  const selectedPath = final ? finalPath : `${finalPath}.progress.json`, selected = final ?? await jsonFile(selectedPath);
  if (!selected) { datasets.push({ label: definition.label, status: 'NOT_RUN', file: relative(phase, finalPath), note: 'Neither a final parent nor a partial progress report exists.' }); continue; }
  const parent = selected.value;
  if (!parent.source?.runtimeSha256 || !Array.isArray(parent.executions)) throw Error(`Invalid CTS parent report: ${selectedPath}`);
  const preservedParent = join(phase, 'cts', 'workers', definition.label, `parent-${checksum(selected.bytes)}.json`);
  await immutableCopy(preservedParent, selected.bytes);
  let passed = 0, warmupCount = 0, metadataRecovered = 0;
  for (const [index, execution] of parent.executions.entries()) {
    const command = execution.command ?? [], outputAt = command.indexOf('--output');
    const originalPath = outputAt >= 0 ? command[outputAt + 1] : undefined;
    const base = { dataset: definition.label, executionIndex: index, sourceParent: relative(phase, selectedPath), command, exitCode: execution.code, signal: execution.signal,
      source: parent.source, startedAt: execution.startedAt, processControllerWallMs: execution.elapsedMs };
    if (!originalPath) { workerIndex.push({ ...base, status: 'MISSING_OUTPUT_ARGUMENT' }); continue; }
    const rawPath = isAbsolute(originalPath) ? originalPath : resolve(originalPath);
    const destination = join(phase, 'cts', 'workers', definition.label, basename(rawPath));
    const originalBytes = await readOptional(rawPath), bytes = originalBytes ?? await readOptional(destination);
    if (!bytes) { workerIndex.push({ ...base, status: 'RAW_NOT_AVAILABLE', originalPath: rawPath }); continue; }
    const raw = JSON.parse(bytes.toString('utf8')) as Worker;
    if (raw.source?.runtimeSha256 !== parent.source.runtimeSha256) throw Error(`Worker source does not match its parent: ${rawPath}`);
    await immutableCopy(destination, bytes);
    const label = /^(\d+)-(\d+)-(warmup|repeat)(\d+)-/.exec(basename(rawPath));
    if (!label) throw Error(`Worker filename lacks immutable repetition identity: ${rawPath}`);
    const warmupRepetition = label[3] === 'warmup', repetition = warmupRepetition ? -Number(label[4]) : Number(label[4]) - 1;
    if (Number(label[1]) !== raw.population || Number(label[2]) !== raw.waitBudgetMs) throw Error(`Worker configuration disagrees with its filename: ${rawPath}`);
    const recovered = typeof raw.warmup === 'object' && !raw.internalWarmup;
    if (recovered) metadataRecovered++;
    workerIndex.push({ ...base, status: raw.status, file: relative(phase, destination), originalPath: rawPath, bytes: bytes.byteLength,
      sha256: checksum(bytes), workloadVersion: raw.workloadVersion, population: raw.population, horizons: raw.horizons,
      waitBudgetMs: raw.waitBudgetMs, minutes: raw.minutes, mode: raw.mode, intervention: raw.intervention,
      repetition, warmupRepetition, internalWarmup: raw.internalWarmup ?? (typeof raw.warmup === 'object' ? raw.warmup : undefined),
      recoveredInternalWarmupFromRaw: recovered, rawReadFromPreservedCopy: !originalBytes, canonicalSha256: raw.canonicalSha256 });
    if (raw.status !== 'PASSED' || execution.code !== 0) continue;
    passed++; if (warmupRepetition) warmupCount++;
    copied.push({ dataset: definition.label, raw, repetition, warmupRepetition, file: relative(phase, destination), bytes: bytes.byteLength, sha256: checksum(bytes) });
  }
  datasets.push({ label: definition.label, status: parent.status, source: parent.source, workloadVersion: parent.workloadVersion,
    sourceParent: relative(phase, selectedPath), preservedParent: relative(phase, preservedParent), parentBytes: selected.bytes.byteLength, parentSha256: checksum(selected.bytes),
    executionsRecorded: parent.executions.length, aggregateRows: parent.reports?.length, passedWorkersCopied: passed,
    measuredWorkersCopied: passed - warmupCount, warmupWorkersCopied: warmupCount, recoveredInternalWarmupRows: metadataRecovered,
    declaredRepetitions: parent.repetitions, declaredWarmupRepetitions: parent.warmups, populations: parent.populations, waitBudgetsMs: parent.waits,
    note: final ? 'Final parent report preserved exactly.' : 'A frozen snapshot of a still incomplete parent; this does not certify the remaining matrix.' });
}

const groups = new Map<string, CopiedWorker[]>(), controls = new Map<string, CopiedWorker>();
for (const item of copied) {
  if (item.raw.mode === 'original') controls.set(originalKey(item), item);
  if (item.warmupRepetition) continue;
  const key = JSON.stringify([item.dataset, item.raw.source.runtimeSha256, item.raw.workloadVersion, item.raw.seed, item.raw.population,
    item.raw.horizons, item.raw.waitBudgetMs, item.raw.minutes, item.raw.preparationOperationBudget, item.raw.initialAt, item.raw.finalAt,
    internalWarmup(item.raw)?.population, internalWarmup(item.raw)?.minutes, item.raw.mode, item.raw.intervention]);
  const rows = groups.get(key) ?? []; rows.push(item); groups.set(key, rows);
}
const determinism = { comparableWorkers: 0, matchingWorkers: 0, selfControlRows: 0,
  treatmentComparisons: 0, matchingTreatments: 0, measuredTreatmentComparisons: 0, matchingMeasuredTreatments: 0,
  mismatches: [] as Record<string, unknown>[], missingControls: [] as string[] };
for (const item of copied) {
  const control = controls.get(originalKey(item));
  if (!control) { determinism.missingControls.push(item.file); continue; }
  determinism.comparableWorkers++;
  const treatment = item.raw.mode !== 'original';
  if (treatment) {
    determinism.treatmentComparisons++; if (!item.warmupRepetition) determinism.measuredTreatmentComparisons++;
  } else determinism.selfControlRows++;
  if (control.raw.canonicalSha256 === item.raw.canonicalSha256 && control.raw.portableBytes === item.raw.portableBytes) {
    determinism.matchingWorkers++;
    if (treatment) { determinism.matchingTreatments++; if (!item.warmupRepetition) determinism.matchingMeasuredTreatments++; }
  } else determinism.mismatches.push({ file: item.file, control: control.file, sha256: item.raw.canonicalSha256, controlSha256: control.raw.canonicalSha256,
    bytes: item.raw.portableBytes, controlBytes: control.raw.portableBytes });
}

const summaries = [...groups.values()].map(rows => {
  const first = rows[0]!, raw = first.raw;
  const values = (get: (row: Worker) => number | undefined) => distribution(rows.map(row => get(row.raw)));
  const causal = (key: string) => values(row => row.causal?.[key]);
  const cacheNumber = (key: string) => values(row => (row.cache?.[key] ?? 0) + (row.firstSessionCache?.[key] ?? 0));
  const paired = rows.map(row => ({ row, control: controls.get(originalKey(row)) })).filter((pair): pair is { row: CopiedWorker; control: CopiedWorker } => !!pair.control);
  const comparison = {
    pairs: paired.length,
    totalCpuOverheadPercent: distribution(paired.map(({ row, control }) => control.raw.totalCpuMs > 0 ? (row.raw.totalCpuMs / control.raw.totalCpuMs - 1) * 100 : undefined)),
    actionLatencySumOverheadPercent: distribution(paired.map(({ row, control }) => sum(control.raw.actionLatenciesMs) > 0 ? (sum(row.raw.actionLatenciesMs) / sum(control.raw.actionLatenciesMs) - 1) * 100 : undefined)),
    actionP95OverheadPercent: distribution(paired.map(({ row, control }) => {
      const reference = quantile([...control.raw.actionLatenciesMs].sort((a, b) => a - b), .95);
      return reference && reference > 0 ? (quantile([...row.raw.actionLatenciesMs].sort((a, b) => a - b), .95)! / reference - 1) * 100 : undefined;
    })),
    rssPeakDifferenceBytes: distribution(paired.map(({ row, control }) => row.raw.processMaxRssBytes - control.raw.processMaxRssBytes)),
  };
  return { dataset: first.dataset, source: raw.source, workloadVersion: raw.workloadVersion, seed: raw.seed, population: raw.population,
    horizons: raw.horizons, waitBudgetMs: raw.waitBudgetMs, minutes: raw.minutes, operationBudget: raw.preparationOperationBudget, mode: raw.mode,
    initialAt: raw.initialAt, finalAt: raw.finalAt, internalWarmupConfiguration: { population: internalWarmup(raw)?.population, minutes: internalWarmup(raw)?.minutes },
    intervention: raw.intervention, n: rows.length, repetitions: rows.map(row => row.repetition), files: rows.map(row => row.file),
    totalWorkloadCpuMs: values(row => row.totalCpuMs), throughSimulationCpuMs: values(row => row.throughSimulationCpuMs),
    throughSimulationWallMs: values(row => row.throughSimulationWallMs), wholeProcessCpuMs: values(row => row.wholeProcess?.cpuMs),
    actionLatencySumMs: values(row => sum(row.actionLatenciesMs)),
    actionP95Ms: values(row => quantile([...row.actionLatenciesMs].sort((a, b) => a - b), .95) ?? undefined),
    actionMaximumMs: values(row => maximum(row.actionLatenciesMs)),
    pooledActionLatencyMs: distribution(rows.flatMap(row => row.raw.actionLatenciesMs)),
    preparation: { wallMs: causal('preparationMs'), computationMs: causal('computationMs'), storageWaitMs: causal('storageMs'),
      operations: causal('preparedOperations'), preparedIntentions: causal('preparedIntentions'), reusedIntentions: causal('reusedIntentions'),
      recalculatedIntentions: causal('recalculatedIntentions'), invalidatedIntentions: causal('invalidatedIntentions'),
      scoringReuseFraction: values(row => {
        if (!row.causal) return undefined; const calls = (row.causal.reusedIntentions ?? 0) + (row.causal.recalculatedIntentions ?? 0);
        return calls ? (row.causal.reusedIntentions ?? 0) / calls : undefined;
      }), worldHits: causal('worldHits'), worldMisses: causal('worldMisses'),
      fingerprintMs: causal('dependencyFingerprintMs'), fingerprintInputBytes: causal('fingerprintInputBytes'), validationMs: causal('validationMs'),
      storageTimeouts: causal('storageTimeouts') },
    io: { bytesRead: values(row => row.cacheTotalIo?.bytesRead ?? ((row.cache?.bytesRead ?? 0) + (row.firstSessionCache?.bytesRead ?? 0))),
      bytesWritten: values(row => row.cacheTotalIo?.bytesWritten ?? ((row.cache?.bytesWritten ?? 0) + (row.firstSessionCache?.bytesWritten ?? 0))),
      segmentWrites: values(row => row.cacheTotalIo?.segmentWrites ?? ((row.cache?.segmentWrites ?? 0) + (row.firstSessionCache?.segmentWrites ?? 0))),
      cacheHits: cacheNumber('hits'), diskHits: cacheNumber('diskHits'), misses: cacheNumber('misses'),
      retainedTurnBytes: values(row => row.cache?.diskBytes.turn ?? 0), retainedWorldBytes: values(row => row.cache?.diskBytes.world ?? 0) },
    memory: { processPeakRssBytes: values(row => row.processMaxRssBytes), sampledHeapUsedPeakBytes: values(row => maximum(row.memorySamples.map(sample => sample.heapUsed))),
      sampledHeapTotalPeakBytes: values(row => maximum(row.memorySamples.map(sample => sample.heapTotal))),
      sampledExternalPeakBytes: values(row => maximum(row.memorySamples.map(sample => sample.external))), sampledArrayBuffersPeakBytes: values(row => maximum(row.memorySamples.map(sample => sample.arrayBuffers))),
      finalAccountedCacheBytes: values(row => row.budget?.cacheBytes), finalCausalResidentBytes: causal('residentBytes'), maximumAccountedCausalBytes: causal('maxResidentBytes'),
      finalBccsHotBytes: values(row => row.cache?.hotBytes ?? 0) },
    gc: { observedDurationMs: values(row => row.gc?.durationMs), observedMaximumPauseMs: values(row => row.gc?.maxPauseMs), observedCount: values(row => row.gc?.count) },
    harness: { validationMs: values(row => row.harness?.validationMs), finalFlushMs: values(row => row.harness?.finalFlushMs), exportAndHashMs: values(row => row.harness?.exportAndHashMs) },
    versusPairedOriginal: comparison,
  };
});
const descriptiveFindings = datasets.map(dataset => {
  const rows = summaries.filter(row => row.dataset === dataset.label && row.mode !== 'original' && row.n >= 5);
  const cpu = rows.map(row => row.versusPairedOriginal.totalCpuOverheadPercent.median).filter((value): value is number => value !== null);
  const latency = rows.map(row => row.versusPairedOriginal.actionLatencySumOverheadPercent.median).filter((value): value is number => value !== null);
  return { dataset: dataset.label, source: dataset.source, parentStatus: dataset.status, nonOriginalGroupsWithAtLeastFiveMeasurements: rows.length,
    groupsWithPositiveMedianCpuOverhead: cpu.filter(value => value > 0).length,
    rangeOfGroupMedianCpuOverheadPercent: cpu.length ? { min: Math.min(...cpu), max: Math.max(...cpu) } : null,
    groupsWithPositiveMedianActionLatencyOverhead: latency.filter(value => value > 0).length,
    rangeOfGroupMedianActionLatencyOverheadPercent: latency.length ? { min: Math.min(...latency), max: Math.max(...latency) } : null,
    maximumMedianScoringReuseFraction: maximum(rows.map(row => row.preparation.scoringReuseFraction.median ?? undefined)),
    note: 'Descriptive count and range of separate group medians, not pooled observations, a significance test or a general speedup estimate.' };
});
const report = { at: new Date().toISOString(), status: determinism.mismatches.length ? 'FAILED_INTEGRITY' : 'OBSERVED_RESULTS',
  command: [process.execPath, ...process.argv.slice(1)], node: process.version, datasets,
  rawEvidence: { workers: workerIndex.length, passedWorkers: copied.length, measuredWorkers: copied.filter(row => !row.warmupRepetition).length,
    warmupWorkers: copied.filter(row => row.warmupRepetition).length, bytesCopied: sum(copied.map(row => row.bytes)),
    indexFile: relative(phase, join(dirname(output), `${snapshot}-workers-index.json`)) }, determinism, descriptiveFindings, summaries,
  methodology: ['All copied worker files and frozen parent snapshots retain their exact original bytes; SHA-256 and byte counts are recorded in a separate index.',
    'Statistics are grouped by dataset, runtime fingerprint, workload version, seed, population, horizon, wait budget, simulated duration, operation budget, mode and intervention. Sources are never pooled.',
    'Repetition identity is read from immutable worker filenames. Negative repetitions are warmups and excluded from all measured summaries. Internal per-process warmup remains separately preserved.',
    'Candidate phase07-cts-v2 parent aggregates replaced the internal warmup object with the repetition boolean. The original warmup object is recovered from copied raw workers, never invented or overwritten.',
    'Controls match the same repetition and all workload/configuration fields. The invalidated mode uses an original scheduler control with the same local intervention.',
    'Median is the central value, averaging the two central values for even N. Other quantiles use nearest rank; MAD, IQR, sample standard deviation, minima and maxima are retained. No outliers are discarded.',
    'Pooled turn latencies are descriptive across different logical instants, not independent repeated measurements. Worker p95 is coarse for four actions; repeated worker distributions are also reported.',
    'Total workload CPU includes initialisation, preparation, confirmation, validation, final persistence/export. Whole-process CPU additionally includes the fixed internal warmup; process maxRSS covers the entire worker.',
    'Cache I/O counters describe payload bytes read/written, not filesystem allocation or every metadata syscall. Reopened mode includes first-session I/O through cacheTotalIo.',
    'GC and subsystem wall metrics can overlap. Endpoint heap/external/ArrayBuffer samples are not instantaneous peaks; only process maxRSS is an OS high-water mark.',
    'A live progress snapshot is INCOMPLETE. Copied successful workers do not certify unexecuted repetitions, missing controls or the rest of that matrix.'],
  interpretation: { classification: 'CTS_PROTOTYPE_OPT_IN', recommendation: 'Keep CTS disabled by default; persistent BCCS remains an optional correct storage capability.',
    reason: 'Interpret paired CPU, action latency, actual reuse and I/O together. Low scoring reuse and preparation/dependency overhead do not establish a general speedup. Any lower latency without lower CPU is only a latency trade-off.',
    limits: ['Sequential case order is fixed, not randomized. Host/runtime/GC drift can affect comparisons even with matching configurations.',
      'A single-repetition large-population result is functional evidence, not a stable median or scalability guarantee.',
      'A three-horizon result must be compared within its own source/version and workload; more horizons are not presumed better.',
      'No extrapolation to Android hardware, 10,000-population CTS, long-duration behavior or unmeasured sources is made.'] } };
await writeFile(output, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
await writeFile(join(dirname(output), `${snapshot}-workers-index.json`), `${JSON.stringify({ at: report.at, datasets, workers: workerIndex }, null, 2)}\n`, { flag: 'wx' });
const number = (value: number | null, digits = 2): string => value === null ? '—' : value.toFixed(digits);
const lines = [
  '# Phase07 — CTS and computational cache observations', '',
  'CTS remains an opt-in prototype. These reports distinguish action latency from total CPU, storage and memory. No general speedup is claimed.', '',
  `Raw workers preserved: ${copied.length}; measured: ${report.rawEvidence.measuredWorkers}; repetition warmups: ${report.rawEvidence.warmupWorkers}.`,
  `Canonical treatment/control comparisons: ${determinism.matchingTreatments}/${determinism.treatmentComparisons} exact (${determinism.matchingMeasuredTreatments}/${determinism.measuredTreatmentComparisons} measured; repetition warmups reported separately). Original self-control rows: ${determinism.selfControlRows}; mismatches: ${determinism.mismatches.length}; missing controls: ${determinism.missingControls.length}.`, '',
  '| Dataset | Runtime | Status | Passed raw workers | Measured | Recovered warmup objects |',
  '| --- | --- | --- | ---: | ---: | ---: |',
  ...datasets.map(item => `| ${item.label} | ${(item.source as Source | undefined)?.runtimeSha256.slice(0, 12) ?? '—'} | ${item.status} | ${item.passedWorkersCopied ?? 0} | ${item.measuredWorkersCopied ?? 0} | ${item.recoveredInternalWarmupRows ?? 0} |`), '',
  'Positive percentages below mean overhead relative to the original scheduler in the same repetition and workload. Each row stays in its own source/dataset; N=1 is a single observation.', '',
  '| Dataset | NPCs | H | Wait ms | Mode | Intervention | N | CPU ms median | CPU overhead % median | Action p95 ms median | Action sum overhead % median | Reused intentions median | Bytes written median | RSS peak MiB median |',
  '| --- | ---: | ---: | ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ...summaries.map(item => `| ${item.dataset} | ${item.population} | ${item.horizons} | ${item.waitBudgetMs} | ${item.mode} | ${item.intervention} | ${item.n} | ${number(item.totalWorkloadCpuMs.median)} | ${number(item.versusPairedOriginal.totalCpuOverheadPercent.median)} | ${number(item.actionP95Ms.median)} | ${number(item.versusPairedOriginal.actionLatencySumOverheadPercent.median)} | ${number(item.preparation.reusedIntentions.median, 0)} | ${number(item.io.bytesWritten.median, 0)} | ${number(item.memory.processPeakRssBytes.median === null ? null : item.memory.processPeakRssBytes.median / 1048576)} |`), '',
  ...report.methodology.map(value => `- ${value}`), '',
  'The machine-readable JSON includes full distributions, paired CPU/latency/RSS contrasts, preparation and fingerprint cost, hits/misses, I/O, GC, heap and retained-cache measurements. Raw evidence and failed/incomplete attempts remain preserved.', '',
];
await writeFile(join(dirname(output), `${snapshot}.md`), lines.join('\n'), { flag: 'wx' });
await writeFile(join(dirname(output), `${snapshot}.txt`), lines.join('\n'), { flag: 'wx' });
console.log(JSON.stringify({ status: report.status, output, datasets: datasets.map(item => ({ label: item.label, status: item.status, workers: item.passedWorkersCopied })),
  copied: copied.length, measured: report.rawEvidence.measuredWorkers, comparisons: determinism.comparableWorkers, mismatches: determinism.mismatches.length }));
