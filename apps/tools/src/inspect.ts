import { readFile } from 'node:fs/promises';
import { parseSave } from '@blackwater/core';
import { createSimulation, Simulation } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from './arguments';

const args = argumentsMap();
const simulation = args.has('load')
  ? Simulation.fromSave(parseSave(await readFile(args.get('load')!, 'utf8')))
  : createSimulation({ population: integerArgument(args, 'population', 100), seed: args.get('seed') ?? 'blackwater-bay' });
simulation.advance(integerArgument(args, 'minutes', 0), { interruptible: false });
const id = args.get('id') ?? Object.keys(simulation.world.citizens)[0]!;
const citizen = simulation.world.citizens[id];
if (!citizen) throw new Error(`Unknown citizen ${id}.`);
console.log(JSON.stringify({
  citizen, archive: simulation.world.archives[id],
  home: simulation.world.buildings[citizen.homeId],
  workplace: citizen.workplaceId ? simulation.world.buildings[citizen.workplaceId] : undefined,
  account: simulation.world.accounts[citizen.accountId],
  region: simulation.world.regions[citizen.position.regionId],
  scheduled: simulation.scheduler.pending.filter(t => JSON.stringify(t.payload).includes(id)),
  recentEvents: simulation.world.log.filter(entry => entry.entityIds.includes(id)).slice(-20),
}, null, 2));
simulation.dispose();
