import { readFile } from 'node:fs/promises';
import { parseSave } from '@blackwater/core';
import { createSimulation, Simulation, type SimulationWorkload } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from './arguments';

const args = argumentsMap();
const workload = args.get('workload');
if (workload !== undefined && !['phase03','phase04','phase05','phase06'].includes(workload)) throw new Error('Unsupported workload');
const simulation = args.has('load')
  ? Simulation.fromSave(parseSave(await readFile(args.get('load')!, 'utf8')))
  : createSimulation({ population: integerArgument(args, 'population', 100), seed: args.get('seed') ?? 'blackwater-bay', workload: workload as SimulationWorkload | undefined });
simulation.advance(integerArgument(args, 'minutes', 0), { interruptible: false });
const id = args.get('id') ?? Object.keys(simulation.world.citizens)[0]!;
const citizen = simulation.world.citizens[id];
const actor = id === simulation.world.player.id ? simulation.world.player : citizen;
if (!actor) throw new Error(`Unknown actor ${id}.`);
console.log(JSON.stringify({
  actor, development: simulation.development.inspect(id), social: simulation.social?.inspect(id, { offset: integerArgument(args, 'offset', 0), limit: 10 }), autonomy: simulation.autonomy?.inspect(id), archive: simulation.world.archives[id],
  home: simulation.world.buildings[citizen?.homeId ?? simulation.world.life?.profiles[id]?.homeId ?? ''],
  workplace: citizen?.workplaceId ? simulation.world.buildings[citizen.workplaceId] : undefined,
  journey: simulation.world.mobility?.journeys[id], leases: Object.values(simulation.world.property?.leases ?? {}).filter(l => l.actorId === id), memoryBudget: simulation.memory.inspect(),
  account: simulation.world.accounts[actor.accountId],
  region: simulation.world.regions[actor.position.regionId],
  scheduled: simulation.scheduler.pending.filter(t => JSON.stringify(t.payload).includes(id)),
  recentEvents: simulation.world.log.filter(entry => entry.entityIds.includes(id)).slice(-20),
}, null, 2));
simulation.dispose();
