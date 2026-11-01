import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { assertWorldIntegrity, type EconomicSettings, type SaveSnapshot, type WorldCommand } from '@blackwater/core';
import { createSimulation, Simulation } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { assertConserved, conservedTotals, socioeconomicMetrics } from './phase05-common';

export type EconomicScenarioId = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';
export interface EconomicScenarioDefinition { id: EconomicScenarioId; title: string; population: number; days: number; settings?: Partial<EconomicSettings>; hungryStart?: boolean; capitalRestricted?: boolean; logisticsDays?: number; workerDeparture?: boolean }
export const economicScenarios: Readonly<Record<EconomicScenarioId, EconomicScenarioDefinition>> = {
  A: { id: 'A', title: 'Scarcity with resources and investable productive capacity', population: 600, days: 14, settings: { machineBatchesPerHour: 8 } },
  B: { id: 'B', title: 'Severe financing and logistical constraints', population: 100, days: 18, capitalRestricted: true, logisticsDays: 30 },
  C: { id: 'C', title: 'Acute initial demand followed by satiation and investment exposure', population: 600, days: 14, settings: { machineBatchesPerHour: 8 }, hungryStart: true },
  D: { id: 'D', title: 'Consenting productive workers leave during a resource shortage', population: 300, days: 7, workerDeparture: true },
  E: { id: 'E', title: 'Existing flour cargo delayed by an environmental/logistical interruption', population: 100, days: 7, logisticsDays: 2 },
  F: { id: 'F', title: 'Capacity compatible with local demand and finite resources', population: 100, days: 14 },
};

/** Only initial conditions differ. No subsequent command injects food, cash or a recovery result. */
export function createEconomicScenario(definition: EconomicScenarioDefinition, options: { seed?: string; population?: number } = {}): { simulation: Simulation; setup: string[]; initialTotals: ReturnType<typeof conservedTotals>; focalBusinessId: string } {
  const population = options.population ?? definition.population, seed = options.seed ?? `phase05-scenario-${definition.id}-v1`;
  const original = createSimulation({ seed, population, workload: 'phase05' });
  const snapshot: SaveSnapshot = original.snapshot(); original.dispose();
  Object.assign(snapshot.world.economics!.settings, definition.settings ?? {});
  const simulation = Simulation.fromSave(snapshot), { world } = simulation, initialTotals = conservedTotals(world), setup: string[] = [];
  const businesses = Object.keys(world.economics!.businesses).sort(), focalBusinessId = businesses[0]!;
  const commands: WorldCommand[] = [];
  if (definition.hungryStart) {
    for (const citizen of Object.values(world.citizens)) commands.push({ type: 'citizen.update', citizenId: citizen.id, patch: { needs: { ...citizen.needs, hunger: 95 } } });
    setup.push('Initial adult population has hunger 95; preferences, inventories, cash and identities unchanged.');
  }
  if (definition.capitalRestricted) {
    for (const id of businesses) {
      const accountId = world.buildings[id]!.accountId, amountCents = world.accounts[accountId]!.balanceCents;
      if (amountCents) commands.push({ type: 'money.transfer', from: accountId, to: world.transport!.outsideAccountId, amountCents, reason: 'Initial scenario: business capital is held outside the city' });
      for (const goodId of ['bread', 'flour', 'cracker']) {
        const quantity = world.life!.inventories[id]?.[goodId] ?? 0;
        if (quantity) commands.push({ type: 'goods.adjust', ownerId: id, goodId, delta: -quantity, reason: 'Initial scarce local allocation' }, { type: 'goods.adjust', ownerId: 'world', goodId, delta: quantity, reason: 'Initial exterior allocation, not destroyed stock' });
      }
    }
    setup.push('Initial business cash and retail food reallocated to the explicit exterior; global resources unchanged.');
  }
  if (commands.length) {
    const result = simulation.resolver.resolve([{ id: `scenario:${definition.id}:initial`, source: 'scenario-initialization', priority: 100, commands }]);
    assert.deepEqual(result.rejected, []);
  }
  if (definition.id === 'E') {
    const importResult = simulation.transport!.import(focalBusinessId, 'flour', 16); assert.equal(importResult.ok, true, importResult.reason);
    simulation.environment.startStorm(world.buildings[focalBusinessId]!.position.regionId, 360);
    setup.push('An actual paid, reserved flour order precedes the storm and route closure.');
  }
  if (definition.logisticsDays) {
    for (const route of Object.values(world.transport!.routes)) { const result = simulation.transport!.closeRoute(route.id, world.time + definition.logisticsDays * 1440); assert.equal(result.ok, true, result.reason); }
    setup.push(`Initial routes blocked until ${world.time + definition.logisticsDays * 1440}; no orders are deleted.`);
  }
  if (definition.workerDeparture) {
    const ids = world.buildings[focalBusinessId]!.employees.filter(id => world.citizens[id]!.origin !== 'manual');
    const households=new Map<string,string[]>();for(const id of ids){const home=world.citizens[id]!.homeId;const party=households.get(home)??[];party.push(id);households.set(home,party);}
    for (const group of households.values()) { const result = simulation.demography!.depart(group, group, 'Voluntary worker relocation during the initial crisis'); assert.equal(result.ok, true, result.reason); }
    setup.push(`${ids.length} existing consenting workers pay their real relocation fares; no new people are generated.`);
  }
  assertConserved(world, initialTotals); assertWorldIntegrity(world);
  return { simulation, setup, initialTotals, focalBusinessId };
}

export async function runEconomicScenario(definition: EconomicScenarioDefinition, options: { seed?: string; population?: number; days?: number } = {}) {
  const { simulation, setup, initialTotals, focalBusinessId } = createEconomicScenario(definition, options), days = options.days ?? definition.days;
  const samples = [{ day: 0, time: simulation.world.time, ...socioeconomicMetrics(simulation.world) }], start = performance.now();
  for (let day = 1; day <= days; day++) {
    simulation.advance(1440, { interruptible: false }); assertConserved(simulation.world, initialTotals); assert.deepEqual(simulation.bus.errors, []); assertWorldIntegrity(simulation.world);
    samples.push({ day, time: simulation.world.time, ...socioeconomicMetrics(simulation.world) }); await setImmediate();
  }
  const world = simulation.world, businesses = Object.values(world.economics!.businesses), prices = samples.flatMap(s => s.markets.map(m => m.prices.bread ?? 0)), hunger = samples.map(s => s.needs.hungerAtLeast90);
  const observations = { projectsStarted: world.economics!.stats.projectsStarted, projectsCompleted: world.economics!.stats.projectsCompleted, hires: world.economics!.stats.hires,
    dismissals: world.economics!.stats.dismissals, closures: world.economics!.stats.closures, openings: world.economics!.stats.openings,
    departures: world.demography!.stats.departures, returns: world.demography!.stats.returns, deliveries: world.transport!.stats.ordersDelivered,
    imports: world.transport!.stats.imported, exports: world.transport!.stats.exported, delays: world.transport!.stats.delays,
    minBreadPriceCents: Math.min(...prices), maxBreadPriceCents: Math.max(...prices), peakHungry: Math.max(...hunger), finalHungry: hunger.at(-1) ?? 0,
    totalOvens: businesses.reduce((n, b) => n + b.ovens, 0), businessesWithLossInRetainedHistory: businesses.filter(b => b.history.some(h => h.profitCents < 0)).length,
    peakDesiredFoodPerDay: Math.max(0, ...samples.map(s => s.economy?.desiredFoodPerDay ?? 0)), finalDesiredFoodPerDay: samples.at(-1)!.economy?.desiredFoodPerDay,
    peakPotentialFoodPerDay: Math.max(0, ...samples.map(s => s.economy?.potentialFoodPerDay ?? 0)), finalPotentialFoodPerDay: samples.at(-1)!.economy?.potentialFoodPerDay,
    focalBusiness: structuredClone(world.economics!.businesses[focalBusinessId]), finalResidents: samples.at(-1)!.residents };
  const report = { id: definition.id, title: definition.title, seed: world.seed, workload: 'phase05', population: options.population ?? definition.population, days, settings: { ...world.economics!.settings }, setup,
    at: new Date().toISOString(), elapsedMs: performance.now() - start, initialTotals, finalTotals: conservedTotals(world), observations, samples,
    assertions: ['Global money, nutrition-equivalent stock/cargo/consumption, water, ovens and construction materials conserved', 'Full world integrity at every daily observation', 'No event-bus errors'],
    limitations: ['Economic observations are measured outcomes, not predeclared successful recovery/boom assertions.', 'All interventions listed in setup establish initial conditions only; subsequent activity uses autonomous runtime rules.', 'Scenario C is an acute initial demand exposure; a full externally driven business cycle is not guaranteed.', 'Scenario D begins with actual consensual relocation API calls, rather than asserting that all essential workers autonomously choose departure.'] };
  simulation.dispose(); return report;
}

if (process.argv[1]?.endsWith('phase05-scenarios.ts')) {
  const args = argumentsMap(), selected = (args.get('scenarios') ?? 'A,B,C,D,E,F').split(',') as EconomicScenarioId[], output = args.get('output') ?? 'artifacts/phase05-economic-scenarios.json';
  if (selected.some(id => !economicScenarios[id])) throw new Error('Unknown economic scenario ID.');
  const results = []; await mkdir(dirname(output), { recursive: true });
  for (const id of selected) {
    const report = await runEconomicScenario(economicScenarios[id], { ...(args.has('population') ? { population: integerArgument(args, 'population', 100) } : {}), ...(args.has('days') ? { days: integerArgument(args, 'days', 14) } : {}), ...(args.has('seed') ? { seed: args.get('seed') } : {}) });
    results.push(report); await writeFile(output, JSON.stringify({ at: new Date().toISOString(), results }, null, 2) + '\n'); console.log(JSON.stringify({ id, ...report.observations }));
  }
}
