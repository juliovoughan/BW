/**
 * Phase 15.5 injury / rest / clinic-care scale run (short option: 300 residents x 15 days). One city, opt-in spaces,
 * services and care, phase13 workload, non-interruptible 60-minute advances, one in-process save/restore at a chosen
 * day. Every six hours the harness injures the next resident of a deterministic rotation; every other injured resident
 * "seeks care": a real mobility journey to the clinic, the 15.0 space admission, then a real 15.4 booking
 * (`requestCare`). The harness keeps no hidden state besides its counters, which survive the restore, so the resumed
 * run must equal the straight run. Only compact synthetic metrics are written: no saves and no logs.
 *
 * The default phase13 city has no building of kind clinic. The fixture relabels its first public-space shop as a clinic
 * before services are enabled (the same fixture the 15.4/15.5 tests use); nothing else is edited.
 *
 * CLI:  npx tsx tools/audit/phase155-care-run.ts --population 300 --days 15 --seed phase155-scale --resume-at-day 7 \
 *         --summary artifacts/phases/phase-15/15.5-health-care/scale-run-300-15d.json
 */
import { createHash } from 'node:crypto';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { assertWorldIntegrity, isOpenBooking, parseSave, serializeSave, type Injury } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';

export interface CareScaleOptions { population: number; days: number; seed: string; summary?: string; resumeAtDay?: number; log?: (line: string) => void }
interface Counters { hours: number; wallMs: number; injected: number; injectRefused: number; travelStarted: number; travelRefused: number; booked: number;
  bookRefused: Record<string, number>; exits: number; workWhileInjured: number; restores: number }
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const atomicWrite = (path: string, text: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(`${path}.tmp`, text); renameSync(`${path}.tmp`, path); };
const serial = (injury: Injury) => Number(injury.id.slice('injury:'.length));

function createClinicWorld(options: CareScaleOptions): Simulation {
  const seed = Simulation.create({ workload: 'phase13', population: options.population, seed: options.seed, spaces: true });
  const save = parseSave(serializeSave(seed.snapshot()));
  seed.dispose();
  const space = Object.values(save.world.spaces!.spaces).sort((a, b) => a.id < b.id ? -1 : 1)
    .find(s => s.access.includes('public') && save.world.buildings[s.buildingId]?.kind === 'shop');
  if (!space) throw new Error('The city has no public shop space to use as the clinic fixture.');
  save.world.buildings[space.buildingId]!.kind = 'clinic';
  return Simulation.fromSave(save, { services: true, care: true });
}

function drive(sim: Simulation, c: Counters): void {
  const { world } = sim, def = Object.values(world.services!.definitions)[0]!;
  const building = world.buildings[def.buildingId]!, spaces = world.spaces!;
  const staff = new Set(building.employees);
  // Safety sample: an injured resident must not be inside a work activity that started after the injury.
  const open = Object.values(world.care!.injuries).filter(i => i.status === 'open').sort((a, b) => serial(a) - serial(b));
  for (const injury of open) {
    const a = world.citizens[injury.actorId]!.activity;
    if (a.kind === 'working' && a.startedAt >= injury.startedAt) c.workWhileInjured++;
  }
  // 1. A new injury every six hours, from a deterministic rotation of residents who are neither clinic staff nor hurt.
  if (c.hours % 6 === 3) {
    const hurt = new Set(open.map(i => i.actorId));
    const pool = Object.keys(world.citizens).sort().filter(id => world.citizens[id]!.alive && !staff.has(id) && !hurt.has(id) && world.life!.jobs[id]?.workplaceId !== building.id);
    const target = pool[(c.injected * 7 + 3) % pool.length];
    const result = target === undefined ? { ok: false } : sim.injure(target, (c.injected % 3 + 1) as 1 | 2 | 3);
    if (result.ok) c.injected++; else c.injectRefused++;
  }
  // 2. Every second injury seeks care: walk to the clinic, get in, book the real service; leave when done.
  const bookings = Object.values(world.services!.bookings);
  const busy = (id: string) => bookings.some(b => isOpenBooking(b) && (b.customerId === id || b.workerId === id));
  for (const injury of open) {
    if (serial(injury) % 2 !== 0) continue;
    const id = injury.actorId;
    if (spaces.occupants[id] === def.spaceId) {
      if (injury.treatedAt !== undefined || busy(id)) continue;
      const result = sim.requestCare(id);
      if (result.ok) c.booked++; else { const key = (result.reason ?? 'unknown').replace(/\d+/g, '#'); c.bookRefused[key] = (c.bookRefused[key] ?? 0) + 1; }
    } else if (injury.treatedAt === undefined && spaces.occupants[id] === undefined && world.mobility!.journeys[id]?.status !== 'in-transit' && !busy(id)) {
      const trip = sim.mobility!.travel(id, { ...building.position }, 'other', building.id);
      if (trip.ok) c.travelStarted++; else c.travelRefused++;
    }
  }
  // Residents inside the clinic who no longer need it leave through the door.
  for (const [actorId, spaceId] of Object.entries(spaces.occupants).sort()) {
    if (spaceId !== def.spaceId || staff.has(actorId) || !world.citizens[actorId] || busy(actorId)) continue;
    if (!open.some(i => i.actorId === actorId && i.treatedAt === undefined)) { if (sim.spaces!.exit(actorId).ok) c.exits++; }
  }
}

export function runCareScale(options: CareScaleOptions) {
  const log = options.log ?? (line => console.log(line));
  const totalHours = options.days * 24, advanceMinutes = 60;
  const t0 = performance.now();
  let sim = createClinicWorld(options);
  const creationWallMs = performance.now() - t0;
  const counters: Counters = { hours: 0, wallMs: 0, injected: 0, injectRefused: 0, travelStarted: 0, travelRefused: 0, booked: 0, bookRefused: {}, exits: 0, workWhileInjured: 0, restores: 0 };
  const daily: { day: number; sha256: string; care: unknown; services: unknown }[] = [];
  log(JSON.stringify({ created: true, creationWallMs: Math.round(creationWallMs), citizens: Object.keys(sim.world.citizens).length, service: sim.world.services!.definitions }));
  while (counters.hours < totalHours) {
    drive(sim, counters);
    const t = performance.now();
    sim.advance(advanceMinutes, { interruptible: false });
    counters.wallMs += performance.now() - t; counters.hours++;
    if (counters.hours % 24 === 0) {
      assertWorldIntegrity(sim.world);
      const text = serializeSave(sim.snapshot()), day = counters.hours / 24;
      daily.push({ day, sha256: sha(text), care: structuredClone(sim.world.care!.stats), services: structuredClone(sim.world.services!.stats) });
      log(JSON.stringify({ day, care: sim.world.care!.stats, services: sim.world.services!.stats }));
      if (options.resumeAtDay === day && !counters.restores) {
        sim.dispose(); sim = Simulation.fromSave(parseSave(text)); counters.restores++;
        log(JSON.stringify({ restoredInProcess: true, day, openInjuries: Object.values(sim.world.care!.injuries).filter(i => i.status === 'open').length }));
      }
    }
  }
  assertWorldIntegrity(sim.world);
  const world = sim.world, care = world.care!, services = world.services!;
  const all = Object.values(care.injuries);
  // Ledger audit over the retained transactions: one `Service: <id>` entry per completed booking, none for any other.
  const perBooking = new Map<string, number>(); let ledgerCents = 0;
  for (const tx of world.transactions) if (tx.reason.startsWith('Service: ')) {
    const id = tx.reason.slice('Service: '.length); perBooking.set(id, (perBooking.get(id) ?? 0) + 1); ledgerCents += tx.amountCents;
  }
  const treated = all.filter(i => i.treatedBy !== undefined);
  const byStatus: Record<string, number> = {};
  for (const i of all) byStatus[i.status] = (byStatus[i.status] ?? 0) + 1;
  const mean = (values: number[]) => values.length ? Math.round(values.reduce((n, v) => n + v, 0) / values.length) : null;
  const healed = all.filter(i => i.status === 'healed');
  const healedTreated = healed.filter(i => i.treatedBy !== undefined), healedPlain = healed.filter(i => i.treatedBy === undefined);
  const audit = {
    treatedInjuries: treated.length,
    treatedBookingsAllChargedOnce: treated.every(i => perBooking.get(i.treatedBy!) === 1 || services.bookings[i.treatedBy!] === undefined),
    treatedBookingsCompleted: treated.every(i => services.bookings[i.treatedBy!]?.status === 'completed' || services.bookings[i.treatedBy!] === undefined),
    treatedNeverDuplicated: new Set(treated.map(i => i.treatedBy)).size === treated.length,
    maxChargesPerBooking: Math.max(0, ...perBooking.values()),
    ledgerChargeEntries: perBooking.size, ledgerChargeCents: ledgerCents,
    serviceChargesMatchStats: ledgerCents === services.stats.chargedCents && perBooking.size === services.stats.completed,
    nonCompletedCharged: Object.values(services.bookings).filter(b => b.status !== 'completed' && (b.chargedCents !== 0 || perBooking.has(b.id))).length,
    treatedStatMatchesRecords: care.stats.treated === treated.length,
    openHurtBelowFullHealth: all.filter(i => i.status === 'open').every(i => world.citizens[i.actorId]!.health < i.healthBefore),
    workStartedWhileInjuredSamples: counters.workWhileInjured,
    openServiceTasks: sim.scheduler.pending.filter(task => task.kind === 'services.due').length,
    careTaskPresentIffOpen: sim.scheduler.hasTask('care:recover') === all.some(i => i.status === 'open'),
  };
  const finalText = serializeSave(sim.snapshot());
  const restored = Simulation.fromSave(parseSave(finalText));
  assertWorldIntegrity(restored.world);
  const summary = {
    phase: '15.5', kind: 'complete-run', population: options.population, days: options.days, seed: options.seed, workload: 'phase13', advanceMinutes,
    clinicFixture: 'first public-space shop relabelled clinic before services were enabled',
    completedHours: counters.hours, finalWorldTime: world.time, restores: counters.restores,
    creationWallMs: Math.round(creationWallMs), advanceWallMs: Math.round(counters.wallMs),
    citizens: Object.keys(world.citizens).length, aliveCitizens: Object.values(world.citizens).filter(c => c.alive).length,
    care: { stats: care.stats, retainedByStatus: byStatus,
      rest: { restedMinutesTotal: all.reduce((n, i) => n + i.restedMinutes, 0), injuriesWithRest: all.filter(i => i.restedMinutes > 0).length,
        meanMinutesToHealPlain: mean(healedPlain.map(i => i.endedAt! - i.startedAt)), meanMinutesToHealTreated: mean(healedTreated.map(i => i.endedAt! - i.startedAt)),
        meanNeedMinutesPlain: mean(healedPlain.map(i => i.needMinutes)), meanNeedMinutesTreated: mean(healedTreated.map(i => i.needMinutes)) } },
    services: { stats: services.stats },
    harness: { injected: counters.injected, injectRefused: counters.injectRefused, travelStarted: counters.travelStarted, travelRefused: counters.travelRefused, booked: counters.booked, exits: counters.exits, refusedByReason: counters.bookRefused },
    audit, daily,
    finalWorldSha256: sha(finalText), finalCheckpointBytes: Buffer.byteLength(finalText),
    restore: { restoredIntegrity: 'ok', restoredCanonicalBytesEqual: serializeSave(restored.snapshot()) === finalText },
    runtime: { node: process.version, platform: process.platform },
  };
  if (options.summary) atomicWrite(options.summary, `${JSON.stringify(summary, null, 2)}\n`);
  log(JSON.stringify({ done: true, care: care.stats, services: services.stats, audit, finalWorldSha256: summary.finalWorldSha256 }));
  sim.dispose(); restored.dispose();
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const arg = (name: string, fallback?: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1]! : fallback; };
  const at = arg('resume-at-day');
  const summary = runCareScale({ population: Number(arg('population', '300')), days: Number(arg('days', '15')), seed: arg('seed', 'phase155-scale')!,
    summary: arg('summary'), ...(at ? { resumeAtDay: Number(at) } : {}) });
  const a = summary.audit;
  if (!summary.restore.restoredCanonicalBytesEqual || !a.serviceChargesMatchStats || a.maxChargesPerBooking > 1 || a.nonCompletedCharged || !a.treatedNeverDuplicated
    || !a.treatedBookingsAllChargedOnce || !a.treatedStatMatchesRecords || a.workStartedWhileInjuredSamples) process.exitCode = 1;
}
