import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { assertWorldIntegrity, isUrbanResident } from '@blackwater/core';
import { createSimulation } from '@blackwater/simulation';
import { planPurchase } from '../../packages/simulation/src/economy/planning';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';

const args = argumentsMap(), population = integerArgument(args, 'population', 300), days = integerArgument(args, 'days', 30);
if (population < 1 || days < 1) throw new RangeError('Population and days must be positive.');
const followupHours = integerArgument(args, 'followup-hours', 24);
if (followupHours < 0 || followupHours > 168) throw new RangeError('Follow-up must be between zero and 168 hours.');
const seed = args.get('seed') ?? 'phase04-endurance-v1', output = args.get('output') ?? 'artifacts/economy-diagnostics.json';
const workload = args.get('workload') ?? 'phase04';
if (!['phase04', 'phase05'].includes(workload)) throw new Error('Invalid diagnostic workload');
const simulation = createSimulation({ population, seed, workload: workload as 'phase04' | 'phase05' }), started = performance.now();
function sample(day: number) {
  const world = simulation.world, life = world.life!;
  const regions = Object.values(world.regions).map(region => {
    const citizens = Object.values(world.citizens).filter(c => c.alive && isUrbanResident(world,c.id) && c.position.regionId === region.id);
    const markets = Object.values(life.markets).filter(m => world.buildings[m.buildingId]!.position.regionId === region.id);
    const failures: Record<string, number> = {};
    let hungryWithoutBread = 0, canBuy = 0;
    for (const citizen of citizens) {
      if (citizen.needs.hunger < 90 || (life.inventories[citizen.id]?.bread ?? 0) > 0) continue;
      hungryWithoutBread++;
      const plans = markets.map(m => planPurchase(world, citizen.id, m.buildingId, 'bread', 1));
      if (plans.some(p => p.ok)) canBuy++;
      else for (const reason of new Set(plans.map(p => p.reason ?? 'No market'))) failures[reason] = (failures[reason] ?? 0) + 1;
      if (!markets.length) failures['No market'] = (failures['No market'] ?? 0) + 1;
    }
    const hungryActivities: Record<string, number> = {};
    for (const citizen of citizens) if (citizen.needs.hunger >= 90) hungryActivities[citizen.activity.kind] = (hungryActivities[citizen.activity.kind] ?? 0) + 1;
    return { regionId: region.id, population: citizens.length, hungerAtLeast90: citizens.filter(c => c.needs.hunger >= 90).length, hungryActivities, hungryWithoutBread, canBuyAtSample: canBuy, purchaseFailureReasons: failures,
      markets: markets.map(m => ({ id: m.buildingId, bread: life.inventories[m.buildingId]?.bread ?? 0, flour: life.inventories[m.buildingId]?.flour ?? 0,
        fundsCents: world.accounts[world.buildings[m.buildingId]!.accountId]!.balanceCents, breadPriceCents: m.prices.bread })) };
  });
  return { day, time: world.time, knownCitizens:Object.keys(world.citizens).length, urbanResidents:regions.reduce((n,r)=>n+r.population,0), regions, outside: { ...life.inventories.world }, stats: { ...life.stats }, freight: { ...world.transport!.stats } };
}
const samples = [];
for (let day = 0; day <= days; day++) {
  if (day) simulation.advance(1440, { interruptible: false });
  samples.push(sample(day));
}
const hourlyFollowup = [];
for (let hour = 1; hour <= followupHours; hour++) { simulation.advance(60, { interruptible: false }); hourlyFollowup.push(sample(days + hour / 24)); }
assertWorldIntegrity(simulation.world);
if (simulation.bus.errors.length) throw new AggregateError(simulation.bus.errors);
const report = { diagnosticVersion:2, populationAccounting:'living urban residents; away records excluded from local demand', at: new Date().toISOString(), command: ['tsx tools/benchmark/economy-diagnostics.ts', ...process.argv.slice(2)].join(' '), seed, population, days, workload, followupHours, elapsedMs: performance.now() - started,
  limitations: ['Separate diagnostic scenario, not a continuation of the archived endurance world.', 'Daily probes and a subsequent hourly window are read-only observations, not exhaustive meal failure traces.', 'Failure reasons may overlap when multiple markets are unavailable.'], samples, hourlyFollowup };
await mkdir(dirname(output), { recursive: true }); await writeFile(output, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ output, population, days, elapsedMs: report.elapsedMs, final: samples.at(-1) }, null, 2)); simulation.dispose();
