import { createReadStream } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGunzip } from 'node:zlib';
import { argumentsMap } from '../../apps/tools/src/arguments';
import { mutableReportOutput } from '../report/mutable-output';
import type { EnduranceManifest } from '../benchmark/phase07-endurance';
import type { Phase08HourObservation } from './phase08-observer';

type RecordValue = Record<string, unknown>;
const object = (value: unknown): RecordValue => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : {};
const atPath = (value: unknown, path: string): unknown => path.split('.').reduce<unknown>((current, key) => object(current)[key], value);
const number = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) ? value : null;
const metric = (value: unknown, path: string): number | null => number(atPath(value, path));
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const sum = (values: readonly (number | null)[]): number | null => values.some(x => x !== null) ? values.reduce<number>((n, x) => n + (x ?? 0), 0) : null;
const mean = (values: readonly (number | null)[]): number | null => { const valid = values.filter((x): x is number => x !== null); return valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : null; };
const quantile = (values: readonly number[], q: number): number | null => {
  const sorted = [...values].sort((a, b) => a - b); if (!sorted.length) return null;
  if (q === .5 && sorted.length % 2 === 0) return (sorted[sorted.length / 2 - 1]! + sorted[sorted.length / 2]!) / 2;
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]!;
};
const maximum = (values: readonly (number | null)[]): number | null => { const valid = values.filter((x): x is number => x !== null); return valid.length ? Math.max(...valid) : null; };
const fmt = (value: unknown, decimals = 2): string => typeof value === 'number' ? value.toFixed(decimals) : value === null || value === undefined ? 'não medido' : String(value);
const csv = (rows: RecordValue[], keys: string[]): string => [keys.join(','), ...rows.map(row => keys.map(key => JSON.stringify(row[key] ?? null)).join(','))].join('\n') + '\n';

interface AuditAnomaly { id: string; severity: 'CRÍTICO' | 'ALTO' | 'MÉDIO' | 'BAIXO'; status: 'confirmado' | 'provável' | 'inconclusivo'; category: string; symptom: string; evidence: unknown; hypothesis: string; interpretation: string;
  logicalWindow?: { from: number; to: number; firstElapsedDay: number; lastElapsedDay: number }; entities?: unknown; frequency?: unknown; reproducibility?: string; context?: string }
interface ActorCase { id: string; observations: number; criticalEndpoints: number; criticalWithOwnedFood: number; criticalWithAffordableOpenFood: number; firstAt: number; lastAt: number; first: RecordValue; last: RecordValue; worst: RecordValue; worstAt: number; maximumObservedMealGapMinutes: number | null; completedActionsPastDeadlineEndpoints: number; traceTransitionsObserved: number }
interface Collected { manifest: EnduranceManifest; blocks: Map<number, { row: RecordValue; path: string }>; hours: Map<number, Phase08HourObservation>; profiles: RecordValue[]; memory: RecordValue[]; turns: RecordValue[]; attempts: RecordValue[]; sources: string[]; issues: RecordValue[]; admittedAttempts: Record<string, { from: number; to: number; includeStart: boolean }>; ignoredDiagnosticRows: number; actorCases: Map<string, ActorCase> }

async function optional(path: string): Promise<unknown> { try { return JSON.parse(await readFile(path, 'utf8')); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; } }
async function filesBelow(directory: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory() && !['checkpoints', 'blobs', 'manifests', 'slots', 'node_modules'].includes(entry.name)) out.push(...await filesBelow(path));
    else if (entry.isFile()) out.push(path);
  }
  return out.sort();
}

/** Only diagnostic files are read. No world is hydrated and no simulation runs. */
export async function collectAudit08(directory: string): Promise<Collected> {
  const manifest = await optional(join(directory, 'progress.json')) as EnduranceManifest | undefined;
  if (!manifest || manifest.format !== 'blackwater-endurance') throw Error('A confirmed Phase07 endurance manifest is required');
  const result: Collected = { manifest, blocks: new Map(), hours: new Map(), profiles: [], memory: [], turns: [], attempts: [], sources: [], issues: [], admittedAttempts: {}, ignoredDiagnosticRows: 0, actorCases: new Map() };
  const paths = await filesBelow(directory);
  const blockRecords: { row: RecordValue; path: string; owner: string }[] = [];
  for (const path of paths.filter(path => /^block-\d+\.json$/.test(path.split('/').at(-1)!))) {
    const row = object(await optional(path)); const owner = path.match(/\/attempts\/([^/]+)\//)?.[1];
    if (owner) blockRecords.push({ row, path: relative(directory, path), owner });
  }
  // A raw sidecar may have been flushed before a crash and never selected by
  // progress.json. Walk actual predecessor checkpoints, not every past PID.
  let boundary: unknown = manifest.boundary; const visited = new Set<string>();
  while (typeof atPath(boundary, 'commitId') === 'string') {
    const commit = String(atPath(boundary, 'commitId')); if (visited.has(commit)) throw Error('Checkpoint predecessor cycle in audit metadata'); visited.add(commit);
    const matches = blockRecords.filter(candidate => atPath(candidate.row, 'boundary.commitId') === commit
      && ['slot', 'time', 'index', 'revision', 'portableBytes', 'portableSha256'].every(key => atPath(candidate.row, `boundary.${key}`) === atPath(boundary, key)));
    const selected = matches[0]; if (!selected || matches.some(candidate => candidate.owner !== selected.owner)) throw Error('Cannot identify a unique confirmed checkpoint owner');
    const load = object(await optional(join(directory, 'attempts', selected.owner, 'load.json')));
    const previous = object(load.boundary); const from = number(previous.time) ?? manifest.startTime, to = number(atPath(boundary, 'time'));
    if (to === null || from > to) throw Error('Invalid confirmed attempt interval');
    result.admittedAttempts[selected.owner] = { from, to, includeStart: !previous.commitId };
    for (const candidate of blockRecords.filter(row => row.owner === selected.owner)) {
      const time = metric(candidate.row, 'boundary.time'), index = metric(candidate.row, 'boundary.index');
      if (time === null || index === null || time > to || time < from || index > Number(atPath(boundary, 'index'))) continue;
      const day = (time - manifest.startTime) / 1440;
      if (Number.isInteger(day)) { const old = result.blocks.get(day); if (old && atPath(old.row, 'boundary.portableSha256') !== atPath(candidate.row, 'boundary.portableSha256')) throw Error(`Conflicting confirmed hashes on day${day}`); result.blocks.set(day, candidate); }
    }
    if (!previous.commitId) break;
    boundary = previous;
  }
  const admitted = (path: string, at: unknown): boolean => {
    const id = path.match(/(?:^|\/)(?:audit|attempts)\/([^/]+)\//)?.[1];
    const interval = id ? result.admittedAttempts[id] : undefined;
    if (!interval) return false;
    return typeof at !== 'number' || at <= interval.to && (at > interval.from || interval.includeStart && at === interval.from);
  };
  const ingest = (input: unknown, path: string) => {
    const row = object(input);
    const candidate = object(row.observation ?? row.hourly ?? row.hour ?? row);
    const recordAt = candidate.at ?? atPath(row, 'profile.logicalAt') ?? row.to;
    if (!admitted(path, recordAt)) { result.ignoredDiagnosticRows++; return; }
    if (typeof candidate.at === 'number' && atPath(candidate, 'needs.storedHunger') && candidate.at <= manifest.boundary.time) {
      const hour = candidate as unknown as Phase08HourObservation;
      const previous = result.hours.get(hour.at);
      // Observational counters can be restored/retried; canonical endpoint fields
      // must agree before one endpoint is selected from duplicated attempts.
      if (previous && JSON.stringify([previous.needs, previous.activity, previous.canonicalCounters]) !== JSON.stringify([hour.needs, hour.activity, hour.canonicalCounters])) {
        result.issues.push({ type: 'HOURLY_ENDPOINT_CONFLICT', at: hour.at, source: path });
      } else result.hours.set(hour.at, hour);
    }
    const profile = object(row.profile ?? row.profiler ?? row.dailyProfile ?? row);
    if (typeof profile.day === 'number' && profile.phases && profile.operationalDelta && (typeof profile.logicalAt !== 'number' || profile.logicalAt <= manifest.boundary.time)) result.profiles.push({ ...profile, attemptId: row.attemptId ?? path.match(/audit\/([^/]+)\//)?.[1], source: path });
    if (typeof row.at === 'number' && Array.isArray(row.sampled)) {
      for (const sample of row.sampled) {
        const actor = object(sample); if (typeof actor.id !== 'string') continue;
        const old = result.actorCases.get(actor.id), hunger = metric(actor, 'needs.hunger') ?? -1;
        const evidence = old ?? { id: actor.id, observations: 0, criticalEndpoints: 0, criticalWithOwnedFood: 0, criticalWithAffordableOpenFood: 0, firstAt: row.at, lastAt: row.at,
          first: actor, last: actor, worst: actor, worstAt: row.at, maximumObservedMealGapMinutes: null, completedActionsPastDeadlineEndpoints: 0, traceTransitionsObserved: 0 };
        evidence.observations++;
        if (row.at < evidence.firstAt) { evidence.firstAt = row.at; evidence.first = actor; }
        if (row.at >= evidence.lastAt) { evidence.lastAt = row.at; evidence.last = actor; }
        if (hunger > (metric(evidence.worst, 'needs.hunger') ?? -1)) { evidence.worst = actor; evidence.worstAt = row.at; }
        if (hunger >= 90 && actor.resident && actor.alive) {
          evidence.criticalEndpoints++;
          if ((metric(actor, 'ownedNutrition') ?? 0) > 0) evidence.criticalWithOwnedFood++;
          if (actor.affordableOpenStock) evidence.criticalWithAffordableOpenFood++;
        }
        evidence.maximumObservedMealGapMinutes = maximum([evidence.maximumObservedMealGapMinutes, metric(actor, 'observed.maximumMealGapMinutes')]);
        if (actor.resident && actor.alive && (metric(actor, 'activity.until') ?? Infinity) < row.at && !actor.inTransit && !actor.activeObjectAction) evidence.completedActionsPastDeadlineEndpoints++;
        result.actorCases.set(actor.id, evidence);
      }
      for (const transition of array(row.sampleTransitionTrace)) {
        const fields = array(transition), id = fields[1]; if (typeof id === 'string' && result.actorCases.has(id)) result.actorCases.get(id)!.traceTransitionsObserved++;
      }
    }
    const rawTurn = object(row.metric ?? row.turn ?? row);
    const turn = typeof rawTurn.from === 'number' && typeof rawTurn.to === 'number' ? { label: 'engine.advance', logicalStart: rawTurn.from, logicalEnd: rawTurn.to, wallMs: rawTurn.wallMs, cpuMs: atPath(rawTurn, 'cpu.totalMs'), userMs: atPath(rawTurn, 'cpu.userMs'), systemMs: atPath(rawTurn, 'cpu.systemMs') } : rawTurn;
    if (turn.label === 'engine.advance' && typeof turn.logicalEnd === 'number' && turn.logicalEnd <= manifest.boundary.time) result.turns.push(turn);
    const samples = row.samples ? array(row.samples) : row.memorySamples ? array(row.memorySamples) : [row.memory ?? row];
    for (const sample of samples) {
      const memory = object(sample);
      if (typeof memory.rss === 'number' && typeof memory.heapUsed === 'number' && admitted(path, memory.logicalAt)) result.memory.push(memory);
    }
  };
  for (const path of paths) {
    const name = path.split('/').at(-1)!;
    if (/^block-\d+\.json$/.test(name)) { result.sources.push(relative(directory, path)); }
    else if (name === 'ended.json' && path.includes('/attempts/')) result.attempts.push({ ...object(await optional(path)), attemptId: path.match(/\/attempts\/([^/]+)\//)?.[1], evidence: relative(directory, path) });
    else if (/^turns-\d+\.json$/.test(name)) {
      for (const raw of array(await optional(path))) {
        const turn = object(raw), end = number(turn.to);
        if (end !== null && admitted(relative(directory, path), end)) result.turns.push({ label: 'engine.advance', logicalStart: turn.from, logicalEnd: turn.to,
          wallMs: turn.wallMs, userMs: atPath(turn, 'cpu.userMs'), systemMs: atPath(turn, 'cpu.systemMs'), cpuMs: atPath(turn, 'cpu.totalMs'), source: 'runner07' });
      }
    } else if (name.endsWith('.jsonl') || name.endsWith('.jsonl.gz')) {
      // Downloadable audit bundles retain compressed raw streams. Prefer the
      // original when both representations exist, rather than double-counting.
      if (name.endsWith('.jsonl.gz') && paths.includes(path.slice(0, -3))) continue;
      let line = 0;
      const input = createReadStream(path), decoded = name.endsWith('.gz') ? input.pipe(createGunzip()) : input;
      const stream = createInterface({ input: decoded, crlfDelay: Infinity });
      for await (const text of stream) {
        line++; if (!text.trim()) continue;
        try { ingest(JSON.parse(text), relative(directory, path)); }
        catch (error) { result.issues.push({ type: 'UNREADABLE_DIAGNOSTIC_LINE', source: relative(directory, path), line, error: error instanceof Error ? error.message : String(error) }); }
      }
      result.sources.push(relative(directory, path));
    }
  }
  return result;
}

export async function writeAuditReports08(directory: string, destination: string) {
  await mutableReportOutput(join(destination, 'audit-summary.json')); await mkdir(destination, { recursive: true });
  const collected = await collectAudit08(directory), { manifest, blocks } = collected;
  const auditConfiguration = object(await optional(join(directory, 'audit-config.json')));
  const behaviorAnalysis = object(await optional(join(destination, 'behavior-analysis.json')));
  const behaviorCases = object(await optional(join(destination, 'behavior-cases.json')));
  const performanceAnalysis = object(await optional(join(destination, 'performance-analysis.json')));
  const persistenceAnalysis = object(await optional(join(destination, 'persistence-analysis.json')));
  const reconstructedDomains = object(await optional(join(destination, 'domain-metrics.json')));
  const prefixProof = object(await optional(join(destination, 'prefix-equivalence.json')));
  const finalReadback = object(await optional(join(destination, 'final60-readback.json')));
  const recovery10 = object(await optional(join(destination, 'recovery-10-to-11.json')));
  const recovery50 = object(await optional(join(destination, 'recovery-50-to-51.json')));
  const ctsControl = object(await optional(join(destination, 'cts-control-summary.json')));
  const write = (name: string, value: unknown) => writeFile(join(destination, name), `${JSON.stringify(value, null, 2)}\n`);
  const text = (name: string, value: string) => writeFile(join(destination, name), value.trim() + '\n');
  const targetDays = manifest.config.durationMinutes / 1440, completeDays = Math.floor(manifest.completedDays);
  const hours = [...collected.hours.values()].sort((a, b) => a.at - b.at);
  const turns = [...new Map(collected.turns.map(row => [`${row.logicalStart}:${row.logicalEnd}`, row])).values()];
  const daily: RecordValue[] = [];
  for (let day = 0; day <= targetDays; day++) {
    const block = blocks.get(day), raw = block?.row, socioeconomic = object(raw?.metrics);
    const at = manifest.startTime + day * 1440;
    const dayTurns = turns.filter(row => (metric(row, 'logicalEnd') ?? Infinity) > at - 1440 && (metric(row, 'logicalEnd') ?? Infinity) <= at);
    const profiles = collected.profiles.filter(row => row.day === day);
    const dayHours = hours.filter(row => row.at > at - 1440 && row.at <= at);
    const samples = collected.memory.filter(row => (metric(row, 'logicalAt') ?? Infinity) > at - 1440 && (metric(row, 'logicalAt') ?? Infinity) <= at);
    const markets = array(socioeconomic.markets);
    const previous = blocks.get(day - 1)?.row;
    daily.push({ day, logicalAt: at, status: block ? 'CONFIRMED' : day > completeDays ? 'NOT_RUN' : 'NOT_MEASURED',
      residents: metric(socioeconomic, 'residents'), hungerMean: metric(socioeconomic, 'needs.meanHunger'), hungerAtLeast90: metric(socioeconomic, 'needs.hungerAtLeast90'),
      jobs: metric(socioeconomic, 'jobs'), unemployed: metric(socioeconomic, 'unemployed'), allCitizens: metric(socioeconomic, 'allCitizens'), archivedDead: metric(socioeconomic, 'archivedDead'),
      housingOccupants: metric(socioeconomic, 'housingOccupants'), housingCapacity: metric(socioeconomic, 'housingCapacity'), citizenCashMedianCents: metric(socioeconomic, 'citizenCashMedian'),
      producedFoodCumulative: metric(socioeconomic, 'life.produced'), consumedFoodCumulative: metric(socioeconomic, 'life.consumed'),
      producedFoodInterval: raw && previous && metric(socioeconomic, 'life.produced') !== null && metric(previous, 'metrics.life.produced') !== null ? metric(socioeconomic, 'life.produced')! - metric(previous, 'metrics.life.produced')! : null,
      retailBread: raw ? sum(markets.map(row => metric(row, 'bread'))) : null, retailFlour: raw ? sum(markets.map(row => metric(row, 'flour'))) : null,
      householdNutritionAtBoundary: dayHours.find(row => row.at === at) ? sum(Object.values(dayHours.find(row => row.at === at)!.regions).map(row => row.householdNutrition)) : null,
      businessCount: metric(socioeconomic, 'economy.businessCount'), businessStarts: metric(socioeconomic, 'economy.stats.openings'), businessClosures: metric(socioeconomic, 'economy.stats.closures'),
      foodDesiredUnitsPerDay: metric(socioeconomic, 'economy.desiredFoodPerDay'), foodPotentialUnitsPerDay: metric(socioeconomic, 'economy.potentialFoodPerDay'), foodEffectiveDemandUnitsPerDay: metric(socioeconomic, 'economy.effectiveDemand'),
      businessesOperating: metric(socioeconomic, 'economy.statuses.operating'), ovens: metric(socioeconomic, 'economy.installedOvens'),
      engineCpuMs: dayTurns.length ? sum(dayTurns.map(row => metric(row, 'cpuMs'))) : null,
      engineWallMs: dayTurns.length ? sum(dayTurns.map(row => metric(row, 'wallMs'))) : null, measuredTurns: dayTurns.length,
      turnMedianMs: quantile(dayTurns.map(row => metric(row, 'wallMs')).filter((x): x is number => x !== null), .5),
      turnP95Ms: quantile(dayTurns.map(row => metric(row, 'wallMs')).filter((x): x is number => x !== null), .95),
      turnP99Ms: dayTurns.length >= 100 ? quantile(dayTurns.map(row => metric(row, 'wallMs')).filter((x): x is number => x !== null), .99) : null,
      turnMaxMs: maximum(dayTurns.map(row => metric(row, 'wallMs'))),
      sampledPeakRssBytes: maximum([...samples.map(row => metric(row, 'rss')), ...profiles.map(row => metric(row, 'memory.sampledPeak.rss')), metric(raw, 'memory.rss')]),
      processLifetimeMaxRssBytes: maximum(profiles.map(row => metric(row, 'memory.processLifetimeMaxRssBytes'))),
      saveBytes: metric(raw, 'boundary.portableBytes'), schedulerPending: metric(raw, 'schedulerPending'), integrityErrorsAtBoundary: block ? 0 : null,
      hourlySamples: dayHours.length, sha256: atPath(raw, 'boundary.portableSha256') ?? null, evidence: block?.path ?? null,
    });
  }
  const hourly: RecordValue[] = hours.map(row => ({ at: row.at, elapsedDays: (row.at - manifest.startTime) / 1440, hourOfDay: row.minuteOfDay / 60,
    residents: row.residents, meanHunger: row.needs.storedHunger.mean, medianHunger: row.needs.storedHunger.median, hungerP90: row.needs.storedHunger.p90,
    hungerP95: row.needs.storedHunger.p95, hungerMax: row.needs.storedHunger.max, hungerAtLeast50: row.needs.storedHunger.atLeast50,
    hungerAtLeast70: row.needs.storedHunger.atLeast70, hungerAtLeast90: row.needs.storedHunger.atLeast90,
    projectedHungerMean: row.needs.projectedHunger.mean, projectedHungerAtLeast90: row.needs.projectedHunger.atLeast90,
    energyMean: row.needs.energy.mean, sleeping: row.activity.sleeping ?? 0, eating: row.activity.eating ?? 0, working: row.activity.working ?? 0, walking: row.activity.walking ?? 0,
    consumedFoodUnits: row.interval.consumedFoodUnits, foodPurchases: row.interval.foodPurchases, completedRoutineAttempts: row.interval.completedRoutineAttempts,
    failedRoutineAttempts: row.interval.failedRoutineAttempts, hungryWithOwnedMeal: row.conflicts.hungryWithOwnedMeal, hungryWithAffordableOpenFood: row.conflicts.hungryCanAffordOpenFood,
    hungryWithClosedRetailFood: row.conflicts.hungryWithClosedRetailFood, hungryWithoutRetailFood: row.conflicts.hungryWithoutRetailFood,
    hungryCannotAffordOpenFood: row.conflicts.hungryCannotAffordOpenFood, criticalEndpointHoursMax: row.needs.consecutiveHourlyEndpointCriticalHours.max,
    minutesSinceObservedMealMax: row.needs.minutesSinceObservedRoutineMeal.max }));
  const windows = Array.from({ length: Math.ceil(targetDays / 10) }, (_, index) => {
    const start = index * 10 + 1, end = Math.min(targetDays, start + 9), rows = daily.filter(row => Number(row.day) >= start && Number(row.day) <= end && row.status === 'CONFIRMED');
    const windowTurns = turns.filter(row => (metric(row, 'logicalEnd') ?? Infinity) > manifest.startTime + (start - 1) * 1440 && (metric(row, 'logicalEnd') ?? Infinity) <= manifest.startTime + end * 1440);
    const walls = windowTurns.map(row => metric(row, 'wallMs')).filter((x): x is number => x !== null);
    return { startDay: start, endDay: end, completedDays: rows.length, measuredTurns: walls.length, engineCpuMs: sum(rows.map(row => metric(row, 'engineCpuMs'))), engineWallMs: sum(rows.map(row => metric(row, 'engineWallMs'))),
      medianDayCpuMs: quantile(rows.map(row => metric(row, 'engineCpuMs')).filter((x): x is number => x !== null), .5), medianTurnMs: quantile(walls, .5), p95TurnMs: quantile(walls, .95), p99TurnMs: walls.length >= 100 ? quantile(walls, .99) : null, maxTurnMs: maximum(walls),
      meanResidents: mean(rows.map(row => metric(row, 'residents'))), meanHungerAtBoundary: mean(rows.map(row => metric(row, 'hungerMean'))), sampledRssPeakBytes: maximum(rows.map(row => metric(row, 'sampledPeakRssBytes'))), firstSaveBytes: rows[0]?.saveBytes ?? null, lastSaveBytes: rows.at(-1)?.saveBytes ?? null };
  });
  const hourlyProfile = Array.from({ length: 24 }, (_, hour) => {
    const rows = hourly.filter(row => row.hourOfDay === hour);
    return { hour, samples: rows.length, meanHunger: mean(rows.map(row => metric(row, 'meanHunger'))), meanCriticalResidents: mean(rows.map(row => metric(row, 'hungerAtLeast90'))),
      meanSleeping: mean(rows.map(row => metric(row, 'sleeping'))), meanWorking: mean(rows.map(row => metric(row, 'working'))), meals: sum(rows.map(row => metric(row, 'consumedFoodUnits'))),
      failedMealAttempts: sum(rows.map(row => metric(row, 'failedRoutineAttempts'))) };
  });
  const economy = [...blocks.entries()].sort(([a], [b]) => a - b).map(([day, block]) => ({ day, at: metric(block.row, 'boundary.time'), life: object(atPath(block.row, 'metrics.life')), foodBusinesses: object(atPath(block.row, 'metrics.economy')), markets: array(atPath(block.row, 'metrics.markets')), transport: object(atPath(block.row, 'metrics.transport')), medianCitizenCashCents: metric(block.row, 'metrics.citizenCashMedian'), evidence: block.path }));
  const populationSocial = [...blocks.entries()].sort(([a], [b]) => a - b).map(([day, block]) => ({ day, at: metric(block.row, 'boundary.time'), residents: metric(block.row, 'metrics.residents'), allCitizenIdentities: metric(block.row, 'metrics.allCitizens'), humanArchivedDead: metric(block.row, 'metrics.archivedDead'), jobs: metric(block.row, 'metrics.jobs'), unemployed: metric(block.row, 'metrics.unemployed'), housingOccupants: metric(block.row, 'metrics.housingOccupants'), housingCapacity: metric(block.row, 'metrics.housingCapacity'), demography: object(atPath(block.row, 'metrics.demography')), social: object(atPath(block.row, 'metrics.social')), autonomy: object(atPath(block.row, 'metrics.autonomy')), ecologyDistinctFromHumans: object(atPath(block.row, 'metrics.ecology')), evidence: block.path }));
  const phaseCosts: Record<string, { calls: number; wallMs: number; cpuMs: number; userMs: number; systemMs: number }> = {};
  const operationCounts: Record<string, number> = {}, eventCounts: Record<string, number> = {}, confirmedCommands: Record<string, number> = {};
  const populationOperations: Record<string, { count: number; totalMs: number; maximumMsSinceAttachment: number }> = {};
  const brainOperations: Record<string, Record<string, { count: number; totalMs: number; maximumMsSinceAttachment: number }>> = {};
  const commandProposalsByResolver: Record<string, Record<string, number>> = {};
  const taskCosts: Record<string, { executions: number; wallMs: number; maximumWallMsSinceAttachment: number }> = {}, resolverCosts: Record<string, { calls: number; inclusiveWallMs: number; exclusiveWallMs: number; accepted: number; rejected: number }> = {};
  for (const row of collected.profiles) {
    for (const [key, count] of Object.entries(object(atPath(row, 'operationalDelta.operationCounts')))) operationCounts[key] = (operationCounts[key] ?? 0) + (number(count) ?? 0);
    for (const [key, count] of Object.entries(object(atPath(row, 'operationalDelta.events')))) eventCounts[key] = (eventCounts[key] ?? 0) + (number(count) ?? 0);
    const addOperations = (target: typeof populationOperations, input: unknown) => { for (const [key, cost] of Object.entries(object(input))) { const current = target[key] ??= { count: 0, totalMs: 0, maximumMsSinceAttachment: 0 }; current.count += metric(cost, 'count') ?? 0; current.totalMs += metric(cost, 'totalMs') ?? 0; current.maximumMsSinceAttachment = Math.max(current.maximumMsSinceAttachment, metric(cost, 'maxMs') ?? 0); } };
    addOperations(populationOperations, atPath(row, 'operationalDelta.population.operations'));
    for (const [brain, costs] of Object.entries(object(atPath(row, 'operationalDelta.population.brains')))) addOperations(brainOperations[brain] ??= {}, costs);
    for (const [label, cost] of Object.entries(object(row.phases))) {
      const current = phaseCosts[label] ??= { calls: 0, wallMs: 0, cpuMs: 0, userMs: 0, systemMs: 0 };
      for (const key of ['calls', 'wallMs', 'cpuMs', 'userMs', 'systemMs'] as const) current[key] += metric(cost, key) ?? 0;
    }
    for (const [kind, cost] of Object.entries(object(atPath(row, 'operationalDelta.scheduler.byKind')))) {
      const current = taskCosts[kind] ??= { executions: 0, wallMs: 0, maximumWallMsSinceAttachment: 0 };
      current.executions += metric(cost, 'count') ?? 0; current.wallMs += metric(cost, 'totalMs') ?? 0;
      current.maximumWallMsSinceAttachment = Math.max(current.maximumWallMsSinceAttachment, metric(cost, 'maxMs') ?? 0);
    }
    for (const [kind, cost] of Object.entries(object(atPath(row, 'operationalDelta.resolver')))) {
      const proposals = commandProposalsByResolver[kind] ??= {}; for (const [command, count] of Object.entries(object(atPath(cost, 'commands')))) proposals[command] = (proposals[command] ?? 0) + (number(count) ?? 0);
      const current = resolverCosts[kind] ??= { calls: 0, inclusiveWallMs: 0, exclusiveWallMs: 0, accepted: 0, rejected: 0 };
      for (const key of ['calls', 'inclusiveWallMs', 'exclusiveWallMs', 'accepted', 'rejected'] as const) current[key] += metric(cost, key) ?? 0;
    }
  }
  Object.assign(confirmedCommands, hours.at(-1)?.cumulative.commandCounts ?? {});
  const topTasks = Object.entries(taskCosts).sort((a, b) => b[1].wallMs - a[1].wallMs), actorCases = [...collected.actorCases.values()].sort((a, b) => b.criticalEndpoints - a.criticalEndpoints || a.id.localeCompare(b.id));
  const first = daily.find(row => row.status === 'CONFIRMED'), last = daily.filter(row => row.status === 'CONFIRMED').at(-1);
  const selectedAttemptResults = collected.attempts.filter(row => typeof row.attemptId === 'string' && collected.admittedAttempts[row.attemptId]);
  const criticalEndpoints = sum(hourly.map(row => metric(row, 'hungerAtLeast90'))), ownedFoodEndpoints = sum(hourly.map(row => metric(row, 'hungryWithOwnedMeal'))), affordableEndpoints = sum(hourly.map(row => metric(row, 'hungryWithAffordableOpenFood'))), closedEndpoints = sum(hourly.map(row => metric(row, 'hungryWithClosedRetailFood'))), noStockEndpoints = sum(hourly.map(row => metric(row, 'hungryWithoutRetailFood')));
  const anomalies: AuditAnomaly[] = [];
  if (manifest.status.startsWith('FAILED_')) anomalies.push({ id: 'AUD08-RUN', severity: manifest.status === 'FAILED_INTEGRITY' ? 'CRÍTICO' : 'ALTO', status: 'confirmado', category: 'execução', symptom: `O ensaio terminou com ${manifest.status}.`, evidence: collected.attempts, hypothesis: 'Consultar o erro original; o estado não determina sozinho a causa.', interpretation: 'A última fronteira confirmada permanece distinta do alvo previsto.' });
  if (collected.issues.length) anomalies.push({ id: 'AUD08-TELEMETRY', severity: 'MÉDIO', status: 'confirmado', category: 'infraestrutura de auditoria', symptom: 'Há linhas ilegíveis ou endpoints de observação em conflito.', evidence: collected.issues, hypothesis: 'Possível escrita parcial, repetição ou problema do observador; não se atribui automaticamente à engine.', interpretation: 'Resultados incompletos da telemetria exigem consulta dos dados originais.' });
  if ((criticalEndpoints ?? 0) > 0) anomalies.push({ id: 'AUD08-HUNGER', severity: 'ALTO', status: 'confirmado', category: 'resultado comportamental/económico', symptom: 'Foram observados residentes com fome>=90.', evidence: { criticalHourlyResidentEndpoints: criticalEndpoints, withOwnedFood: ownedFoodEndpoints, withAffordableOpenRetail: affordableEndpoints, withClosedRetail: closedEndpoints, withoutRetailStock: noStockEndpoints }, hypothesis: 'Oferta, acesso, horário e preservação de ações podem coexistir. Os endpoints não demonstram uma causa única.', interpretation: 'Confirma um resultado negativo; não confirma, por si, defeito técnico ou duração exata entre observações.' });
  const behaviorSymptoms: Record<string, string> = {
    'aggregate-night-owned-food': 'Adiamento noturno de refeições apesar de alimento próprio disponível; depois observa-se consumo e redução de fome.',
    'flood-access-without-private-reserves': 'Inundação, abrigo e ausência de reservas domésticas coexistem com fome extrema; stock regional financiável não torna a compra fisicamente elegível.',
    'persistent-monetary-exclusion-active-retries': 'Um residente desempregado e sem saldo permanece semanas sem consumo observado, enquanto renova atividades e tentativas falhadas.',
    'second-persistent-poverty-case': 'Um segundo residente, noutra região, repete privação monetária persistente e tentativas de refeição sem progresso.',
    'brief-food-production-versus-meal': 'Há uma ação breve de produção essencial antes da refeição do próprio trabalhador; o consumo seguinte ocorre, e o padrão não domina a fome da cidade.',
  };
  for (const candidate of array(behaviorAnalysis.casesSummary)) {
    const finding = object(candidate); if (finding.type === 'continuity-example-with-regular-meals') continue; if (typeof finding.id !== 'string' || typeof finding.finding !== 'string') continue;
    anomalies.push({ id: `AUD08-${finding.id}`, severity: ['CRÍTICO', 'ALTO', 'MÉDIO', 'BAIXO'].includes(String(finding.severity)) ? finding.severity as AuditAnomaly['severity'] : 'MÉDIO', status: 'confirmado', category: 'mecanismo comportamental observado', symptom: behaviorSymptoms[String(finding.type)] ?? finding.finding, evidence: { reference: 'behavior-cases.json', caseId: finding.id, actors: finding.actors, originalFinding: finding.finding }, hypothesis: 'A conclusão e os limites causais deste caso estão em behavior-analysis.json; não se infere prevalência populacional da amostra.', interpretation: 'Confirma o padrão descrito, não um bug técnico nem uma justificação para recursos gratuitos.' });
  }
  const initialSize = metric(first, 'saveBytes'), finalSize = metric(last, 'saveBytes'), growth = initialSize && finalSize ? finalSize / initialSize : null;
  if (growth !== null && growth > 2) anomalies.push({ id: 'AUD08-GROWTH', severity: 'ALTO', status: 'confirmado', category: 'persistência', symptom: `O save portátil cresceu ${fmt(growth)} vezes entre as fronteiras observadas.`, evidence: { initialBytes: initialSize, finalBytes: finalSize }, hypothesis: 'História/recibos/contabilidade e outros estados acumulados são candidatos; crescimento legítimo de dados não é prova de fuga de memória.', interpretation: 'Atribuir estruturas exige os testes isolados de carga e composição dos checkpoints.' });
  const firstWindow = windows.find(row => row.completedDays), lastWindow = [...windows].reverse().find(row => row.completedDays);
  const before = firstWindow?.medianDayCpuMs, after = lastWindow?.medianDayCpuMs;
  if (before && after && after / before > 1.5) anomalies.push({ id: 'AUD08-CPU-TREND', severity: 'ALTO', status: 'provável', category: 'desempenho', symptom: `A mediana de CPU/dia na última janela é ${fmt(after / before)} vezes a primeira.`, evidence: { firstWindow, lastWindow }, hypothesis: 'É necessário separar carga efetiva, história, validação e GC. Janelas distintas não são um benchmark de causalidade controlada.', interpretation: 'Degradação observada não identifica isoladamente o subsistema responsável.' });
  if ((metric(performanceAnalysis, 'earlyLateChanges.attemptCpuPercent') ?? 0) > 50) anomalies.push({ id: 'AUD08-PERSISTENCE-COST', severity: 'ALTO', status: 'confirmado', category: 'CPU e persistência',
    symptom: 'O custo total das tentativas cresceu muito mais que o avanço lógico.',
    evidence: { file: 'performance-analysis.json', changesPercent: performanceAnalysis.earlyLateChanges, phases: performanceAnalysis.profilePhaseTotals },
    hypothesis: 'Mais dados canónicos são percorridos, validados e preparados durante checkpoint/hash. A atribuição por fase demonstra custo; não identifica uma função CPU exclusiva nem prova leak.',
    interpretation: 'Comparar as seis janelas com a mesma infraestrutura e separar os custos de observação/persistência dos turnos. Não atribuir todo o aumento à inteligência dos NPCs.' });
  const caseDetails = new Map(array(behaviorCases.cases).map(value => { const row = object(value); return [String(row.id), row] as const; }));
  for (const anomaly of anomalies) {
    const detail = caseDetails.get(anomaly.id.replace('AUD08-', ''));
    const timeline = detail ? array(detail.timeline).map(object) : [];
    const times = timeline.map(row => number(row.at)).filter((at): at is number => at !== null);
    const from = times.length ? Math.min(...times) : manifest.startTime, to = times.length ? Math.max(...times) : manifest.boundary.time;
    anomaly.logicalWindow = { from, to, firstElapsedDay: (from - manifest.startTime) / 1440, lastElapsedDay: (to - manifest.startTime) / 1440 };
    anomaly.entities = detail?.actors ?? (anomaly.id === 'AUD08-GROWTH' ? ['world.transactions', 'world.life.development.receipts'] : 'Agregado do ensaio; ver evidência específica.');
    anomaly.frequency = detail ? { selectedTimelinePoints: timeline.length, finalObservedCounters: timeline.at(-1)?.observed ?? null, sampleIsProbabilityEstimate: false } : anomaly.evidence;
    anomaly.context = detail ? String(detail.interpretation ?? anomaly.interpretation) : anomaly.interpretation;
    anomaly.reproducibility = detail ? 'Recalcular a partir dos JSONL e referências ficheiro/linha de behavior-cases.json; as regras relevantes estão citadas no caso. Uma observação não equivale a intervenção causal.' : 'Reexecutar o coletor sobre a mesma cadeia confirmada. Replays de checkpoints só certificam os intervalos identificados nos respetivos relatórios.';
    if (detail) anomaly.evidence = { ...object(anomaly.evidence), timelineSources: timeline.map(row => row.source).filter(Boolean), rules: detail.sourceRules };
    if (anomaly.id === 'AUD08-GROWTH' && metric(persistenceAnalysis, 'payloadGrowthFindings.fractionOfFinalUniqueReferencedPageBytes') !== null) {
      anomaly.hypothesis = 'A leitura seletiva atribui o crescimento sobretudo ao ledger e aos recibos de development, mantendo 3.001 atores (incluindo jogador). São dados canónicos, não caches descartáveis.';
      anomaly.evidence = { ...object(anomaly.evidence), file: 'persistence-analysis.json', findings: persistenceAnalysis.payloadGrowthFindings };
    }
  }
  const overdueTaskEndpoints = hours.filter(row => row.scheduler.next && row.scheduler.next.dueAt < row.at);
  const case03 = object(array(behaviorCases.cases).find(value => object(value).id === 'BEH-03'));
  const poorLast = object(array(case03.timeline).at(-1));
  const case02 = object(array(behaviorCases.cases).find(value => object(value).id === 'BEH-02'));
  const floodedCritical = maximum(array(case02.aggregateTimeline).map(row => metric(row, 'regions.wetland.hungerAtLeast90')));
  const selectedCounts = object(array(atPath(persistenceAnalysis, 'selectedCanonicalContainerCounts.results')).find(value => metric(value, 'day') === targetDays));
  const finalFields = object(selectedCounts.fields), transactionCount = metric(finalFields['world.transactions'], 'count'), receiptCount = metric(finalFields['world.life.development.receipts'], 'count');
  const lateSampleCategories = object(atPath(recovery50, 'cpuSampling.summary.categories'));
  const latePropertyShare = number(lateSampleCategories['property.housing.construction']) !== null && metric(recovery50, 'cpuSampling.summary.sampledDurationMs')
    ? Number(lateSampleCategories['property.housing.construction']) / metric(recovery50, 'cpuSampling.summary.sampledDurationMs')! * 100 : null;
  const recommendations = [
    { id: 'R08-01', priority: 'P0 apenas perante nova falha crítica', category: 'Correções críticas e integridade',
      problem: 'Não foi demonstrada corrupção ou duplicação nas invariantes verificadas. O principal risco da próxima fase é perder estas garantias ao mexer em persistência ou retries.',
      evidence: { fullDays: manifest.completedDays, dailyBoundaries: daily.filter(row => row.status === 'CONFIRMED').length, matchedHistoricalPrefixBoundaries: prefixProof.matchedBoundaries ?? null, prefixStatus: prefixProof.status ?? null, finalReadback: finalReadback.status ?? null, intermediateReplay: recovery10.status ?? null, lateReplay: recovery50.status ?? null },
      evidenceFiles: ['prefix-equivalence.json', 'final60-readback.json', 'recovery-10-to-11.json', 'recovery-50-to-51.json'],
      probableCause: 'Nenhuma causa crítica foi encontrada nesta amostra; não há justificação para uma correção preventiva de regras da engine.',
      expectedBenefit: 'Preservar igualdade integral de estado, RNG, scheduler, dinheiro, bens, contratos, identidades e recibos.',
      risk: 'Uma mudança sem estas comparações pode duplicar efeitos ou tornar saves antigos ilegíveis.', effort: 'Baixo para conservar os testes; variável se surgir falha real.',
      validationGoal: 'Todas as futuras alterações devem conservar invariantes e provas de recuperação. Uma falha crítica nova ganha prioridade P0 com estado recuperável e reprodução mínima.' },
    { id: 'R08-02', priority: 'P1', category: 'RAM e dados persistentes',
      problem: `O save passou de ${fmt(initialSize, 0)} a ${fmt(finalSize, 0)} bytes (${fmt(growth)}×). Foram identificados ${fmt(transactionCount, 0)} registos financeiros e ${fmt(receiptCount, 0)} recibos; ledger+recibos ocupam ${fmt((metric(persistenceAnalysis, 'payloadGrowthFindings.fractionOfFinalUniqueReferencedPageBytes') ?? 0) * 100)}% dos bytes de páginas finais.`,
      evidence: { finalTransactionCount: transactionCount, finalReceiptCount: receiptCount, actorCountStable: atPath(persistenceAnalysis, 'payloadGrowthFindings.developmentActorCountStable'), payload: persistenceAnalysis.payloadGrowthFindings, maxRssBytes: maximum(selectedAttemptResults.map(row => metric(row, 'processMaxRssBytes'))) },
      evidenceFiles: ['persistence-analysis.json', 'persistence-analysis.md', 'daily-metrics.csv'],
      probableCause: 'Acumulação canónica confirmada no ledger e nos recibos, com atores estáveis; picos de materialização e retenção do runtime coexistem. Não é prova de fuga de memória.',
      expectedBenefit: 'Consolidação durável segura, consulta seletiva e eventual uso controlado do arquivo existente podem reduzir armazenamento, leitura e picos sem apagar história necessária.',
      risk: 'Apagar recibos pode reaplicar XP/personalidade ou efeitos económicos; descarregar história pode perder dependências e auditoria. Não tratar recibos como cache.', effort: 'Alto: desenho de consolidação, migração e testes de equivalência.',
      validationGoal: 'Comparar estados compactados/não compactados sob as mesmas ações e demonstrar idempotência, save/load e futuros iguais; medir bytes, CPU e RSS sem GC forçado normal.' },
    { id: 'R08-03', priority: 'P1', category: 'Rotinas e necessidades',
      problem: `O caso npc-00213 termina com ${fmt(poorLast.cashCents, 0)} cêntimos, ${fmt(metric(poorLast, 'observed.failedMeals'), 0)} tentativas de refeição falhadas e ${fmt((manifest.boundary.time - (metric(poorLast, 'observed.lastMealAt') ?? manifest.boundary.time)) / 1440)} dias desde o último consumo observado. Há execução repetida, não uma tarefa congelada.`,
      evidence: { caseId: 'BEH-03', actor: 'npc-00213', comparisonCase: 'BEH-04', lastObservedAt: poorLast.at, cashCents: poorLast.cashCents, failedMeals: metric(poorLast, 'observed.failedMeals'), lastMealAt: metric(poorLast, 'observed.lastMealAt'), pairedMorning: behaviorAnalysis.pairedMorningComparison },
      evidenceFiles: ['behavior-cases.json#BEH-03', 'behavior-cases.json#BEH-04', 'behavior-analysis.json', 'report-03-routines.md'],
      probableCause: 'Escolher comer por necessidade não garante recursos para concluir. A adaptação após falha e objetivos de sobrevivência/emprego não resolvem o caso observado. Regras de noite e perigo explicam outros atrasos, não toda a privação.',
      expectedBenefit: 'Distinguir uma refeição pendente de20minutos de semanas sem consumo; reconsiderar um plano quando o próprio ator observa que não tem meios, usando oportunidades reais.',
      risk: 'Aumentar salários, baixar preços ou forçar emprego/refeição esconderia pobreza legítima. Alterar todos os scores a partir de um caso pode prejudicar sono e trabalho.', effort: 'Médio a alto, começando por reproduções dos dois atores.',
      validationGoal: 'Preservar o cenário sem recursos e provar ausência de comida/dinheiro gratuitos. Em cenários com alternativa real, medir adaptação e retries sem progresso, além dos pares07h→08h.' },
    { id: 'R08-04', priority: 'P1', category: 'CPU e persistência',
      problem: `Checkpoint custou ${fmt((phaseCosts.checkpointMs?.cpuMs ?? 0) / 60000)} min CPU e hash/exportação ${fmt((phaseCosts.hashAndExportMs?.cpuMs ?? 0) / 60000)} min CPU. O avanço último/primeiro período mudou ${fmt(metric(performanceAnalysis, 'earlyLateChanges.advanceCpuMs'))}%, enquanto a CPU total das tentativas mudou ${fmt(metric(performanceAnalysis, 'earlyLateChanges.attemptCpuPercent'))}%.`,
      evidence: { checkpoint: phaseCosts.checkpointMs, export: phaseCosts.hashAndExportMs, windowChanges: performanceAnalysis.earlyLateChanges, largestTask: topTasks[0], lateReplayPropertySamplePercent: latePropertyShare, lateReplayScope: atPath(recovery50, 'cpuSampling.scope') },
      evidenceFiles: ['performance-analysis.json', 'performance-windows.json', 'subsystem-costs.json', 'recovery-50-to-51.json'],
      probableCause: `Há mais dados a preparar/validar/gravar. Na sonda V8 separada50→51, propriedade/habitação/construção soma ${fmt(latePropertyShare)}% da duração amostrada, com frames de validação; isso não é uma atribuição de CPU exclusiva dos60dias.`,
      expectedBenefit: 'Reduzir passagens, cópias e regravações demonstradas; perfilar população/mobilidade/rendas sem omitir decisões. Estudar cadência de checkpoints e percursos incrementais mantendo hashes diários.',
      risk: 'Batching ou validação seletiva incorretos podem aceitar estado inválido. Não remover validação de transações ou generalizar uma única sonda.', effort: 'Médio a alto; primeiro benchmarks equivalentes de writer/validação.',
      validationGoal: 'Separar avanço, observação, validação, hash, checkpoint e load; comparar o mesmo payload/seed/ações, conservar resultados desfavoráveis e exigir estado futuro integralmente equivalente.' },
    { id: 'R08-05', priority: 'P2', category: 'Scheduler e reagendamento',
      problem: `${overdueTaskEndpoints.length} endpoints tinham a próxima tarefa antes do relógio confirmado. A fila diária ficou entre ${fmt(Math.min(...daily.map(row => metric(row, 'schedulerPending')).filter((x): x is number => x !== null)), 0)} e ${fmt(maximum(daily.map(row => metric(row, 'schedulerPending'))), 0)} tarefas. Estes dados não apontam para starvation global da fila, mas há retries ativos sem mudança de meios.`,
      evidence: { overdueNextTaskEndpoints: overdueTaskEndpoints.length, sampledCase: 'BEH-03', actorRoutineUpdatesAtEnd: metric(poorLast, 'observed.routineUpdates'), finalQueue: last?.schedulerPending },
      evidenceFiles: ['behavior-cases.json#BEH-03', 'hourly-needs.csv', 'daily-metrics.csv', 'subsystem-costs.json'],
      probableCause: 'Um plano impossível pode ser escolhido novamente e executado corretamente pelo scheduler. A fila futura e atividades longas não são, só por si, bugs.',
      expectedBenefit: 'Acordar/reavaliar conforme mudanças realmente relevantes de recursos ou conhecimento; evitar trabalho inútil mantendo oportunidades e consequências pendentes.',
      risk: 'Backoff indiscriminado, intervalos maiores ou reordenação temporal podem perder reações importantes e mudar causalidade.', effort: 'Médio, com testes de wakeup e fronteiras temporais.',
      validationGoal: 'Provar que novas informações/recursos despertam o ator no momento certo, mantendo determinismo e ações em curso. Não substituir o scheduler sem evidência de defeito.' },
    { id: 'R08-06', priority: 'P2', category: 'Economia, distribuição e acesso físico',
      problem: `O casoBEH-02 observa até ${fmt(floodedCritical, 0)} moradores de wetland críticos durante inundação, sem reservas domésticas, apesar de alimento regional financiável. O outro extremo é falta de dinheiro com stock presente. Oferta agregada não resolve ambos.`,
      evidence: { caseIds: ['BEH-01', 'BEH-02', 'BEH-03'], wetlandCriticalObserved: floodedCritical, access: { closedEndpoints, noStockEndpoints, affordableEndpoints }, dailyDomains: '61 fronteiras seletivas, sem inferir presença produtiva24h a partir de07h' },
      evidenceFiles: ['behavior-cases.json#BEH-02', 'domain-metrics.json', 'economy.json', 'domain-analysis.md'],
      probableCause: 'Perigo/restrições físicas, ausência de reservas, horários e acesso monetário mudam a restrição dominante. Expansão física e stock não demonstram procura financiável ou lucro.',
      expectedBenefit: 'Orientar compras/reservas e decisões empresariais por informação e recursos reais; analisar barreiras de financiamento/logística antes de aumentar capacidade.',
      risk: 'Reservas omniscientes, comida gratuita ou preços forçados mascarariam crises. Máquinas constantes não provam expansão inútil: as obras de forestry aumentaram armazenamento.', effort: 'Médio; casos controlados por restrição e desenho económico.',
      validationGoal: 'Manter conservação, frete real e escassez plausível. Separar stock, procura financiável, oportunidade física e compra confirmada; não somar categorias de contexto como causas exclusivas.' },
    { id: 'R08-07', priority: 'P3 / adiado', category: 'Funcionalidades futuras',
      problem: 'Novos sistemas, população maior, mortalidade adicional, gráficos ou CTS generalizado aumentariam complexidade antes de tratar persistência e repetição sem progresso.',
      evidence: { currentRunCtsEnabled: auditConfiguration.canonicalCtsEnabled ?? null, optionalCtsControlStatus: ctsControl.status ?? null, optionalCtsControlPairs: ctsControl.measuredTreatmentPairs ?? null, currentPriorities: ['R08-02', 'R08-03', 'R08-04'] },
      evidenceFiles: ['report-01-executive.md', 'cts-control-summary.json', 'performance-analysis.json', 'persistence-analysis.json', 'behavior-analysis.json'],
      probableCause: 'A complexidade adicional tornaria mais difícil atribuir crescimento, custos e resultados comportamentais; o controlo curto CTS não demonstra benefício geral.',
      expectedBenefit: 'Uma Fase09 com metas verificáveis de integridade, CPU, armazenamento e adaptação, usando estes casos como regressões.',
      risk: 'Adia evolução de produto; não deve apagar consequências económicas emergentes nem transformar ausência de mortalidade em prova de boa nutrição.', effort: 'Decisão de prioridade, sem desenvolvimento nesta fase.',
      validationGoal: 'Definir critérios das correções prioritárias e medi-los antes de autorizar expansão. Android físico, fuga de memória e benefícios gerais de CTS permanecem não certificados.' },
  ];
  const domainRecords = array(reconstructedDomains.records).map(object), firstDomain = domainRecords[0], lastDomain = domainRecords.at(-1);
  const lastSocial = populationSocial.at(-1), lastEconomy = economy.at(-1);
  const industrialFacilities = array(atPath(lastDomain, 'industry.facilities')).map(object);
  const recoveryProofs = [
    { file: 'prefix-equivalence.json', scope: '31 fronteiras históricas0–30, incluindo RNG e scheduler', status: prefixProof.status ?? 'não medido', canonicalHash: null },
    { file: 'final60-readback.json', scope: 'Restauração integral do fim60, sem avanço', status: finalReadback.status ?? 'não medido', canonicalHash: finalReadback.finalPortableSha256 ?? null },
    { file: 'recovery-10-to-11.json', scope: 'Checkpoint10 +24avanços de60min, comparação integral com11', status: recovery10.status ?? 'não medido', canonicalHash: atPath(recovery10, 'final.sha256') ?? atPath(recovery10, 'final.portableSha256') ?? atPath(recovery10, 'final.canonicalSha256') ?? null },
    { file: 'recovery-50-to-51.json', scope: 'Checkpoint50 +24avanços de60min, amostragem CPU separada', status: recovery50.status ?? 'não medido', canonicalHash: atPath(recovery50, 'final.sha256') ?? atPath(recovery50, 'final.portableSha256') ?? atPath(recovery50, 'final.canonicalSha256') ?? null },
  ];
  const summary = { recordedAt: new Date().toISOString(), runStartedAt: manifest.createdAt, runCompletedAt: manifest.updatedAt, status: manifest.status, completedDays: manifest.completedDays, configuredDays: targetDays, initialPopulation: manifest.config.population, finalResidents: last?.residents ?? null,
    source: manifest.source, configuration: manifest.config, auditConfiguration, canonicalBoundary: manifest.boundary, hourlySamples: hours.length, confirmedDailyRows: daily.filter(row => row.status === 'CONFIRMED').length,
    observedActorCases: actorCases.length, phaseProcessCosts: phaseCosts, taskWallCostsOverlapping: taskCosts, resolverWallCostsOverlapping: resolverCosts, largestMeasuredTaskByInclusiveWallTime: topTasks[0] ?? null,
    coverage: { expectedDailyBoundaries: Math.floor(targetDays) + 1, expectedHourlyEndpoints: manifest.config.durationMinutes / 60 + 1,
      fullConfiguredDurationObserved: manifest.completedDays === targetDays && daily.filter(row => row.status === 'CONFIRMED').length === Math.floor(targetDays) + 1 && hours.length === manifest.config.durationMinutes / 60 + 1 && collected.issues.length === 0 },
    admittedAttempts: collected.admittedAttempts, ignoredDiagnosticRows: collected.ignoredDiagnosticRows,
    cpuProcessAttemptsMs: sum(selectedAttemptResults.map(row => metric(row, 'processCpu.totalMs'))), wallProcessAttemptsMs: sum(selectedAttemptResults.map(row => metric(row, 'elapsedMs'))),
    processMaxRssBytes: maximum(selectedAttemptResults.map(row => metric(row, 'processMaxRssBytes'))), initialPortableBytes: initialSize, finalPortableBytes: finalSize, portableGrowthRatio: growth,
    recordedAttemptOutcomes: collected.attempts.map(row => ({ attemptId: row.attemptId, status: row.status, selectedInRecoveryChain: typeof row.attemptId === 'string' && !!collected.admittedAttempts[row.attemptId], evidence: row.evidence })),
    unselectedRecordedAttemptCpuMs: sum(collected.attempts.filter(row => typeof row.attemptId !== 'string' || !collected.admittedAttempts[row.attemptId]).map(row => metric(row, 'processCpu.totalMs'))),
    recoveryProofs, statisticalConvention: 'Derived timing medians average the two middle observations for even N; p95/p99 use sorted[min(N-1,floor(N*q))]. Raw observer hunger quantiles retain their original convention.',
    supplementaryAnalysis: { behavior: Object.keys(behaviorAnalysis).length ? { file: 'behavior-analysis.json', directAnswer: behaviorAnalysis.directAnswer, coverage: behaviorAnalysis.coverage, aggregate: behaviorAnalysis.aggregate } : null, performance: Object.keys(performanceAnalysis).length ? 'performance-analysis.json' : null, persistence: Object.keys(persistenceAnalysis).length ? 'persistence-analysis.json' : null, reconstructedDomains: Object.keys(reconstructedDomains).length ? 'domain-metrics.json' : null },
    canonicalEndHunger: last?.hungerAtLeast90 ?? null, hourlyEndpointEvidence: { criticalEndpoints, ownedFoodEndpoints, affordableEndpoints, closedEndpoints, noStockEndpoints },
    journal: 'Não ativo no percurso padrão; não há custos/entradas executados a inventar.', bccs: 'CTS desligado e caches computacionais não instanciadas no percurso padrão.',
    limitations: ['Endpoints horários não são intervalos contínuos exatos; valores canónicos e projeções são separados.', 'Compras+consumo podem ocorrer atomicamente na abstração regional existente; inventário intermédio zero não significa refeição inexistente.', 'O RSS máximo de cada processo inclui inicialização e persistência e não equivale ao heap vivo do mundo.', 'CPU por fase é do processo; custos por subsistema são tempos de parede inclusivos ou amostragem quando explicitamente capturada.', 'Esta ferramenta não carrega checkpoints nem comprova por si a recuperação. Consultar o ensaio complementar de hashes completos.', 'Anomalias comportamentais negativas não são automaticamente bugs. Não foram implementadas correções.', 'CPU das tentativas começa em runEndurance07, após bootstrap do processo; CPU de carregamento de módulos/controladores não foi medida. RSS máximo é lifetime do processo.'], sources: collected.sources, diagnosticIssues: collected.issues };
  await write('economy.json', { scope: 'Existing food-business, retail and aggregate paid freight counters. Detailed primary sectors/properties are reconstructed separately in domain-metrics.json when available. Counters are cumulative and scopes differ; cash median is not a wealth distribution.', daily: economy });
  await write('population-social.json', { scope: 'Resident versus persistent identity counts; archived human deaths distinct from ecology deaths. OutsideArrivals/returns are original counters and cannot be added as new immigrants. Active plans/stuck states need longitudinal actor evidence, not only aggregate completion counts.', daily: populationSocial });
  await write('audit-summary.json', summary); await write('daily-metrics.json', daily); await write('performance-windows.json', windows); await write('anomalies.json', anomalies); await write('recommendations.json', recommendations); await write('actor-cases.json', actorCases); await write('subsystem-costs.json', { phaseCosts, taskCosts, resolverCosts, operationCounts, eventCounts, populationOperations, brainOperations, commandProposalsByResolver, confirmedCommands, caveat: 'Process CPU is by phase; task/resolver/brain/operation costs are overlapping wall time. Max fields retain since-attachment maxima. Resolver command counts are proposals, including rejected ones; confirmedCommands comes from accepted world.changed events.' });
  await text('daily-metrics.csv', csv(daily, ['day', 'status', 'residents', 'hungerMean', 'hungerAtLeast90', 'jobs', 'unemployed', 'producedFoodCumulative', 'consumedFoodCumulative', 'retailBread', 'retailFlour', 'businessesOperating', 'engineCpuMs', 'engineWallMs', 'sampledPeakRssBytes', 'saveBytes', 'schedulerPending', 'integrityErrorsAtBoundary', 'sha256']));
  await text('hourly-needs.csv', csv(hourly, Object.keys(hourly[0] ?? { at: null })));
  const heading = `Estado: **${manifest.status}**. Dias completos confirmados: **${Math.floor(manifest.completedDays)}/${fmt(targetDays, 0)}**; duração lógica confirmada: ${fmt(manifest.completedDays, 4)}dias. Fonte: \`${manifest.source.runtimeSha256}\`.`;
  await text('report-01-executive.md', `# Relatório 1 — Resumo executivo

${heading}

## Conclusão

O produto central é a execução completa de ${fmt(manifest.completedDays, 0)} dias, com ${manifest.config.population} habitantes iniciais e ${fmt(last?.residents, 0)} residentes finais. Foram confirmadas ${summary.confirmedDailyRows} fronteiras diárias e ${hours.length} leituras horárias. Não foi alterada nenhuma mecânica, prioridade, preço, salário, necessidade, stream RNG ou regra de produção. CTS permaneceu desligado.

O percurso terminou sem violação das invariantes verificadas nas fronteiras. Isso não demonstra ausência de bugs silenciosos nem que todos os cidadãos vivam normalmente. O comportamento mais grave observado é privação monetária persistente acompanhada de tentativas ativas de comer sem progresso; o principal problema de escalabilidade medido é crescimento canónico e custo de persistência.

Execução original: ${manifest.createdAt}–${manifest.updatedAt}, em ${Object.keys(collected.admittedAttempts).length} processos sequenciais. ${selectedAttemptResults.filter(row => row.status === 'INCOMPLETE' && String(row.stopReason).includes('block limit')).length} tentativas selecionadas têm INCOMPLETE por limite explícito de blocos, seguidas de retoma; não são falhas ou timeouts. A interpretação vem do stopReason original, não da palavra INCOMPLETE isolada. Todos os estados originais permanecem em cada ended.json.

## Indicadores centrais

| Indicador | Resultado |
|---|---:|
| CPU user+system nas tentativas selecionadas | ${fmt((summary.cpuProcessAttemptsMs ?? 0) / 60000)} min |
| Parede ativa das tentativas selecionadas | ${fmt((summary.wallProcessAttemptsMs ?? 0) / 60000)} min |
| CPU de avanço lógico instrumentado | ${fmt((phaseCosts['engine.advance']?.cpuMs ?? 0) / 60000)} min |
| Parede de avanço lógico instrumentado | ${fmt((phaseCosts['engine.advance']?.wallMs ?? 0) / 60000)} min |
| RSS máximo observado pelo SO | ${fmt((summary.processMaxRssBytes ?? 0) / 1024 ** 2)} MiB |
| Save portátil inicial → final | ${fmt(initialSize, 0)} → ${fmt(finalSize, 0)} bytes |
| Crescimento do save | ${fmt(growth)} × |
| Fome >=90 no último snapshot, às07:00 | ${fmt(last?.hungerAtLeast90, 0)} / ${fmt(last?.residents, 0)} |
| Fome armazenada média no fim | ${fmt(last?.hungerMean)} /100 |
| Fração de endpoints de residente com fome>=90 | ${fmt((metric(behaviorAnalysis, 'aggregate.criticalEndpointFraction') ?? 0) * 100)}% |

CPU pode exceder parede por threads do processo. CPU de bootstrap de módulos/controladores não foi medida pelo runner. Observadores síncronos estão incluídos no avanço; a observação não tem overhead zero. RSS é lifetime, não heap vivo. Os ${fmt(auditConfiguration.heapLimitBytes, 0)} bytes de heap limit reportados resultam da configuração declarada NODE_OPTIONS=${String(auditConfiguration.nodeOptions || '(padrão)')}, dentro do orçamento do container em environment.json. Android físico não foi medido.

## Alimentação e vida quotidiana

${String(atPath(behaviorAnalysis, 'directAnswer.answer') ?? 'Análise longitudinal suplementar não disponível; não se atribui a fome a uma causa única.')}

A série horária contém ${fmt(metric(behaviorAnalysis, 'aggregate.criticalEndpoints'), 0)} endpoints críticos. Trabalho coexistiu com fome crítica em apenas ${fmt(metric(behaviorAnalysis, 'aggregate.conflicts.hungryWorking'), 0)} endpoints; não é a explicação dominante sustentada por estes dados. A análise pareada das manhãs, as inundações e os cidadãos npc-00213/npc-00249 estão documentados no relatório3. Inventário pessoal zero pode ser compatível com compra+consumo atómicos na conclusão da ação.

## Economia, população e continuidade social

No fim: ${fmt(metric(lastSocial, 'jobs'), 0)} empregados e ${fmt(metric(lastSocial, 'unemployed'), 0)} desempregados. Ocorreram ${fmt(metric(lastSocial, 'demography.stats.departures'), 0)} partidas e ${fmt(metric(lastSocial, 'demography.stats.returns'), 0)} regressos. O contador outsideArrivals inclui essas chegadas de retorno; não deve ser somado como novos imigrantes. Há ${fmt(metric(lastSocial, 'humanArchivedDead'), 0)} mortes humanas arquivadas; mortes ecológicas são fauna.

As cinco empresas alimentares mantêm-se operacionais; os fornos passam de ${fmt(daily[0]?.ovens, 0)} a ${fmt(last?.ovens, 0)} e a produção acumulada é ${fmt(last?.producedFoodCumulative, 0)}, para ${fmt(last?.consumedFoodCumulative, 0)} consumos. Capacidade potencial final ${fmt(last?.foodPotentialUnitsPerDay)} unidades/dia não certifica acesso individual: há stocks, restrições físicas, dinheiro e horários. Importações agregadas: ${fmt(metric(lastEconomy, 'transport.imported'), 0)} unidades de vários bens; ${fmt(metric(lastEconomy, 'transport.ordersDelivered'), 0)} encomendas exteriores entregues e ${fmt(metric(lastEconomy, 'transport.delays'), 0)} ocorrências de atraso. Não são todos alimentos nem necessariamente atrasos distintos.

A sociedade registou ${fmt(metric(lastSocial, 'social.encounters'), 0)} encontros, ${fmt(metric(lastSocial, 'social.transmissions'), 0)} transmissões e ${fmt(metric(lastSocial, 'social.distortedTransmissions'), 0)} distorções; ${fmt(metric(lastSocial, 'autonomy.completed'), 0)} objetivos concluídos. Os contadores não certificam qualidade de todos os planos. Os atores de pobreza sem objetivo profissional refletem também o desenho esparso atual; não há prova de objetivos apagados.

## Gargalos e prioridades

A maior tarefa por parede inclusiva é ${topTasks[0] ? `${topTasks[0][0]} (${fmt(topTasks[0][1].wallMs / 1000)}s)` : 'não medida'}, seguida por movimentos pessoais/rendas segundo os dados detalhados. Tempos de motores e resolvedor sobrepõem-se. No principal, checkpoint consumiu ${fmt((phaseCosts.checkpointMs?.cpuMs ?? 0) / 60000)} min CPU; hash/exportação ${fmt((phaseCosts.hashAndExportMs?.cpuMs ?? 0) / 60000)} min CPU. O avanço CPU da última janela varia ${fmt(metric(performanceAnalysis, 'earlyLateChanges.advanceCpuMs'))}% face à primeira, enquanto o custo total das tentativas cresce muito mais.

A leitura seletiva atribui ${fmt((metric(persistenceAnalysis, 'payloadGrowthFindings.fractionOfFinalUniqueReferencedPageBytes') ?? 0) * 100)}% dos bytes de páginas finais ao ledger+recibos. Atores development mantêm-se constantes; essa atribuição não é prova de leak. Journal e arquivo frio não estavam ativos; BCCS não foi instanciada. Não se inferem ganhos de custo zero de operações não executadas.

Prioridade para a Fase09: (1) manter provas integrais de integridade/recuperação; (2) consolidar história/recibos com idempotência demonstrada e reduzir trabalho de checkpoint/exportação; (3) investigar retries sem meios e acesso sob perigo; (4) localizar CPU em população, mobilidade e rendas antes de acrescentar sistemas. Nenhuma recomendação foi implementada.

## Provas complementares e leitura

| Prova | Estado | Âmbito |
|---|---|---|
${recoveryProofs.map(row => `| [${row.file}](${row.file}) | ${row.status} | ${row.scope} |`).join('\n')}

Uma prova ainda não medida não é aprovada pelo alvo configurado. Replays e CTS curtos pertencem às suas datas/hardware/instrumentação e não são misturados nos totais Nov5 acima. [Relatório2](report-02-timeline.md) contém a linha temporal; relatórios3–6, os mecanismos e limites; [relatório7](report-07-recommendations.md), recomendações priorizadas. Baseline e validações estão em baseline.json e logs capturados, sem substituir resultados históricos.`);
  await text('report-02-timeline.md', `# Relatório 2 — Linha temporal\n\n${heading}\n\nTabela completa em daily-metrics.csv e daily-metrics.json. Ausências aparecem como “não medido”; dias futuros não são zeros de desempenho. A coluna erros representa apenas invariantes verificadas na fronteira.\n\n| Dia | Estado | Residentes | Fome média | Fome>=90 | Empregos | Produção acumulada | Pão no retalho | Empresas ativas | Erros de integridade na fronteira | CPU avanço ms | Parede avanço ms | RSS amostrado bytes | Save bytes | Hash |\n|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|\n${daily.map(row => `| ${row.day} | ${row.status} | ${fmt(row.residents, 0)} | ${fmt(row.hungerMean)} | ${fmt(row.hungerAtLeast90, 0)} | ${fmt(row.jobs, 0)} | ${fmt(row.producedFoodCumulative, 0)} | ${fmt(row.retailBread, 0)} | ${fmt(row.businessesOperating, 0)} | ${fmt(row.integrityErrorsAtBoundary, 0)} | ${fmt(row.engineCpuMs)} | ${fmt(row.engineWallMs)} | ${fmt(row.sampledPeakRssBytes, 0)} | ${fmt(row.saveBytes, 0)} | ${row.sha256 ?? 'não medido'} |`).join('\n')}`);
  await text('report-03-routines.md', `# Relatório 3 — Rotinas e fome\n\n${heading}\n\n${hours.length} observações horárias confirmadas. A amostra de cidadãos é determinística e limitada; os dados individuais originais ficam nos JSONL. Valores canónicos armazenados diferem das projeções desde lastUpdateAt. Os quantis de fome do observador congelado usam o elemento de índice floor(N*q), limitado aN−1; não foram recalculados como medianas interpoladas. Horas consecutivas são endpoints observados, não uma prova de fome sem interrupção entre amostras.\n\n## Resposta causal\n\nForam observados ${fmt(criticalEndpoints, 0)} endpoints cidadão/hora com fome>=90; ${fmt(ownedFoodEndpoints, 0)} com alimento próprio, ${fmt(affordableEndpoints, 0)} com alimento regional aberto e financiável, ${fmt(closedEndpoints, 0)} com alimento apenas em lojas fechadas e ${fmt(noStockEndpoints, 0)} sem stock regional de retalho. Estas categorias podem sobrepor-se, não devem ser somadas como causas exclusivas. Não é possível atribuir toda a fome a uma causa única a partir destas fotografias.\n\nA existência de alimento/fundos em algumas observações rejeita a hipótese de que toda a fome exige ausência física de bens naquele instante; não comprova que havia uma ação imediata elegível. Oferta, distribuição, acesso monetário e rotina precisam de evidência dos fluxos e das tentativas.\n\n## Regras relevantes, não modificadas\n\nA noite base termina às06:30; cérebros coletivos priorizam descanso noturno antes de refeição. Uma refeição de rotina dura20minutos; compra e consumo ocorrem na conclusão e podem ser atómicos. O alvo normal é a casa e a API de compra de NPCs usa região, não a aproximação de80metros do jogador. Em abrigo de tempestade não há compras remotas; só comida própria. Um cidadão em eating e com inventáriozero não comprova falha de consumo. A rotina válida pode continuar até ao seu fim, mesmo depois de uma atualização de necessidades.\n\n## Perfil horário\n\n| Hora | Amostras | Fome média | Residentes>=90 médios | Dormindo médios | Trabalhando médios | Unidades consumidas | Tentativas falhadas |\n|---:|---:|---:|---:|---:|---:|---:|---:|\n${hourlyProfile.map(row => `| ${row.hour} | ${row.samples} | ${fmt(row.meanHunger)} | ${fmt(row.meanCriticalResidents)} | ${fmt(row.meanSleeping)} | ${fmt(row.meanWorking)} | ${fmt(row.meals, 0)} | ${fmt(row.failedMealAttempts, 0)} |`).join('\n')}\n\n## Casos individuais da amostra

A seleção é intencional por estratos/extremos, não probabilística. A tabela não estima a prevalência populacional. Estados inicial, final e de maior fome estão em actor-cases.json; as transições brutas têm limites e descartes explícitos.

| Cidadão | Observações | Endpoints >=90 | Com comida própria | Com retalho aberto financiável | Maior intervalo observado entre refeições min | Região final | Cérebro final |
|---|---:|---:|---:|---:|---:|---|---|
${actorCases.slice(0, 8).map(row => `| ${row.id} | ${row.observations} | ${row.criticalEndpoints} | ${row.criticalWithOwnedFood} | ${row.criticalWithAffordableOpenFood} | ${fmt(row.maximumObservedMealGapMinutes)} | ${row.last.regionId ?? 'não medido'} | ${row.last.brain ?? 'não medido'} |`).join('\n')}

Os consumos por hora são fluxos entre amostras e pertencem ao intervalo terminado nessa hora. Tarefas adiadas e motivos de decisões de rotina não persistidos são “não medido”; razões das ambições são dados de outro motor. Consultar PHASE08_PROTOCOL para hipóteses e testes complementares, sem alterar prioridades.`);
  await text('report-04-performance.md', `# Relatório 4 — CPU e latência\n\n${heading}\n\nDados das janelas de10dias em performance-windows.json; perfis detalhados permanecem nos JSONL do ensaio. Turnos foram deduplicados por intervalo lógico para evitar contar duas vezes as linhas do runner e do profiler. A mediana de tempos derivados é a média dos dois centrais seNpar; p95/p99 usam o elemento de índice floor(N*q), limitado aN−1. P99 não é apresentado com menos de100turnos.\n\n| Dias | Completos | Turnos | CPU avanço ms | Parede avanço ms | Mediana CPU/dia ms | Mediana turno ms | p95 ms | p99 ms | Máximo ms |\n|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|\n${windows.map(row => `| ${row.startDay}–${row.endDay} | ${row.completedDays} | ${row.measuredTurns} | ${fmt(row.engineCpuMs)} | ${fmt(row.engineWallMs)} | ${fmt(row.medianDayCpuMs)} | ${fmt(row.medianTurnMs)} | ${fmt(row.p95TurnMs)} | ${fmt(row.p99TurnMs)} | ${fmt(row.maxTurnMs)} |`).join('\n')}\n\n## Tarefas e resolvedor

| Tarefa | Execuções | Parede inclusiva ms | Máximo desde attach ms |
|---|---:|---:|---:|
${topTasks.map(([kind, cost]) => `| ${kind} | ${cost.executions} | ${fmt(cost.wallMs)} | ${fmt(cost.maximumWallMsSinceAttachment)} |`).join('\n')}

As contagens individuais/coletivas de decisões são ${fmt(operationCounts['population.individual.decisions'], 0)}, ${fmt(operationCounts['population.collective.decisions'], 0)} e ${fmt(operationCounts['population.simple.decisions'], 0)}. Operações por cérebro, eventos, comandos propostos e comandos confirmados são discriminados; propostas rejeitadas não contam como efeitos aplicados.\n\nOs custos por origem do resolvedor, comandos e fases de CPU ficam em subsystem-costs.json e nos perfis brutos. As máximas não são diferenças diárias. Há ${collected.profiles.length} perfis de fronteira/dia. Custos de scheduler, resolver, população e outros motores são inclusivos e podem sobrepor-se. Não se somam para obter CPU total. Comparações tardias devem controlar número de decisões, transações, população e história; aumento de latência não identifica sozinho uma fuga ou regressão.`);
  await text('report-05-memory.md', `# Relatório 5 — Memória e persistência\n\n${heading}\n\n${collected.memory.length} amostras diagnósticas de memória recolhidas. RSS máximo dos processos terminados: ${fmt(summary.processMaxRssBytes, 0)}bytes. O save passou de${fmt(initialSize, 0)} a${fmt(finalSize, 0)}bytes; razão${fmt(growth)}. Datas, fases de carga/checkpoint e heap/external/ArrayBuffers estão nos JSONL.\n\nOs valores diários são picos amostrados; maxRSS é lifetime do processo e inclui inicialização, cargas e persistência. O timer de memória depende do event loop e pode perder picos síncronos breves. GC é agregado sem forçar recolha; duração/contagem não demonstram retenção indevida. Estruturas canónicas maiores, buffers e caches devem ser atribuídos por comparação isolada de checkpoints, não apenas RSS.\n\nJournal/arquivo frio: não ativos automaticamente no percurso padrão. Turn Cache e World Cache: não instanciadas com CTS desligado. Relatar estes estados como não ativos; não inventar escritas, bytes ou custos de recuperação. O storage segmentado do runner preserva fronteiras; os bytes de disco incluem blobs partilhados e não equivalem à soma de saves portáteis.\n\nA ferramenta de relatório não hidrata mundos. As provas de restauração intermédia/final precisam de ser consultadas separadamente. Não há alegação de redução de RAM ou sustentabilidade por60dias apenas porque o manifesto contém esse alvo.`);
  await text('report-06-anomalies.md', `# Relatório 6 — Bugs e anomalias\n\n${heading}\n\nAs ocorrências abaixo distinguem resultado negativo de defeito técnico. São padrões que podem sobrepor-se, não uma contagem de bugs distintos. Erros e tentativas originais permanecem preservados; hipóteses não são correções.\n\n${anomalies.map(row => `## ${row.id} — ${row.severity} / ${row.status}\n\n${row.symptom}\n\nSubsistema: ${row.category}. Janela lógica observada: ${row.logicalWindow ? `${fmt(row.logicalWindow.from, 0)}→${fmt(row.logicalWindow.to, 0)} minutos, dias decorridos ${fmt(row.logicalWindow.firstElapsedDay, 4)}→${fmt(row.logicalWindow.lastElapsedDay, 4)}` : 'não medida'}. Entidades: ${JSON.stringify(row.entities)}.\n\nContexto: ${row.context}\n\nFrequência/contadores: ${JSON.stringify(row.frequency)}\n\nEvidência: ${JSON.stringify(row.evidence)}\n\nHipótese: ${row.hypothesis}\n\nInterpretação: ${row.interpretation}\n\nReprodutibilidade: ${row.reproducibility}\n\nEvidências estruturadas: anomalies.json.`).join('\n\n') || 'Nenhuma ocorrência automática foi identificada pelas condições desta ferramenta. Isto não demonstra ausência geral de bugs.'}`);
  await text('report-07-recommendations.md', `# Relatório 7 — Recomendações para a Fase09\n\n${heading}\n\nEstas ações não foram implementadas. A prioridade final exige cruzar perfis, casos individuais e provas de recuperação.\n\n${recommendations.map(row => `## Prioridade${row.priority} — ${row.category}\n\nProblema: ${row.problem}\n\nCausa provável: ${row.probableCause}\n\nBenefício esperado: ${row.expectedBenefit}\n\nRisco: ${row.risk}\n\nEsforço: ${row.effort}\n\nEvidência: ${row.evidenceFiles.map(file => `[${file}](${file.split('#')[0]})`).join(', ')}. Dados: ${JSON.stringify(row.evidence)}\n\nCritério de validação: ${row.validationGoal}`).join('\n\n')}`);
  const supplements: [string, string, string][] = [
    ['report-03-routines.md', 'behavior-analysis.md', 'Análise longitudinal dos mecanismos'],
    ['report-04-performance.md', 'performance-analysis.md', 'Atribuição e comparação por janela'],
    ['report-05-memory.md', 'persistence-analysis.md', 'Composição e persistência'],
    ['report-03-routines.md', 'domain-analysis.md', 'Oferta e infraestrutura reconstruídas dos checkpoints'],
  ];
  for (const [report, supplement, title] of supplements) {
    try { const content = await readFile(join(destination, supplement), 'utf8'); const original = await readFile(join(destination, report), 'utf8');
      await text(report, `${original}\n\n## ${title}\n\nFonte: [${supplement}](${supplement}). Métricas e limites originais preservados.\n\n${content.replace(/^# [^\n]*\n/, '')}`);
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  const append = async (name: string, content: string) => text(name, `${await readFile(join(destination, name), 'utf8')}\n\n${content}`);
  if (domainRecords.length) await append('report-03-routines.md', `## Economia, indústria, habitação e referências

Os dados abaixo foram reconstruídos depois do ensaio, por leitura seletiva dos ${domainRecords.length} checkpoints. Não reconstituem a presença de trabalhadores em todas as horas. Os custos dessa leitura não pertencem à CPU Nov5.

| Unidade | Produto | Produção acumulada | Stock do produto no fim | Máquinas físicas | Caixa final cêntimos |
|---|---|---:|---:|---:|---:|
${industrialFacilities.map(row => `| ${row.id} | ${row.recipeOutputGoodId} | ${fmt(row.cumulativeProduced, 0)} | ${fmt(metric(row, `physicalStock.${String(row.recipeOutputGoodId)}`), 0)} | ${fmt(row.installedMachines, 0)} | ${fmt(row.cashCents, 0)} |`).join('\n')}

As referências de inputs/outputs e receitas encontram-se reconciliadas em domain-metrics.json. Agricultura e moinho mantêm reservas/produção finitas; importação paga de farinha complementa a cadeia. O contador externo agrega vários bens; não deve ser tratado todo como comida. Forestry/materials com caixa final zero e stock positivo demonstram desequilíbrio de financiamento/fluxo, não provam por si corrupção ou falência formal.

Casas: ${fmt(metric(firstDomain, 'property.homes'), 0)}→${fmt(metric(lastDomain, 'property.homes'), 0)}; capacidade: ${fmt(metric(firstDomain, 'property.housingCapacity'), 0)}→${fmt(metric(lastDomain, 'property.housingCapacity'), 0)}; rendas acumuladas ${fmt(metric(lastDomain, 'property.stats.rentPaidCents'), 0)} cêntimos; dívida atual ${fmt(metric(lastDomain, 'property.currentArrearsCentsAllLeases'), 0)} cêntimos. Contratos ativos ${fmt(metric(lastDomain, 'property.activeLeases'), 0)} incluem o jogador, além dos ${fmt(last?.residents, 0)} residentes. Obras ${fmt(metric(lastDomain, 'property.stats.projectsCompleted'), 0)} concluídas e ${fmt(metric(lastDomain, 'property.stats.projectsFailed'), 0)} falhadas pertencem ao motor de propriedade; as ${fmt(metric(lastEconomy, 'foodBusinesses.stats.projectsCompleted'), 0)} ampliações de fornos pertencem a outro contador e não se somam como o mesmo tipo de projeto.

As nove ampliações da forestry aumentam armazenamento; máquinas físicas constantes não significam ausência de benefício. A hipótese de resposta municipal a procura não financiável deve ser rastreada antes de classificar investimento como bug. O estudo não mudou compras, orçamento, preços ou salários.

Foram encontrados ${domainRecords.reduce((n, row) => n + ['jobIssues', 'occupancyIssues', 'leaseIssues'].reduce((m, key) => m + array(atPath(row, `references.${key}`)).length, 0), 0)} problemas nas verificações direcionadas de emprego/ocupação/contratos. São checks das fronteiras selecionadas, complementares às invariantes do runner; não certificam cada instante intermédio.

Contadores sociais finais: ${fmt(metric(lastSocial, 'social.encounters'), 0)} encontros, ${fmt(metric(lastSocial, 'social.conflicts'), 0)} conflitos, ${fmt(metric(lastSocial, 'social.transmissions'), 0)} transmissões, ${fmt(metric(lastSocial, 'social.facts'), 0)} factos. Ambições: ${fmt(metric(lastSocial, 'autonomy.decisions'), 0)} decisões, ${fmt(metric(lastSocial, 'autonomy.completed'), 0)} objetivos concluídos e ${fmt(metric(lastSocial, 'autonomy.failed'), 0)} falhados. Falta de objetivo em todos os NPCs não é perda demonstrada; casos de repetição e conhecimento precisam dos registos individuais.`);
  await append('report-04-performance.md', `## Provas de continuidade e perfil separado

| Prova | Estado | Âmbito |
|---|---|---|
${recoveryProofs.map(row => `| [${row.file}](${row.file}) | ${row.status} | ${row.scope} |`).join('\n')}

O replay50→51 usa amostragem V8, enquanto10→11 não a usa. As datas/hardware dos complementos diferem do principal. Não são um par para medir degradação e não são somados à CPU de60dias.

${recovery50.status === 'PASSED' && atPath(recovery50, 'cpuSampling.summary.categories') ? `Na janela separada, foram capturados ${fmt(metric(recovery50, 'cpuSampling.summary.sampleCount'), 0)} samples, com ${fmt(metric(recovery50, 'cpuSampling.summary.sampledDurationMs'))}ms de duração amostrada. Atribuição heurística de self-time pelos frames:

| Categoria | Tempo amostrado ms | Fração da duração amostrada |
|---|---:|---:|
${Object.entries(object(atPath(recovery50, 'cpuSampling.summary.categories'))).sort((a, b) => (number(b[1]) ?? 0) - (number(a[1]) ?? 0)).slice(0, 10).map(([label, value]) => `| ${label} | ${fmt(value)} | ${fmt((number(value) ?? 0) / (metric(recovery50, 'cpuSampling.summary.sampledDurationMs') ?? 1) * 100)}% |`).join('\n')}

Frames de validação de propriedades e cópia justificam investigação dirigida, preservando validação de transações. A categoria é amostragem, não CPU exclusiva medida de todos os motores durante os60dias. Perfil bruto e contagens antes/depois estão em recovery-50-to-51.json e no .cpuprofile correspondente.` : 'O perfil V8 complementar ainda não está disponível nesta geração; não foi estimado a partir do principal.'}

## CTS — controlo curto opcional

Estado ${String(ctsControl.status ?? 'não medido')}. Este ensaio separado não ativou CTS no principal e não repetiu60dias. ${fmt(ctsControl.workers, 0)} workers, ${fmt(ctsControl.measured, 0)} medidos, ${fmt(ctsControl.warmups, 0)} aquecimentos e ${fmt(ctsControl.measuredTreatmentPairs, 0)} comparações de tratamento/controlo, com ${fmt(ctsControl.mismatches, 0)} divergências registadas.

| Espera máxima ms | Modo | N | Mediana CPU ms | Overhead CPU pareado mediano | Intenções reutilizadas medianas | Bytes escritos medianos |
|---:|---|---:|---:|---:|---:|---:|
${array(ctsControl.groups).map(object).map(row => `| ${row.waitBudgetMs} | ${row.mode} | ${row.n} | ${fmt(row.cpuMedianMs)} | ${fmt(row.pairedCpuOverheadMedianPercent)}% | ${fmt(row.reusedIntentionsMedian, 0)} | ${fmt(row.bytesWrittenMedian, 0)} |`).join('\n')}

As diferenças relativas são pareadas por repetição antes da mediana. Concorrência/ruído e os resultados desfavoráveis foram conservados. O driver força persistMinimumCostMs=0 para exercer I/O, distinto do padrão0,05ms; não se generaliza esta política nem se certifica ganho. Ver cts-control-summary.json e rawWorkerIndex.`);
  await append('report-05-memory.md', `## Recuperação e separação dos custos

${recoveryProofs.map(row => `- [${row.file}](${row.file}): **${row.status}** — ${row.scope}.`).join('\n')}

O readback final executa carga, validação, duas exportações completas e diagnóstico alimentar: o seu tempo total não é latência isolada de load. Os replays especificam essas fases separadamente. Main e complementos pertencem aos epochs e configurações declarados; não se combinam picos de vários mundos como se fossem RAM de um único processo.

Os streams originais podem ser distribuídos como .jsonl.gz, com digests preservados pelo índice de dados brutos. O coletor descomprime em fluxo e filtra a cadeia confirmada. O relatório não inclui cópias integrais de saves no changelog nem presume que apagar caches apaga história canónica.`);
  return summary;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = argumentsMap(); const directory = args.get('directory');
  if (!directory) throw Error('Use --directory ENDURANCE_RUN --reports FRESH_OR_MUTABLE_PHASE_DIRECTORY');
  const reports = resolve(args.get('reports') ?? 'artifacts/phases/phase-08');
  const result = await writeAuditReports08(resolve(directory), reports); console.log(JSON.stringify({ status: result.status, completedDays: result.completedDays, configuredDays: result.configuredDays, hourlySamples: result.hourlySamples, confirmedDailyRows: result.confirmedDailyRows, ignoredDiagnosticRows: result.ignoredDiagnosticRows, diagnosticIssues: result.diagnosticIssues.length, reports }));
}
