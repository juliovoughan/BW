import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { assertWorldIntegrity, parseSave, serializeSave } from '@blackwater/core';
import { createSimulation, Simulation, calendarAt } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from './arguments';

const args = argumentsMap();
const simulation = args.has('load')
  ? Simulation.fromSave(parseSave(await readFile(args.get('load')!, 'utf8')))
  : createSimulation({ seed: args.get('seed') ?? 'blackwater-headless', population: integerArgument(args, 'population', 100) });
const started = performance.now();
const advance = simulation.advance(integerArgument(args, 'minutes', 1440), { interruptible: args.has('interruptible') });
const elapsedMs = performance.now() - started;
assertWorldIntegrity(simulation.world);
if (simulation.bus.errors.length) throw new AggregateError(simulation.bus.errors, 'Headless engines emitted subscriber errors.');
const save = simulation.snapshot();
const serializationStarted = performance.now();
const serialized = serializeSave(save);
const serializationMs = performance.now() - serializationStarted;
if (args.has('save')) {
  await mkdir(dirname(args.get('save')!), { recursive: true });
  await writeFile(args.get('save')!, serialized);
}
console.log(JSON.stringify({
  seed: simulation.world.seed, citizens: Object.keys(simulation.world.citizens).length,
  alive: Object.values(simulation.world.citizens).filter(c => c.alive).length,
  clock: calendarAt(simulation.world.time), advance, elapsedMs,
  brains: simulation.population.brainCounts(), stats: simulation.world.stats,
  scheduler: { ...simulation.scheduler.metrics, pending: simulation.scheduler.pending.length },
  environment: Object.values(simulation.world.regions).map(r => ({ id: r.id, weather: r.weather.condition, temperature: r.weather.temperature, flood: r.flood, nextUpdateAt: r.nextUpdateAt })),
  totalMoneyCents: Object.values(simulation.world.accounts).reduce((sum, a) => sum + a.balanceCents, 0),
  serializationMs, saveBytes: Buffer.byteLength(serialized),
  stateHash: createHash('sha256').update(serialized).digest('hex'),
  integrity: 'passed', eventBusErrors: simulation.bus.errors.length,
}, null, 2));
simulation.dispose();
