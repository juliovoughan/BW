import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { PerformanceObserver } from 'node:perf_hooks';
import { getHeapStatistics } from 'node:v8';
import { industryAccountingCorrections, regionalCargo } from '@blackwater/core';
import type { WorldState } from '@blackwater/core';

export interface MemorySample { atMs: number; heapUsed: number; heapTotal: number; rss: number; external: number; arrayBuffers: number; heapLimit: number; availableHeap: number }
export function memorySample(): MemorySample {
  const m = process.memoryUsage(), v8 = getHeapStatistics();
  return { atMs: performance.now(), ...m, heapLimit: v8.heap_size_limit, availableHeap: v8.total_available_size };
}
export function observeGc() {
  const events: { atMs: number; durationMs: number; kind: number }[] = [];
  const observer = new PerformanceObserver(list => {
    for (const entry of list.getEntries()) {
      const detail = (entry as PerformanceEntry & { detail?: { kind?: number } }).detail;
      events.push({ atMs: entry.startTime, durationMs: entry.duration, kind: detail?.kind ?? 0 });
    }
  });
  observer.observe({ entryTypes: ['gc'] });
  return { events, stop() { observer.disconnect(); }, summary: () => ({ count: events.length, durationMs: events.reduce((n, e) => n + e.durationMs, 0), maxPauseMs: Math.max(0, ...events.map(e => e.durationMs)) }) };
}

/** Endurance checks include the explicitly represented exterior and stock in transit. */
export function conservedTotals(world: WorldState) {
  const life = world.life;
  if (!life) throw new Error('The verification workload requires LifeState.');
  const inventory = Object.values(life.inventories);
  const orders = Object.values(world.transport?.orders ?? {});
  const economic = Reflect.get(world,'economics') as { nutritionCorrectionUnits: number; consumedGoods: Record<string,number>; businesses: Record<string,{ovens:number;project?:{status:string;ovens:number;materialQuantity:number}}> ; stats:{materialsConsumed:number} } | undefined;
  const businesses = Object.values(economic?.businesses ?? {});
  const cargo = regionalCargo(world), corrections = industryAccountingCorrections(world);
  const spoilage = life.foodShelfLife?.wasteByGood;
  const expiredFoodEquivalents = (spoilage?.bread?.units ?? 0) + 2 * (spoilage?.flour?.units ?? 0) + (spoilage?.cracker?.units ?? 0) / 2;
  // Cargo holds annotate quantities already counted below. An action's prepared
  // servings are physically in neither inventory nor freight until settlement.
  let preparedFood = 0;
  const shelf = life.foodShelfLife;
  if (shelf) for (const [id, goods] of Object.entries(shelf.holds)) if (id.startsWith('food:action:')) {
    for (const lot of goods.bread ?? []) preparedFood += lot[1];
    for (const lot of goods.cracker ?? []) preparedFood += lot[1] / 2;
  }
  const industrialFood = world.industry ? (cargo.bread ?? 0) + 2 * (cargo.flour ?? 0) + (cargo.cracker ?? 0) / 2
    + (corrections.bread ?? 0) + 2 * (corrections.flour ?? 0) + (corrections.cracker ?? 0) / 2 : 0;
  const industrialMaterials = world.industry ? (cargo['building-material'] ?? 0) + (corrections['building-material'] ?? 0)
    + (world.property?.stats.materialsConsumed ?? 0) + Object.values(world.property?.projects ?? {}).reduce((n, p) => n + p.reservedMaterial, 0) : 0;
  const industrialGoods = world.industry ? Object.fromEntries(['standing-grain','wheat','standing-timber','raw-timber','industry-machine','construction-equipment'].map(id => [id,
    inventory.reduce((n, goods) => n + (goods[id] ?? 0), 0) + orders.reduce((n, order) => n + (order.goodId === id ? order.cargoQuantity : 0), 0)
      + (cargo[id] ?? 0) + (corrections[id] ?? 0)])) : undefined;
  return {
    moneyCents: Object.values(world.accounts).reduce((n, a) => n + a.balanceCents, 0),
    foodEquivalents: industrialFood + expiredFoodEquivalents + preparedFood + inventory.reduce((n, g) => n + (g.bread ?? 0) + 2 * (g.flour ?? 0) + (g.cracker ?? 0) / 2, 0) + life.stats.consumed + (economic?.nutritionCorrectionUnits ?? 0) / 40
      + orders.reduce((n, o) => n + o.cargoQuantity * (o.goodId === 'bread' ? 1 : o.goodId === 'flour' ? 2 : o.goodId === 'cracker' ? .5 : 0), 0),
    water: (cargo.water ?? 0) + (corrections.water ?? 0) + inventory.reduce((n, g) => n + (g.water ?? 0), 0) + orders.reduce((n, o) => n + (o.goodId === 'water' ? o.cargoQuantity : 0), 0) + (economic?.consumedGoods.water ?? 0),
    ...(economic ? {
      ovens: (cargo.oven ?? 0) + (corrections.oven ?? 0) + inventory.reduce((n,g)=>n+(g.oven??0),0)+orders.reduce((n,o)=>n+(o.goodId==='oven'?o.cargoQuantity:0),0)+businesses.reduce((n,b)=>n+b.ovens+(b.project?.status==='building'?b.project.ovens:0),0),
      materials: industrialMaterials + inventory.reduce((n,g)=>n+(g['building-material']??0),0)+orders.reduce((n,o)=>n+(o.goodId==='building-material'?o.cargoQuantity:0),0)+economic.stats.materialsConsumed+businesses.reduce((n,b)=>n+(b.project?.status==='building'?b.project.materialQuantity:0),0),
    } : {}),
    ...(industrialGoods ? { industrialGoods } : {}),
  };
}
export function assertConserved(world: WorldState, initial: ReturnType<typeof conservedTotals>) {
  assert.deepEqual(conservedTotals(world), initial, 'Money or bread/flour/cargo/water conservation failed.');
}

function extension(world: WorldState, key: string): Record<string, unknown> | undefined {
  const value: unknown = Reflect.get(world, key);
  return value && typeof value === 'object' ? value as Record<string, unknown> : undefined;
}
export function residentIds(world: WorldState): string[] {
  const residency = extension(world, 'demography')?.residency as Record<string, { status: string }> | undefined;
  return Object.keys(world.citizens).filter(id => world.citizens[id]!.alive && (!residency?.[id] || residency[id]!.status === 'resident'));
}
export function socioeconomicMetrics(world: WorldState) {
  const ids = residentIds(world), citizens = ids.map(id => world.citizens[id]!);
  const hunger = citizens.map(c => c.needs.hunger).sort((a, b) => a - b);
  const money = citizens.map(c => world.accounts[c.accountId]!.balanceCents).sort((a, b) => a - b);
  const economics = extension(world, 'economics'), demography = extension(world, 'demography');
  const businesses = Object.values((economics?.businesses ?? {}) as Record<string, Record<string, unknown>>);
  const total = (key: string) => businesses.reduce((n, business) => n + Number(business[key] ?? 0), 0);
  return { residents: ids.length, allCitizens: Object.keys(world.citizens).length, archivedDead: Object.keys(world.archives).length,
    jobs: ids.filter(id => world.life?.jobs[id]).length, unemployed: ids.filter(id => !world.life?.jobs[id]).length,
    housingOccupants: Object.values(world.buildings).reduce((n, b) => n + b.residents.length, 0),
    housingCapacity: Object.values(world.buildings).filter(b => b.kind === 'home').reduce((n, b) => n + b.capacity, 0),
    needs: { meanHunger: hunger.reduce((n, h) => n + h, 0) / Math.max(1, ids.length), hungerAtLeast90: hunger.filter(h => h >= 90).length,
      hungerP50: hunger[Math.floor(hunger.length * .5)] ?? 0, hungerP95: hunger[Math.min(hunger.length - 1, Math.floor(hunger.length * .95))] ?? 0 },
    citizenCashMedian: money[Math.floor(money.length / 2)] ?? 0,
    life: { ...world.life!.stats }, economy: economics ? { stats: structuredClone(economics.stats), businessCount: businesses.length,
      physicalNeed: total('physicalNeed'), desiredFoodPerDay: total('desiredFoodPerDay'), effectiveDemand: total('effectiveDemand'), potentialFoodPerDay: total('potentialFoodPerDay'),
      unmetDemand: total('unmetDemand'), installedOvens: total('ovens'), totalProduced: total('totalProduced'), totalSales: total('totalSales'),
      totalRevenueCents: total('totalRevenueCents'), totalInputCostCents: total('totalInputCostCents'), totalWageCostCents: total('totalWageCostCents'),
      statuses: businesses.reduce<Record<string, number>>((n, b) => { const key = String(b.status ?? 'unknown'); n[key] = (n[key] ?? 0) + 1; return n; }, {}) } : undefined,
    demography: demography ? { stats: structuredClone(demography.stats), trips: Object.keys(demography.trips as object ?? {}).length } : undefined,
    markets: Object.values(world.life!.markets).map(m => ({ id: m.buildingId, bread: world.life!.inventories[m.buildingId]?.bread ?? 0, flour: world.life!.inventories[m.buildingId]?.flour ?? 0, prices: { ...m.prices } })),
    social: world.society ? { ...world.society.stats } : undefined, autonomy: world.autonomy ? { ...world.autonomy.stats } : undefined,
    ecology: world.ecology ? { ...world.ecology.stats } : undefined, transport: world.transport ? { ...world.transport.stats } : undefined };
}

export const quantile = (sorted: readonly number[], q: number): number => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0;
export function measuredPeak(samples: readonly MemorySample[]) {
  const result: Record<string, number> = {};
  for (const key of ['heapUsed', 'heapTotal', 'rss', 'external', 'arrayBuffers'] as const) result[key] = Math.max(0, ...samples.map(s => s[key]));
  return { sampled: result, processMaxRssBytes: process.resourceUsage().maxRSS * 1024 };
}

/** Runtime/input source fingerprint, independent of generated reports and documentation. */
export async function sourceProvenance(root = process.cwd()) {
  const files: string[] = [];
  async function visit(path: string) {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const child = join(path, entry.name);
      if (entry.isDirectory()) await visit(child);
      else if (entry.isFile() && /\.(ts|json)$/.test(entry.name) && !entry.name.endsWith('.test.ts')) files.push(child);
    }
  }
  for (const directory of ['packages', 'apps/tools']) await visit(join(root, directory));
  for (const file of ['package.json', 'package-lock.json', 'tsconfig.json']) files.push(join(root, file));
  files.sort(); const hash = createHash('sha256');
  for (const file of files) { hash.update(relative(root, file)); hash.update('\0'); hash.update(await readFile(file)); hash.update('\0'); }
  let commit: string | null = null, dirty: boolean | null = null;
  try {
    commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    dirty = !!execFileSync('git', ['status', '--porcelain', '--untracked-files=normal', '--', 'packages', 'apps/tools', 'package.json', 'package-lock.json', 'tsconfig.json'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch { /* Exported source distributions do not require Git metadata. */ }
  return { commit, runtimeDirty: dirty, runtimeSha256: hash.digest('hex'), fingerprintFiles: files.length };
}
