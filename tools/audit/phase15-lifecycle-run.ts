/**
 * Phase 15.2 life-cycle quick criterion: 300 inhabitants × 15 days, phase13, opt-in life
 * cycle, scenario families near birth and near the adult transition (some exactly on a
 * daily checkpoint minute). Hourly integrity signals, daily full integrity + canonical
 * save/load comparison, and one resumed-day continuity check. Raw saves stay in the
 * gitignored artifacts/runs/ tree; only the sanitized summary is meant to be kept.
 *
 * CLI:    npx tsx tools/audit/phase15-lifecycle-run.ts --population 300 --days 15 --seed phase15-lifecycle-300 \
 *           --out artifacts/runs/phase15.2/300-15d --summary artifacts/phases/phase-15/15.2-life-cycle/criterion-300x15.json
 * Vitest: BW152_CRITERION=300x15 npx vitest run tests/phase15-lifecycle-criterion.test.ts
 */
import { createHash } from 'node:crypto';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { assertWorldIntegrity, parseSave, serializeSave, type LifeCycleStats, type WorldState } from '@blackwater/core';
import { Simulation, seedLifeCycleScenario, type LifeCycleSignals } from '@blackwater/simulation';

export interface LifeCycleCriterionOptions { population: number; days: number; seed: string; out?: string; summary?: string; resumeCheckDay?: number; log?: (line: string) => void }
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const atomicWrite = (path: string, text: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(`${path}.tmp`, text); renameSync(`${path}.tmp`, path); };
const DAY = 1440;

function eventCounts(world: WorldState): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const e of world.log) if (e.type.startsWith('lifecycle.') || e.type === 'citizen.died') counts[e.type] = (counts[e.type] ?? 0) + 1;
  return counts;
}
function worst(a: LifeCycleSignals, b: LifeCycleSignals): LifeCycleSignals {
  return Object.fromEntries(Object.keys(a).map(k => [k, Math.max(a[k as keyof LifeCycleSignals], b[k as keyof LifeCycleSignals])])) as unknown as LifeCycleSignals;
}

export function runLifeCycleCriterion(options: LifeCycleCriterionOptions) {
  const log = options.log ?? (line => console.log(line));
  // Day 3 checkpoint sits on one transition and one minute before another (and before a birth).
  const resumeCheckDay = options.resumeCheckDay ?? Math.min(3, options.days - 1);
  const config = { workload: 'phase13' as const, population: options.population, seed: options.seed, lifeCycle: true as const, recovery: false, advanceMinutes: 60, interruptible: false, days: options.days };
  const t0 = performance.now();
  const sim = Simulation.create({ workload: config.workload, population: config.population, seed: config.seed, lifeCycle: true, recovery: false });
  const start = sim.world.time, window = config.days * DAY;
  // Families near birth and near transition; two land exactly on daily checkpoint minutes, one a minute later.
  // Only items due inside the run; transitions are placed first (the boundary risk), then births,
  // in homes with real spare capacity. Whatever does not fit is reported as shortfall, never forced.
  const inside = (offsets: number[]) => offsets.filter(o => o < window);
  // The canonical 300 x 15 world has four spare places at start. Reserve two for births,
  // and retain the transitions exactly on and one minute after the day-3 checkpoint.
  const phaseCriterion = config.population === 300 && config.days === 15;
  const transitionOffsets = phaseCriterion ? [3 * DAY, 3 * DAY + 1] : [1 * DAY + 300, 3 * DAY, 3 * DAY + 1, 5 * DAY + 900, 8 * DAY, 11 * DAY + 60, 14 * DAY + 600];
  const grown = seedLifeCycleScenario(sim.lifeCycle!, sim.world, { transitionOffsets: inside(transitionOffsets), birthOffsets: [], windowMinutes: window });
  const birthOffsets = phaseCriterion ? [2 * DAY, 3 * DAY + 600] : [2 * DAY, 3 * DAY + 600, 6 * DAY + 1, 9 * DAY + 720, 12 * DAY];
  const born = seedLifeCycleScenario(sim.lifeCycle!, sim.world, { birthOffsets: inside(birthOffsets), transitionOffsets: [], windowMinutes: window });
  if (phaseCriterion && (grown.dependents.length !== 2 || born.births.length !== 2)) throw new Error('Phase 15.2 criterion requires two actual placements for each transition family');
  const scenario = { births: born.births, dependents: grown.dependents, homes: [...new Set([...grown.homes, ...born.homes])].sort(), shortfall: { births: born.shortfall.births, transitions: grown.shortfall.transitions } };
  assertWorldIntegrity(sim.world);
  log(JSON.stringify({ created: true, citizens: Object.keys(sim.world.citizens).length, scenario }));
  let signalsMax = sim.lifeCycle!.signals();
  const daily: { day: number; integrity: 'ok'; restoredCanonicalBytesEqual: boolean; checkpointSha256: string; checkpointBytes: number; stats: LifeCycleStats; signals: LifeCycleSignals; wallMs: number }[] = [];
  let resumeCheck: { day: number; resumedCanonicalBytesEqual: boolean; sha256: string } | undefined;
  let resumed: Simulation | undefined, advanceWall = 0;
  for (let hour = 1; hour <= config.days * 24; hour++) {
    const t = performance.now();
    sim.advance(config.advanceMinutes, { interruptible: false });
    resumed?.advance(config.advanceMinutes, { interruptible: false });
    advanceWall += performance.now() - t;
    const signals = sim.lifeCycle!.signals(); signalsMax = worst(signalsMax, signals);
    if (signals.overdueTransitions || signals.overdueBirths || signals.invalidGuardians) throw new Error(`Life-cycle integrity signal at hour ${hour}: ${JSON.stringify(signals)}`);
    if (hour % 24) continue;
    const day = hour / 24;
    assertWorldIntegrity(sim.world);
    const text = serializeSave(sim.snapshot());
    const restored = Simulation.fromSave(parseSave(text));
    assertWorldIntegrity(restored.world);
    const equal = serializeSave(restored.snapshot()) === text;
    if (options.out) atomicWrite(join(options.out, `day-${String(day).padStart(2, '0')}.save.json`), text);
    if (resumed) {
      const resumedText = serializeSave(resumed.snapshot());
      resumeCheck = { day, resumedCanonicalBytesEqual: resumedText === text, sha256: sha(resumedText) };
      resumed.dispose(); resumed = undefined;
    }
    if (day === resumeCheckDay) resumed = restored; else restored.dispose();
    daily.push({ day, integrity: 'ok', restoredCanonicalBytesEqual: equal, checkpointSha256: sha(text), checkpointBytes: Buffer.byteLength(text), stats: structuredClone(sim.world.lifeCycle!.stats), signals, wallMs: Math.round(advanceWall) });
    log(JSON.stringify({ day, restoredCanonicalBytesEqual: equal, stats: sim.world.lifeCycle!.stats, signals }));
  }
  const world = sim.world, state = world.lifeCycle!;
  const bornAdults = Object.values(state.dependents).filter(d => d.status === 'adult').map(d => ({ id: d.id, origin: d.origin, adultAt: d.adultAt - start, becameAdultAt: d.becameAdultAt! - start, alive: world.citizens[d.id]!.alive, age: world.citizens[d.id]!.age, balanceCents: world.accounts[world.citizens[d.id]!.accountId]!.balanceCents, employed: !!world.life!.jobs[d.id] }));
  const summary = {
    phase: '15.2', kind: 'quick-criterion', ...config, startTime: start, finalWorldTime: world.time, simulatedMinutes: world.time - start,
    creationWallMs: Math.round(performance.now() - t0 - advanceWall), advanceWallMs: Math.round(advanceWall),
    citizens: Object.keys(world.citizens).length, aliveCitizens: Object.values(world.citizens).filter(c => c.alive).length,
    scenario: { births: scenario.births.length, dependents: scenario.dependents.length, households: scenario.homes.length, shortfall: scenario.shortfall },
    finalStats: state.stats, finalSignals: sim.lifeCycle!.signals(), maxSignals: signalsMax, events: eventCounts(world),
    transitions: bornAdults, pendingBirths: Object.values(state.births).filter(b => b.status === 'pending').length,
    activeDependents: Object.values(state.dependents).filter(d => d.status === 'dependent').length,
    daily, resumeCheck, allRestoresCanonical: daily.every(d => d.restoredCanonicalBytesEqual),
    runtime: { node: process.version, platform: process.platform },
  };
  if (options.summary) atomicWrite(options.summary, `${JSON.stringify(summary, null, 2)}\n`);
  log(JSON.stringify({ done: true, allRestoresCanonical: summary.allRestoresCanonical, resumeCheck, finalStats: state.stats }));
  sim.dispose(); resumed?.dispose();
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const arg = (name: string, fallback?: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1]! : fallback; };
  const summary = runLifeCycleCriterion({ population: Number(arg('population', '300')), days: Number(arg('days', '15')), seed: arg('seed', 'phase15-lifecycle-300')!, out: arg('out'), summary: arg('summary') });
  if (!summary.allRestoresCanonical || summary.resumeCheck?.resumedCanonicalBytesEqual === false) process.exitCode = 1;
}
