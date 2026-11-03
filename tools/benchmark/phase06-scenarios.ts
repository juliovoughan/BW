import { mutableReportOutput } from '../report/mutable-output';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertWorldIntegrity } from '@blackwater/core';
import { createSimulation, Simulation } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { assertConserved, conservedTotals, socioeconomicMetrics, sourceProvenance } from './phase05-common';

export type UrbanScenarioKind = 'growth' | 'expansion' | 'blocked';
/** Scenario definitions change initial opportunities and constraints only. Every
 * resulting hire, delivery, project and wage is decided by the ordinary runtime.
 */
export function createUrbanScenario(kind: UrbanScenarioKind, options: { population?: number; seed?: string } = {}): Simulation {
  const initial = createSimulation({ population: options.population ?? 100, seed: options.seed ?? `phase06-urban-${kind}-v1`, workload: 'phase06' });
  if (kind === 'growth') return initial;
  const save = initial.snapshot(); initial.dispose();
  if (kind === 'expansion') {
    // Spare housing isolates productive investment from the competing housing
    // opportunity. A small existing forestry warehouse makes storage a genuine
    // bottleneck rather than marking a project as desired by the test.
    for (const building of Object.values(save.world.buildings)) if (building.kind === 'home') building.capacity *= 2;
    save.world.industry!.facilities['industry:forestry']!.storageCapacity = 4;
  } else if (kind === 'blocked') {
    // All physical equipment is retained, but outside the contractor's custody.
    const builderId = save.world.property!.builderId, playerId = save.world.player.id;
    const quantity = save.world.life!.inventories[builderId]!['construction-equipment'] ?? 0;
    save.world.life!.inventories[builderId]!['construction-equipment'] = 0;
    save.world.life!.inventories[playerId]!['construction-equipment'] = (save.world.life!.inventories[playerId]!['construction-equipment'] ?? 0) + quantity;
    save.world.property!.settings.failureMinutes = 1440;
  }
  assertWorldIntegrity(save.world); return Simulation.fromSave(save);
}

export async function runUrbanScenario(kind: UrbanScenarioKind, options: { population?: number; seed?: string; days?: number } = {}) {
  const source = await sourceProvenance(), simulation = createUrbanScenario(kind, options), totals = conservedTotals(simulation.world), samples: Record<string, unknown>[] = [];
  const startedAt = new Date().toISOString(), started = performance.now(), initialHousingCapacity = Object.values(simulation.world.buildings).filter(b => b.kind === 'home').reduce((n, b) => n + b.capacity, 0);
  try {
    for (let day = 1; day <= (options.days ?? 7); day++) {
      const at = performance.now(); simulation.advance(1440, { interruptible: false });
      assertWorldIntegrity(simulation.world); assertConserved(simulation.world, totals); assert.deepEqual(simulation.bus.errors, []);
      samples.push({ day, time: simulation.world.time, advanceMs: performance.now() - at,
        facilities: Object.values(simulation.world.industry!.facilities).map(f => ({ id: f.id, recipeId: f.recipeId, totalBatches: f.totalBatches, totalProduced: f.totalProduced, bottleneck: f.bottleneck, observedDemand: f.observedDemand, storageCapacity: f.storageCapacity, expansionReceipts: Object.keys(f.completedExpansions) })),
        industry: structuredClone(simulation.world.industry!.stats), property: structuredClone(simulation.world.property!.stats), mobility: structuredClone(simulation.world.mobility!.stats),
        pendingTasks: simulation.scheduler.pending.length, metrics: socioeconomicMetrics(simulation.world) });
    }
    const projects = Object.values(simulation.world.property!.projects), final = socioeconomicMetrics(simulation.world);
    const report = { version: 'phase06-urban-scenarios-v1', kind, source, startedAt, endedAt: new Date().toISOString(), elapsedMs: performance.now() - started,
      parameters: { population: options.population ?? 100, seed: simulation.world.seed, days: options.days ?? 7 }, initialHousingCapacity,
      initialTotals: totals, finalTotals: conservedTotals(simulation.world), samples, final,
      projects: structuredClone(projects), consumedGoods: { ...simulation.world.industry!.consumedGoods }, producedGoods: { ...simulation.world.industry!.producedGoods },
      facilities: Object.values(simulation.world.industry!.facilities).map(f => ({ id: f.id, completedExpansions: { ...f.completedExpansions }, storageCapacity: f.storageCapacity })),
      completedShipments: Object.values(simulation.world.mobility!.shipments).filter(s => s.status === 'delivered').map(s => ({ id: s.id, fromId: s.fromId, toId: s.toId, goodId: s.goodId, quantity: s.quantity, placedAt: s.placedAt, deliveredAt: s.deliveredAt, feeCents: s.feeCents, delayMinutes: s.delayMinutes })),
      findings: { housesBuilt: projects.filter(p => p.kind === 'housing' && p.status === 'completed').length, productiveExpansions: projects.filter(p => p.kind === 'productive' && p.status === 'completed').length,
        failedProjects: projects.filter(p => p.status === 'failed').length, rentPaidCents: simulation.world.property!.stats.rentPaidCents, conserved: true, eventBusErrors: 0 },
      limitations: ['Functional scenario evidence; these timings are not repeated performance medians.', 'Initial scenario constraints are explicit. No selected NPC, shipment or project is forced to succeed.'] };
    assert.equal((await sourceProvenance()).runtimeSha256, source.runtimeSha256, 'Source changed during scenario.'); return report;
  } finally { simulation.dispose(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = argumentsMap(), kinds = (args.get('scenarios') ?? 'growth,expansion,blocked').split(',') as UrbanScenarioKind[];
  if (kinds.some(kind => !['growth', 'expansion', 'blocked'].includes(kind))) throw new Error('Unknown urban scenario.');
  const output = await mutableReportOutput(args.get('output') ?? 'artifacts/runs/phase-06/urban-scenarios-latest.json'), reports = [];
  await mkdir(dirname(output), { recursive: true });
  for (const kind of kinds) {
    const report = await runUrbanScenario(kind, { population: integerArgument(args, 'population', 100), days: integerArgument(args, 'days', 7) });
    reports.push(report); await writeFile(output, JSON.stringify({ status: 'running', reports }, null, 2) + '\n');
    console.log(JSON.stringify({ kind, findings: report.findings }));
  }
  await writeFile(output, JSON.stringify({ status: 'complete', command: [process.execPath, ...process.argv.slice(1)], reports }, null, 2) + '\n');
}
