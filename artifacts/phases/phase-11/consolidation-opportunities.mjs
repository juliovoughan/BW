import { execFileSync } from 'node:child_process';
import { FOOD_STOP_REACH_METERS, findMobilityRoute, isUrbanResident, planJourney } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { planFoodTripStop } from '../../../packages/simulation/src/food/trips.ts';
import { sourceProvenance } from '../../../tools/benchmark/phase05-common.ts';

const run = process.argv[2] ?? '/workspace/blackwater11-runs/phase11-main-3000-30d';
const seed = 'phase06-endurance-v1';
const sim = Simulation.create({ workload: 'phase11', seed, population: 3000 });
const { world } = sim;
const dayStart = world.time - world.time % 1440;
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const reached = (a, b) => a.regionId === b.regionId && distance(a, b) <= FOOD_STOP_REACH_METERS;
const adjustment = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const marketIds = Object.keys(world.life.markets).sort();
const empty = () => ({ workers: 0, sameRegionRoutine: 0, directCovered: 0, knownMarkets: 0, noOpenMarketAtEta: 0,
  alreadyAtSelectedMarket: 0, workOrHomeCoincidesWithMarket: 0, selectedStopEligible: 0,
  selectedStopEligibleCoincident: 0, alternateOnlyEligible: 0, rejectedWithSelectedMarket: 0,
  selectedExtraMetersTotal: 0, selectedExtraMinutesTotal: 0 });

function quotes(originKind, purpose) {
  const byRegion = {}, total = empty();
  for (const job of Object.values(world.life.jobs)) {
    const initial = world.citizens[job.actorId];
    if (!initial?.alive || !isUrbanResident(world, initial.id)) continue;
    const home = world.buildings[initial.homeId], work = world.buildings[job.workplaceId];
    if (!home || !work) continue;
    const position = originKind === 'generatedPosition' ? initial.position : originKind === 'home' ? home.position : work.position;
    const destination = purpose === 'work' ? work : home;
    const actor = { ...initial, position };
    const citizens = Object.create(world.citizens);
    Object.defineProperty(citizens, actor.id, { value: actor });
    const time = dayStart + (purpose === 'work' ? job.startMinute : job.endMinute + Number(job.endMinute <= job.startMinute) * 1440);
    const view = { ...world, time, citizens };
    const regional = byRegion[position.regionId] ??= empty();
    const add = (key, value = 1) => { total[key] += value; regional[key] += value; };
    add('workers');
    if (position.regionId === destination.position.regionId) add('sameRegionRoutine');
    if (reached(position, destination.position)) { add('directCovered'); continue; }

    const radius = world.society?.settings.interactionRadius ?? 80;
    const familiarId = `work-${home.position.regionId}-0001`;
    const known = marketIds.filter(id => {
      const shop = world.buildings[id];
      return shop.position.regionId === position.regionId && (id === familiarId || distance(position, shop.position) <= radius);
    });
    if (!known.length) continue;
    add('knownMarkets');

    const sellers = known.flatMap(id => {
      const market = world.life.markets[id], shop = world.buildings[id];
      const route = findMobilityRoute(view, position, shop.position, 'person');
      if (!route) return [];
      const eta = (time + (reached(position, shop.position) ? 0 : route.durationMinutes)) % 1440;
      const open = market.opensAt < market.closesAt ? eta >= market.opensAt && eta < market.closesAt : eta >= market.opensAt || eta < market.closesAt;
      return open ? [shop] : [];
    }).sort((a, b) => distance(position, a.position) - distance(position, b.position) || adjustment(a.id, b.id));
    const shop = sellers[0];
    if (!shop) { add('noOpenMarketAtEta'); continue; }
    if (reached(position, shop.position)) add('alreadyAtSelectedMarket');
    const marketAtDestination = reached(destination.position, shop.position);
    if (marketAtDestination) add('workOrHomeCoincidesWithMarket');
    const stop = planFoodTripStop(view, actor, { buildingId: destination.id, purpose }, shop.id);
    if (!stop) {
      add('rejectedWithSelectedMarket');
      if (sellers.slice(1).some(alternate => planFoodTripStop(view, actor, { buildingId: destination.id, purpose }, alternate.id))) add('alternateOnlyEligible');
      continue;
    }
    if (!planJourney(view, actor.id, destination.position, purpose, destination.id).ok) throw Error('Eligible stop lacks a normal routine route');
    add('selectedStopEligible');
    if (marketAtDestination) add('selectedStopEligibleCoincident');
    add('selectedExtraMetersTotal', stop.extraMeters);
    add('selectedExtraMinutesTotal', stop.extraMinutes);
  }
  return { total, byRegion };
}

const python = `
import collections, json, pathlib, sys
sys.path.insert(0, 'tools/report')
from phase09 import collect
p = pathlib.Path(sys.argv[1]); data = collect(p); manifest = data['manifest']; reports = []
for days in [3, 6]:
    start = manifest['startTime']; end = start + days*1440
    assert end <= manifest['boundary']['time']
    totals = collections.Counter(); by_hour = collections.defaultdict(collections.Counter)
    hours = {at:r for at,r in data['hours'].items() if start < at <= end}
    assert len(hours) == days*24
    for at,row in sorted(hours.items()):
        planner = row['household']['planner']; travel = row['household']['travel']
        assert travel['exactCountCoverage']
        values = {key:planner[key] for key in ['tripCalls','consolidatedStarted','consolidatedCompleted','consolidatedAbandoned','deferredForWork']}
        values.update({key:travel[key] for key in ['dedicatedFoodStarts','consolidatedShopStarts']})
        values.update({f'{purpose}Starts':travel['byPurpose'].get(purpose,{}).get('started',0) for purpose in ('work','home')})
        totals.update(values); by_hour[f'{at%1440//60:02}h'].update(values)
    reports.append({'confirmedDays':days,'totals':totals,'byIntervalEndHour':dict(sorted(by_hour.items()))})
print(json.dumps({'runId':manifest['runId'],'source':manifest['source'],'status':manifest['status'],'confirmedDays':manifest['completedDays'],'prefixes':reports}))
`;

try {
  const observed = JSON.parse(execFileSync('python3', ['-B', '-c', python, run], { encoding: 'utf8' }));
  const result = { version: 1, source: await sourceProvenance(), seed, population: 3000, marketIds,
    initialQuotes: { fromGeneratedPositionAtShiftStart: quotes('generatedPosition', 'work'),
      fromHomeAtShiftStart: quotes('home', 'work'), fromWorkAtShiftEnd: quotes('work', 'home') },
    observedBeforePriceGuard: observed,
    methodology: 'Pure route census in one initial world with no logical advance, one hypothetical work and home departure per current job holder. Seller order follows public familiarity, observation radius and nearest scheduled-open seller. Inventory, forecast eligibility, ARP, later position, weather and successful purchases are not inferred from these geometric quotes. Historical intervals come from confirmed attempts, grouped by interval end hour.',
    reproduce: `node --import tsx artifacts/phases/phase-11/consolidation-opportunities.mjs ${run}`,
  };
  console.log(JSON.stringify(result, null, 2));
} finally { sim.dispose(); }
