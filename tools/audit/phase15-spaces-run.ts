/**
 * Phase 15.0 logical-spaces scale run. One city, opt-in spaces, phase13 workload,
 * non-interruptible 60-minute advances. Raw saves stay in the gitignored
 * artifacts/runs/ tree; the sanitized summary is small JSON.
 *
 * CLI:   npx tsx tools/audit/phase15-spaces-run.ts --population 3000 --days 7 --seed phase06-endurance-v1 \
 *          --out artifacts/runs/phase15.0/3000-7d --summary artifacts/phases/phase-15/15.0-spaces/scale-run.json [--resume]
 * Vitest (opt-in): BW15_SCALE=3000x7 npx vitest run tests/phase15-spaces-scale.test.ts
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { assertWorldIntegrity, parseSave, serializeSave, spaceReleaseReason, worldSpaceReader, type SpaceStats, type WorldState } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';

export interface SpacesScaleOptions { population: number; totalHours: number; seed: string; out: string; summary?: string; resume?: boolean; log?: (line: string) => void }
interface Hourly { hour: number; time: number; wallMs: number; occupancy: Record<string, number>; ghosts: number; stats: SpaceStats }
interface DailyEntry { day: number; integrity: 'ok'; checkpointSha256: string; checkpointBytes: number; rssMiB: number }
interface Progress { config: Record<string, unknown>; startedAt: string; hoursDone: number; wallMs: number; hourly: Hourly[]; daily: DailyEntry[]; maxOccupancy: Record<string, number>; maxGhosts: number; creationWallMs: number; resumes: number }

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const atomicWrite = (path: string, text: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(`${path}.tmp`, text); renameSync(`${path}.tmp`, path); };
function ghosts(world: WorldState): number {
  const reader = worldSpaceReader(world); let n = 0;
  for (const id of Object.keys(world.spaces!.occupants)) if (spaceReleaseReason(reader, id) !== undefined) n++;
  return n;
}

export function runSpacesScale(options: SpacesScaleOptions) {
  const log = options.log ?? (line => console.log(line));
  const config = { workload: 'phase13' as const, population: options.population, seed: options.seed, spaces: true as const, advanceMinutes: 60, interruptible: false, totalHours: options.totalHours };
  mkdirSync(options.out, { recursive: true });
  const checkpointPath = join(options.out, 'checkpoint.save.json'), progressPath = join(options.out, 'progress.json');
  let sim: Simulation, progress: Progress;
  if (options.resume && existsSync(checkpointPath) && existsSync(progressPath)) {
    progress = JSON.parse(readFileSync(progressPath, 'utf8')) as Progress;
    if (JSON.stringify(progress.config) !== JSON.stringify(config)) throw new Error('Resume configuration differs from the checkpoint configuration.');
    sim = Simulation.fromSave(parseSave(readFileSync(checkpointPath, 'utf8')));
    if (!sim.world.spaces || !progress.daily.length) throw new Error('Checkpoint lacks spaces or daily progress.');
    progress.resumes++;
    log(JSON.stringify({ resumed: true, hoursDone: progress.hoursDone, time: sim.world.time }));
  } else {
    const t0 = performance.now();
    sim = Simulation.create({ workload: config.workload, population: config.population, seed: config.seed, spaces: config.spaces });
    progress = { config, startedAt: new Date().toISOString(), hoursDone: 0, wallMs: 0, hourly: [], daily: [], maxOccupancy: {}, maxGhosts: 0, creationWallMs: performance.now() - t0, resumes: 0 };
    log(JSON.stringify({ created: true, creationWallMs: Math.round(progress.creationWallMs), citizens: Object.keys(sim.world.citizens).length, spaces: Object.keys(sim.world.spaces!.spaces) }));
  }
  while (progress.hoursDone < config.totalHours) {
    const t = performance.now();
    sim.advance(config.advanceMinutes, { interruptible: false });
    const wallMs = performance.now() - t;
    progress.hoursDone++; progress.wallMs += wallMs;
    const occupancy = sim.spaces!.occupancy(), ghostCount = ghosts(sim.world);
    for (const [id, n] of Object.entries(occupancy)) progress.maxOccupancy[id] = Math.max(progress.maxOccupancy[id] ?? 0, n);
    progress.maxGhosts = Math.max(progress.maxGhosts, ghostCount);
    progress.hourly.push({ hour: progress.hoursDone, time: sim.world.time, wallMs: Math.round(wallMs), occupancy, ghosts: ghostCount, stats: structuredClone(sim.world.spaces!.stats) });
    if (progress.hoursDone % 24 === 0 || progress.hoursDone === config.totalHours) {
      assertWorldIntegrity(sim.world);
      const text = serializeSave(sim.snapshot());
      atomicWrite(checkpointPath, text);
      progress.daily.push({ day: Math.ceil(progress.hoursDone / 24), integrity: 'ok', checkpointSha256: sha(text), checkpointBytes: Buffer.byteLength(text), rssMiB: Math.round(process.memoryUsage().rss / 1048576) });
      atomicWrite(progressPath, JSON.stringify(progress));
    }
    const s = sim.world.spaces!.stats;
    log(JSON.stringify({ hour: progress.hoursDone, wallMs: Math.round(wallMs), admissions: s.admissions, exits: s.exits, refusals: s.refusals, releases: s.releases, occupancy, ghosts: ghostCount }));
  }
  // Restore check: the last checkpoint restores, passes integrity and reproduces its canonical bytes.
  const finalText = readFileSync(checkpointPath, 'utf8');
  const restored = Simulation.fromSave(parseSave(finalText));
  assertWorldIntegrity(restored.world);
  const restoreEqual = serializeSave(restored.snapshot()) === finalText;
  const stats = sim.world.spaces!.stats;
  const summary = {
    phase: '15.0', kind: 'complete-run', ...config,
    completedHours: progress.hoursDone, simulatedMinutes: progress.hoursDone * 60, finalWorldTime: sim.world.time, resumes: progress.resumes,
    creationWallMs: Math.round(progress.creationWallMs), advanceWallMs: Math.round(progress.wallMs),
    citizens: Object.keys(sim.world.citizens).length, aliveCitizens: Object.values(sim.world.citizens).filter(c => c.alive).length,
    spaces: sim.world.spaces!.spaces, entrances: sim.world.spaces!.entrances,
    finalStats: stats, totalRefusals: Object.values(stats.refusals).reduce((a, b) => a + b, 0),
    finalOccupancy: sim.spaces!.occupancy(), maxOccupancy: progress.maxOccupancy, maxGhostsObserved: progress.maxGhosts,
    daily: progress.daily.map(d => ({ ...d, stats: progress.hourly[Math.min(progress.hourly.length, d.day * 24) - 1]!.stats })),
    restore: { finalCheckpointSha256: sha(finalText), finalCheckpointBytes: Buffer.byteLength(finalText), restoredIntegrity: 'ok', restoredCanonicalBytesEqual: restoreEqual },
    runtime: { node: process.version, platform: process.platform },
  };
  if (options.summary) atomicWrite(options.summary, `${JSON.stringify(summary, null, 2)}\n`);
  log(JSON.stringify({ done: true, restoreEqual, finalStats: stats }));
  sim.dispose(); restored.dispose();
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const arg = (name: string, fallback?: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1]! : fallback; };
  const hours = arg('hours');
  const summary = runSpacesScale({ population: Number(arg('population', '3000')), totalHours: hours ? Number(hours) : Number(arg('days', '7')) * 24,
    seed: arg('seed', 'phase06-endurance-v1')!, out: arg('out', 'artifacts/runs/phase15.0/run')!, summary: arg('summary'), resume: args.includes('--resume') });
  if (!summary.restore.restoredCanonicalBytesEqual) process.exitCode = 1;
}
