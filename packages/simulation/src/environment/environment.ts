import type { EventBus, RandomStreams, Region, StateResolver, Tick, Weather, WorldEventMap, WorldScheduler, WorldState } from '@blackwater/core';
import { calendarAt, seasonalTemperature } from './calendar';

export interface EnvironmentContext {
  causal?: Pick<import('../causal').CausalTurnScheduler, 'calendarAt'>;
  world: WorldState;
  rng: RandomStreams;
  scheduler: WorldScheduler;
  resolver: StateResolver;
  bus: EventBus<WorldEventMap>;
}

const TASK_KIND = 'environment.update';
const MAX_INTERVAL = 240;
const clamp = (value: number, min = 0, max = 1): number => Math.min(max, Math.max(min, value));
const round = (value: number): number => Math.round(value * 10_000) / 10_000;
const coastal = (region: Region): boolean => region.biome === 'coast' || region.biome === 'island' || region.biome === 'wetland';

/** A bounded error horizon: rapid environmental change requests closer observation. */
export function predictNextUpdate(region: Region, now: Tick): Tick {
  let interval = MAX_INTERVAL;
  if (region.fire > 0.01) interval = 5;
  else if (region.weather.stormUntil > now || region.weather.condition === 'storm') interval = 10;
  else if (region.flood > 0.1) interval = 20;
  else if (region.weather.precipitation > 2 || region.weather.condition === 'fog') interval = 45;
  else if (Math.abs(region.weather.trend) > 0.01 || region.weather.cloud > 0.65) interval = 90;
  else if (Math.abs(region.weather.trend) > 0.003) interval = 150;
  if (region.weather.stormUntil > now) interval = Math.min(interval, region.weather.stormUntil - now);
  return now + Math.max(1, Math.floor(interval));
}

function weatherCondition(weather: Weather): Weather['condition'] {
  if (weather.wind >= 17 && weather.precipitation >= 8) return 'storm';
  if (weather.precipitation >= 2) return weather.temperature <= 1 ? 'snow' : 'rain';
  if (weather.humidity > 0.88 && weather.wind < 3.5) return 'fog';
  if (weather.cloud > 0.52) return 'cloudy';
  return 'clear';
}

/** Simplified correlated atmosphere and ecology, not a physical weather forecast. */
export class EnvironmentEngine {
  private installed = false;

  constructor(private readonly ctx: EnvironmentContext) {}

  install(): void {
    if (this.installed) return;
    this.installed = true;
    this.ctx.scheduler.register(TASK_KIND, task => {
      const regionId = typeof task.payload === 'string' ? task.payload : '';
      const region = this.ctx.world.regions[regionId];
      if (!region) return;
      this.update(region);
      return { nextAt: this.ctx.world.regions[regionId]!.nextUpdateAt };
    });
    const scheduled = new Set(this.ctx.scheduler.pending.map(task => task.id));
    for (const region of Object.values(this.ctx.world.regions).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) {
      if (scheduled.has(this.taskId(region.id))) continue;
      this.ctx.scheduler.schedule({
        id: this.taskId(region.id), kind: TASK_KIND, payload: region.id,
        dueAt: Math.max(this.ctx.world.time, region.nextUpdateAt), priority: 80,
        maxInterval: MAX_INTERVAL, estimatedCost: 0.1,
      });
    }
  }

  dispose(): void {
    if (!this.installed) return;
    for (const region of Object.values(this.ctx.world.regions)) this.ctx.scheduler.cancel(this.taskId(region.id));
    this.installed = false;
  }

  /** External weather incident. The resolver commits it before dependent brains wake. */
  startStorm(regionId: string, duration = 120): void {
    if (!Number.isSafeInteger(duration) || duration <= 0) throw new Error('Storm duration must be a positive integer minute');
    let region = this.ctx.world.regions[regionId];
    if (!region) throw new Error(`Unknown region: ${regionId}`);
    const at = this.ctx.world.time;
    // Advance the old conditions first: a new storm cannot flood the hours before it arrived.
    if (region.lastUpdateAt < at) {
      this.update(region);
      region = this.ctx.world.regions[regionId]!;
    }
    const weather: Weather = {
      ...region.weather, humidity: 0.96, wind: Math.max(23, region.weather.wind),
      precipitation: 17, cloud: 1, condition: 'storm', trend: 0.03,
      stormUntil: Math.max(region.weather.stormUntil, at + duration),
    };
    const result = this.ctx.resolver.resolve([{
      id: `weather:storm:${regionId}:${at}`, source: 'environment', priority: 100,
      commands: [
        { type: 'region.update', regionId, patch: { weather, nextUpdateAt: at, revision: region.revision + 1 } },
        { type: 'log.add', entry: { type: 'weather.storm', message: `A coastal storm reaches ${region.name}. Citizens seek shelter.`, entityIds: [regionId], important: true } },
      ],
    }]);
    if (result.rejected.length) throw new Error(`Storm rejected: ${result.rejected[0]?.reason}`);
    if (!this.ctx.scheduler.reschedule(this.taskId(regionId), at) && this.installed) {
      this.ctx.scheduler.schedule({ id: this.taskId(regionId), kind: TASK_KIND, payload: regionId, dueAt: at, priority: 80, maxInterval: MAX_INTERVAL, estimatedCost: 0.1 });
    }
    this.ctx.bus.emit('simulation.interrupt', { at, entityId: regionId, reason: `Storm warning: ${region.name}` });
  }

  private taskId(regionId: string): string { return `environment:${regionId}`; }

  private update(region: Region): void {
    const { world, rng, resolver } = this.ctx;
    const at = world.time;
    const elapsed = Math.max(0, at - region.lastUpdateAt);
    const hours = elapsed / 60;
    const days = elapsed / 1440;
    const stream = `environment:${region.id}`;
    const calendar = this.ctx.causal?.calendarAt(at) ?? calendarAt(at);
    const isCoastal = coastal(region);
    const activeStorm = region.weather.stormUntil > at;
    const atmosphereResponse = 1 - Math.exp(-hours / 6);
    const humidityTarget = clamp((isCoastal ? 0.69 : 0.51) + (rng.next(stream) - 0.5) * 0.32 + (calendar.daylight === 0 ? 0.09 : -0.05));
    const humidity = activeStorm ? 0.96 : clamp(region.weather.humidity + (humidityTarget - region.weather.humidity) * atmosphereResponse);
    const cloudTarget = activeStorm ? 1 : clamp(humidity * 1.5 - 0.55 + (rng.next(stream) - 0.5) * 0.65);
    const cloud = activeStorm ? 1 : clamp(region.weather.cloud + (cloudTarget - region.weather.cloud) * atmosphereResponse);
    const stormSeasonFactor = calendar.season === 'autumn' || calendar.season === 'winter' ? 1.5 : 1;
    // Probability scales with elapsed time, so closer adaptive observation does not multiply hazards.
    const stormChance = isCoastal ? 1 - Math.exp(-0.00055 * hours * stormSeasonFactor) : 1 - Math.exp(-0.00015 * hours);
    const stormBegins = !activeStorm && elapsed > 0 && rng.next(stream) < stormChance;
    const stormUntil = stormBegins ? at + rng.int(stream, 90, 240) : region.weather.stormUntil;
    const storm = activeStorm || stormBegins;
    const windTarget = storm ? 22 + rng.next(stream) * 9 : (isCoastal ? 4.5 : 2.7) + rng.next(stream) * 3.5;
    const wind = storm ? windTarget : Math.max(0, region.weather.wind + (windTarget - region.weather.wind) * Math.max(0.15, atmosphereResponse));
    const rainTarget = storm ? 0.72 + rng.next(stream) * 0.25 : clamp((cloud - 0.57) * 1.6 + (humidity - 0.7) * 0.4);
    const rainIntensity = storm ? rainTarget : clamp(region.weather.precipitation / 20 + (rainTarget - region.weather.precipitation / 20) * Math.max(0.18, atmosphereResponse));
    const precipitation = rainIntensity * 20;
    const targetTemperature = seasonalTemperature(at, isCoastal) + (region.biome === 'town' ? 1.3 : region.biome === 'forest' ? -1.2 : 0) - rainIntensity * 3 + (rng.next(stream) - 0.5) * 1.3;
    const temperature = region.weather.temperature + (targetTemperature - region.weather.temperature) * Math.max(0.08, atmosphereResponse);
    const trend = elapsed > 0 ? (temperature - region.weather.temperature) / elapsed : region.weather.trend;
    const weather: Weather = {
      temperature: round(temperature), humidity: round(storm ? Math.max(0.92, humidity) : humidity), wind: round(wind),
      precipitation: round(precipitation), cloud: round(storm ? 1 : cloud), condition: 'clear',
      trend: round(trend), stormUntil,
    };
    weather.condition = weatherCondition(weather);
    // Twelve-hour tide approximates coastal surges; wetlands drain more slowly.
    const tide = 0.5 + 0.5 * Math.sin(2 * Math.PI * at / 745);
    const floodPressure = (isCoastal ? Math.max(0, wind - 12) * 0.012 * tide : 0) + rainIntensity * (region.biome === 'wetland' ? 0.1 : 0.035);
    const flood = clamp(region.flood + hours * (floodPressure - (region.biome === 'wetland' ? 0.015 : 0.04) * (1 - rainIntensity)));
    const floodCrossed = region.flood < 0.3 && flood >= 0.3;
    const evaporation = (0.003 + Math.max(0, temperature) * 0.00016) * (0.4 + calendar.daylight) * (1 + wind / 20);
    const soilMoisture = clamp(region.soilMoisture + hours * (rainIntensity * 0.045 + flood * 0.015 - evaporation));
    const fire = clamp(region.fire + hours * (region.fire * ((1 - soilMoisture) * 0.12 + wind * 0.002) - rainIntensity * 0.18 - soilMoisture * 0.06));
    const growth = Math.max(0, 1 - Math.abs(temperature - 19) / 22) * soilMoisture * 0.018;
    const plantLoss = Math.max(0, 0.17 - soilMoisture) * 0.04 + flood * 0.015 + fire * 0.25;
    const vegetation = clamp(region.vegetation + days * (growth * (1 - region.vegetation) - plantLoss));
    const habitat = region.biome === 'forest' ? 110 : region.biome === 'wetland' ? 70 : region.biome === 'town' ? 12 : 40;
    const herbivores = Math.max(0, region.wildlife.herbivores + days * (region.wildlife.herbivores * 0.006 * (1 - region.wildlife.herbivores / Math.max(1, habitat * vegetation)) - region.wildlife.predators * 0.06 - fire * 3));
    const predators = Math.max(0, region.wildlife.predators + days * (region.wildlife.predators * 0.002 * (herbivores / 25 - 1) - flood * 0.03));
    const migratoryTarget = (region.biome === 'wetland' ? 160 : 65) * (calendar.season === 'winter' ? 0.65 : 1.1) * (0.5 + vegetation);
    const birds = Math.max(0, region.wildlife.birds + days * ((migratoryTarget - region.wildlife.birds) * 0.04 - Number(storm) * 0.2 - fire * 5));
    const updated: Region = {
      ...region, weather, flood: round(flood), soilMoisture: round(soilMoisture), fire: round(fire), vegetation: round(vegetation),
      wildlife: world.ecology ? { ...region.wildlife, birds: round(birds) } : { herbivores: round(herbivores), predators: round(predators), birds: round(birds) },
      lastUpdateAt: at, revision: region.revision + 1,
    };
    updated.nextUpdateAt = predictNextUpdate(updated, at);
    const commands: Parameters<StateResolver['resolve']>[0][number]['commands'] = [{
      type: 'region.update', regionId: region.id,
      patch: { weather: updated.weather, flood: updated.flood, soilMoisture: updated.soilMoisture, vegetation: updated.vegetation, fire: updated.fire, wildlife: updated.wildlife, lastUpdateAt: at, nextUpdateAt: updated.nextUpdateAt, revision: updated.revision },
    }];
    if (stormBegins) commands.push({ type: 'log.add', entry: { type: 'weather.storm', message: `A coastal storm develops over ${region.name}.`, entityIds: [region.id], important: true } });
    if (floodCrossed) commands.push({ type: 'log.add', entry: { type: 'environment.flood', message: `Flood water rises in ${region.name}.`, entityIds: [region.id], important: true } });
    const resolution = resolver.resolve([{ id: `environment:${region.id}:${at}`, source: 'environment', priority: 80, commands }]);
    if (resolution.rejected.length) throw new Error(`Environmental update rejected: ${resolution.rejected[0]?.reason}`);
    if (stormBegins || floodCrossed) this.ctx.bus.emit('simulation.interrupt', { at, entityId: region.id, reason: stormBegins ? `Storm warning: ${region.name}` : `Flood warning: ${region.name}` });
  }
}
