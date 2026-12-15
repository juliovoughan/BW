/**
 * Phase 15.4 timed-services scale run (short option: 300 residents x 15 days). One city, opt-in spaces and
 * services, phase13 workload, non-interruptible 60-minute advances. Customers reach the establishment through
 * real mobility journeys and the 15.0 space admission; each hour the harness books the customers who are inside.
 * The harness keeps no hidden state besides its attempt counters, which are saved with each daily checkpoint,
 * so a run can be resumed (`--resume`) or restored in-process (`--resume-at-day N`) and must match a straight run.
 *
 * CLI:  npx tsx tools/audit/phase154-services-run.ts --population 300 --days 15 --seed phase154-scale \
 *         --out artifacts/runs/phase15.4/300-15d --summary artifacts/phases/phase-15/15.4-services/scale-run.json [--resume] [--resume-at-day 7]
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { assertWorldIntegrity, isOpenBooking, parseSave, serializeSave } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';

export interface ServicesScaleOptions { population: number; days: number; seed: string; out: string; summary?: string; resume?: boolean; resumeAtDay?: number; log?: (line: string) => void;
  /** Also enables 15.1 households, 15.2 life cycle and 15.3 organizations next to spaces and services (default: off, as in the first evidence). */
  combined?: boolean }
interface Counters { hours: number; wallMs: number; travelStarted: number; travelRefused: number; booked: number; bookRefused: Record<string, number>; exits: number; resumes: number }
interface Daily { day: number; integrity: 'ok'; checkpointSha256: string; bytes: number; rssMiB: number; stats: unknown }

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const atomicWrite = (path: string, text: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(`${path}.tmp`, text); renameSync(`${path}.tmp`, path); };
const PER_HOUR = 4;

function drive(sim: Simulation, c: Counters): void {
  const { world } = sim, def = Object.values(world.services!.definitions)[0]!;
  const building = world.buildings[def.buildingId]!, state = world.spaces!;
  const bookings = Object.values(world.services!.bookings);
  const hasOpen = (id: string) => bookings.some(b => isOpenBooking(b) && (b.customerId === id || b.workerId === id));
  const staff = new Set(building.employees);
  // 1. Customers already inside: book those who have never been served here, let served ones leave.
  for (const [actorId, spaceId] of Object.entries(state.occupants).sort()) {
    if (spaceId !== def.spaceId || staff.has(actorId) || !world.citizens[actorId] || hasOpen(actorId)) continue;
    if (bookings.some(b => b.customerId === actorId)) { if (sim.spaces!.exit(actorId).ok) c.exits++; continue; }
    const result = sim.bookService({ customerId: actorId });
    if (result.ok) c.booked++; else { const key = (result.reason ?? 'unknown').replace(/\d+/g, '#'); c.bookRefused[key] = (c.bookRefused[key] ?? 0) + 1; }
  }
  // 2. Send a deterministic slice of the other residents to the establishment through real journeys.
  const pool = Object.keys(world.citizens).sort().filter(id => world.citizens[id]!.alive && !staff.has(id) && world.life!.jobs[id]?.workplaceId !== building.id);
  for (let j = 0; j < PER_HOUR && pool.length; j++) {
    const id = pool[(c.hours * PER_HOUR + j) % pool.length]!;
    if (state.occupants[id] !== undefined || hasOpen(id) || world.mobility!.journeys[id]?.status === 'in-transit') continue;
    const trip = sim.mobility!.travel(id, { ...building.position }, 'other', building.id);
    if (trip.ok) c.travelStarted++; else c.travelRefused++;
  }
}

export function runServicesScale(options: ServicesScaleOptions) {
  const log = options.log ?? (line => console.log(line));
  const config = { workload: 'phase13' as const, population: options.population, seed: options.seed, spaces: true as const, services: true as const, days: options.days, advanceMinutes: 60, interruptible: false,
    ...(options.combined ? { households: true as const, lifeCycle: true as const, organizations: true as const } : {}) };
  mkdirSync(options.out, { recursive: true });
  const checkpointPath = join(options.out, 'checkpoint.save.json'), progressPath = join(options.out, 'progress.json');
  const totalHours = options.days * 24;
  let sim: Simulation, counters: Counters, daily: Daily[] = [], creationWallMs = 0;
  const fresh = (): Counters => ({ hours: 0, wallMs: 0, travelStarted: 0, travelRefused: 0, booked: 0, bookRefused: {}, exits: 0, resumes: 0 });
  const restore = (text: string, saved: { counters: Counters; daily: Daily[] }) => {
    sim.dispose(); sim = Simulation.fromSave(parseSave(text)); counters = structuredClone(saved.counters); counters.resumes++; daily = structuredClone(saved.daily);
  };
  if (options.resume && existsSync(checkpointPath) && existsSync(progressPath)) {
    const saved = JSON.parse(readFileSync(progressPath, 'utf8')) as { config: unknown; counters: Counters; daily: Daily[]; creationWallMs: number };
    if (JSON.stringify(saved.config) !== JSON.stringify(config)) throw new Error('Resume configuration differs from the checkpoint configuration.');
    sim = Simulation.fromSave(parseSave(readFileSync(checkpointPath, 'utf8')));
    counters = saved.counters; counters.resumes++; daily = saved.daily; creationWallMs = saved.creationWallMs;
    log(JSON.stringify({ resumed: true, hours: counters.hours, time: sim.world.time }));
  } else {
    const t0 = performance.now();
    sim = Simulation.create({ workload: config.workload, population: config.population, seed: config.seed, spaces: true, services: true,
      ...(options.combined ? { households: true, lifeCycle: true, organizations: true } : {}) });
    creationWallMs = performance.now() - t0; counters = fresh();
    log(JSON.stringify({ created: true, creationWallMs: Math.round(creationWallMs), citizens: Object.keys(sim.world.citizens).length, service: sim.world.services!.definitions }));
  }
  while (counters.hours < totalHours) {
    drive(sim, counters);
    const t = performance.now();
    sim.advance(config.advanceMinutes, { interruptible: false });
    counters.wallMs += performance.now() - t; counters.hours++;
    if (counters.hours % 24 === 0) {
      assertWorldIntegrity(sim.world);
      const text = serializeSave(sim.snapshot()), day = counters.hours / 24;
      atomicWrite(checkpointPath, text);
      daily.push({ day, integrity: 'ok', checkpointSha256: sha(text), bytes: Buffer.byteLength(text), rssMiB: Math.round(process.memoryUsage().rss / 1048576), stats: structuredClone(sim.world.services!.stats) });
      atomicWrite(progressPath, JSON.stringify({ config, counters, daily, creationWallMs }));
      log(JSON.stringify({ day, wallMs: Math.round(counters.wallMs), stats: sim.world.services!.stats, booked: counters.booked, refused: counters.bookRefused }));
      if (options.resumeAtDay === day && !counters.resumes) { restore(text, { counters, daily }); log(JSON.stringify({ restoredInProcess: true, day })); }
    }
  }
  assertWorldIntegrity(sim.world);
  const world = sim.world, state = world.services!;
  // Ledger audit: one `Service: <id>` transaction per completed booking, none for any other, totals agree.
  const perBooking = new Map<string, number>(); let ledgerCents = 0;
  for (const tx of world.transactions) if (tx.reason.startsWith('Service: ')) {
    const id = tx.reason.slice('Service: '.length); perBooking.set(id, (perBooking.get(id) ?? 0) + 1); ledgerCents += tx.amountCents;
  }
  const retained = Object.values(state.bookings);
  const byStatus: Record<string, number> = {}, byReason: Record<string, number> = {};
  for (const b of retained) { byStatus[b.status] = (byStatus[b.status] ?? 0) + 1; if (b.reason) byReason[b.reason] = (byReason[b.reason] ?? 0) + 1; }
  const audit = {
    transactionsRetained: world.transactions.length,
    ledgerChargeEntries: perBooking.size, ledgerChargeCents: ledgerCents,
    maxChargesPerBooking: Math.max(0, ...perBooking.values()),
    chargesMatchStats: ledgerCents === state.stats.chargedCents && perBooking.size === state.stats.completed,
    chargedBookingsAllCompleted: [...perBooking.keys()].every(id => state.bookings[id]?.status === 'completed' || !Object.hasOwn(state.bookings, id)),
    nonCompletedCharged: retained.filter(b => b.status !== 'completed' && (b.chargedCents !== 0 || perBooking.has(b.id))).length,
    openBookings: retained.filter(isOpenBooking).length, openServiceTasks: sim.scheduler.pending.filter(task => task.kind === 'services.due').length,
  };
  const finalText = serializeSave(sim.snapshot());
  const restored = Simulation.fromSave(parseSave(finalText));
  assertWorldIntegrity(restored.world);
  const restoreEqual = serializeSave(restored.snapshot()) === finalText;
  const summary = {
    phase: '15.4', kind: 'complete-run', implementation: 'review-fixed (projected spaces, interruption, scoped activity release)', ...config, completedHours: counters.hours, finalWorldTime: world.time, resumes: counters.resumes,
    creationWallMs: Math.round(creationWallMs), advanceWallMs: Math.round(counters.wallMs),
    citizens: Object.keys(world.citizens).length, aliveCitizens: Object.values(world.citizens).filter(c => c.alive).length,
    service: state.definitions, finalStats: state.stats,
    harness: { travelStarted: counters.travelStarted, travelRefused: counters.travelRefused, booked: counters.booked, exits: counters.exits, refusedByReason: counters.bookRefused },
    retainedBookings: { count: retained.length, byStatus, cancelledByReason: byReason }, audit,
    spaceStats: world.spaces!.stats, daily,
    finalWorldSha256: sha(finalText), finalCheckpointBytes: Buffer.byteLength(finalText),
    restore: { restoredIntegrity: 'ok', restoredCanonicalBytesEqual: restoreEqual },
    runtime: { node: process.version, platform: process.platform },
  };
  if (options.summary) atomicWrite(options.summary, `${JSON.stringify(summary, null, 2)}\n`);
  log(JSON.stringify({ done: true, restoreEqual, finalStats: state.stats, audit, finalWorldSha256: summary.finalWorldSha256 }));
  sim.dispose(); restored.dispose();
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const arg = (name: string, fallback?: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1]! : fallback; };
  const at = arg('resume-at-day');
  const summary = runServicesScale({ population: Number(arg('population', '300')), days: Number(arg('days', '15')), seed: arg('seed', 'phase154-scale')!,
    out: arg('out', 'artifacts/runs/phase15.4/run')!, summary: arg('summary'), resume: args.includes('--resume'), combined: args.includes('--combined'), ...(at ? { resumeAtDay: Number(at) } : {}) });
  if (!summary.restore.restoredCanonicalBytesEqual || !summary.audit.chargesMatchStats || summary.audit.maxChargesPerBooking > 1 || summary.audit.nonCompletedCharged) process.exitCode = 1;
}
