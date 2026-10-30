import { describe, expect, it } from 'vitest';
import { assertWorldIntegrity, EventBus, RandomStreams, StateResolver, WorldScheduler, type WorldEventMap, type WorldState } from '@blackwater/core';
import { EnvironmentEngine, calendarAt, createRegions, predictNextUpdate, seasonalTemperature, WORLD_EPOCH_MS } from './index';

function fixture(seed = 'environment-test') {
  const world: WorldState = {
    version: 1, seed, time: 420, revision: 0, nextId: 1,
    player: { id: 'player', name: 'Casey', age: 28, position: { x: 400, y: 400, regionId: 'coast' }, needs: { hunger: 70, energy: 80, social: 60, safety: 100 }, inventory: [], accountId: 'player-account' },
    citizens: {}, archives: {}, buildings: {}, regions: createRegions(), items: {},
    accounts: { 'player-account': { id: 'player-account', ownerId: 'player', balanceCents: 10000 } },
    transactions: [], log: [], narrative: { occurrences: [], cooldowns: {}, flags: {} }, stats: { brainTransitions: 0, decisions: 0, events: 0, wagesPaidCents: 0 },
  };
  const bus = new EventBus<WorldEventMap>();
  const rng = new RandomStreams(seed);
  const scheduler = new WorldScheduler(world.time);
  const resolver = new StateResolver(world, bus);
  const engine = new EnvironmentEngine({ world, bus, rng, scheduler, resolver });
  engine.install();
  return { world, bus, rng, scheduler, resolver, engine, advance: (until: number) => scheduler.advanceTo(until, { onTime: at => { world.time = at; } }) };
}

function atDate(year: number, month: number, day: number, hour = 12): number {
  return (Date.UTC(year, month - 1, day, hour) - WORLD_EPOCH_MS) / 60_000;
}

describe('coastal calendar', () => {
  it('uses a stable epoch, correct leap dates, and all four calendar seasons', () => {
    expect(calendarAt(420)).toMatchObject({ year: 2026, month: 9, day: 1, hour: 7, minute: 0, season: 'autumn' });
    expect(calendarAt(atDate(2028, 2, 29))).toMatchObject({ year: 2028, month: 2, day: 29, season: 'winter' });
    expect(calendarAt(atDate(2027, 3, 1)).season).toBe('spring');
    expect(calendarAt(atDate(2027, 6, 1)).season).toBe('summer');
    expect(calendarAt(atDate(2026, 12, 1)).season).toBe('winter');
    expect(() => calendarAt(-1)).toThrow();
    expect(() => calendarAt(0.5)).toThrow();
  });

  it('changes weather targets continuously across season boundaries and has seasonal daylight', () => {
    const boundary = atDate(2027, 3, 1, 0);
    expect(Math.abs(seasonalTemperature(boundary, true) - seasonalTemperature(boundary - 1, true))).toBeLessThan(0.1);
    expect(calendarAt(atDate(2027, 6, 21)).dayLength).toBeGreaterThan(14);
    expect(calendarAt(atDate(2026, 12, 21)).dayLength).toBeLessThan(10);
    expect(calendarAt(atDate(2026, 9, 1, 0)).daylight).toBe(0);
    expect(calendarAt(atDate(2026, 9, 1, 12)).daylight).toBeCloseTo(1, 2);
  });
});

describe('adaptive environment engine', () => {
  it('initializes persistent regions and schedules only one bounded task per region', () => {
    const { world, scheduler, engine } = fixture();
    engine.install();
    expect(Object.keys(world.regions)).toHaveLength(5);
    expect(scheduler.pending).toHaveLength(5);
    expect(scheduler.pending.every(t => t.maxInterval === 240)).toBe(true);
    assertWorldIntegrity(world);
  });

  it('reproduces weather and ecological development without render objects', () => {
    const a = fixture();
    const b = fixture();
    a.advance(420 + 7 * 1440);
    b.advance(420 + 7 * 1440);
    expect(a.world).toEqual(b.world);
    expect(a.rng.snapshot()).toEqual(b.rng.snapshot());
    assertWorldIntegrity(a.world);
    expect(a.world.regions.forest!.vegetation).not.toBe(0.88);
    expect(a.world.regions.wetland!.wildlife.birds).not.toBe(160);
    expect(a.scheduler.metrics.executed).toBeLessThan(5 * 7 * 1440 / 5);
    expect(a.bus.errors).toEqual([]);
  });

  it('an external storm immediately wakes its region, notifies dependencies, and accumulates flooding', () => {
    const { engine, world, bus, scheduler, advance } = fixture();
    advance(world.time);
    const changed: string[] = [];
    const interrupts: string[] = [];
    bus.on('weather.changed', event => changed.push(event.condition));
    bus.on('simulation.interrupt', event => interrupts.push(event.reason));
    const before = scheduler.pending.find(t => t.id === 'environment:coast')!.dueAt;
    engine.startStorm('coast', 240);
    expect(before).toBeGreaterThan(world.time);
    expect(scheduler.pending.find(t => t.id === 'environment:coast')!.dueAt).toBe(world.time);
    expect(changed).toContain('storm');
    expect(interrupts.some(text => text.includes('Storm warning'))).toBe(true);
    advance(world.time + 180);
    expect(world.regions.coast!.flood).toBeGreaterThan(0.05);
    expect(world.regions.coast!.soilMoisture).toBeGreaterThan(0.55);
    expect(world.regions.coast!.weather.condition).toBe('storm');
    expect(scheduler.pending.find(t => t.id === 'environment:coast')!.dueAt - world.time).toBeLessThanOrEqual(10);
    assertWorldIntegrity(world);
  });

  it('uses shorter horizons for danger and returns to longer horizons after storms settle', () => {
    const { engine, world, advance } = fixture();
    const quiet = createRegions().coast!;
    expect(predictNextUpdate(quiet, 420)).toBe(660);
    expect(predictNextUpdate({ ...quiet, fire: 0.2 }, 420)).toBe(425);
    engine.startStorm('coast', 40);
    advance(460);
    expect(world.regions.coast!.weather.stormUntil).toBe(460);
    advance(420 + 2 * 1440);
    expect(world.regions.coast!.weather.condition).not.toBe('storm');
    expect(world.regions.coast!.nextUpdateAt - world.regions.coast!.lastUpdateAt).toBeGreaterThan(10);
    assertWorldIntegrity(world);
  });

  it('preserves pending regional tasks when handlers are reinstalled from a snapshot', () => {
    const original = fixture();
    original.advance(1200);
    const world = structuredClone(original.world);
    const rng = RandomStreams.fromSnapshot(original.rng.snapshot());
    const scheduler = WorldScheduler.fromSnapshot(original.scheduler.snapshot());
    const bus = new EventBus<WorldEventMap>();
    const engine = new EnvironmentEngine({ world, rng, scheduler, bus, resolver: new StateResolver(world, bus) });
    const pending = scheduler.snapshot();
    engine.install();
    expect(scheduler.snapshot()).toEqual(pending);
    original.advance(2400);
    scheduler.advanceTo(2400, { onTime: at => { world.time = at; } });
    expect(world).toEqual(original.world);
    expect(rng.snapshot()).toEqual(original.rng.snapshot());
  });

  it('does not change unrelated regional random streams when a coastal incident adds updates', () => {
    const baseline = fixture();
    const incident = fixture();
    baseline.advance(420);
    incident.advance(420);
    incident.engine.startStorm('coast', 180);
    baseline.advance(420 + 1440);
    incident.advance(420 + 1440);
    expect(incident.world.regions.forest).toEqual(baseline.world.regions.forest);
    expect(incident.rng.snapshot().streams['environment:forest']).toBe(baseline.rng.snapshot().streams['environment:forest']);
    expect(incident.world.regions.coast).not.toEqual(baseline.world.regions.coast);
  });

  it('does not apply a new storm to unobserved hours before the incident', () => {
    const simulation = fixture();
    // The first environmental task has not yet run at the initial 07:00 clock.
    simulation.engine.startStorm('coast', 120);
    expect(simulation.world.regions.coast!.lastUpdateAt).toBe(420);
    expect(simulation.world.regions.coast!.flood).toBe(0);
    simulation.advance(420);
    expect(simulation.world.regions.coast!.flood).toBe(0);
    simulation.advance(480);
    expect(simulation.world.regions.coast!.flood).toBeGreaterThan(0);
  });

  it('integrates existing fire in hours and plant/fauna development in days without leaving bounds', () => {
    const simulation = fixture();
    simulation.advance(420);
    const region = simulation.world.regions.forest!;
    const resolution = simulation.resolver.resolve([{
      id: 'fire-test', source: 'test', priority: 100,
      commands: [{ type: 'region.update', regionId: 'forest', patch: { fire: 0.6, soilMoisture: 0.1, nextUpdateAt: 420 } }],
    }]);
    expect(resolution.rejected).toEqual([]);
    simulation.scheduler.reschedule('environment:forest', 420);
    simulation.advance(450);
    const burning = simulation.world.regions.forest!;
    expect(burning.fire).toBeGreaterThan(region.fire);
    expect(burning.vegetation).toBeLessThan(region.vegetation);
    expect(burning.nextUpdateAt - burning.lastUpdateAt).toBe(5);
    simulation.engine.startStorm('forest', 360);
    simulation.advance(810);
    expect(simulation.world.regions.forest!.fire).toBeLessThan(0.1);
    assertWorldIntegrity(simulation.world);
  });

  it('cancels tasks on disposal and rejects invalid external incidents', () => {
    const { engine, scheduler } = fixture();
    expect(() => engine.startStorm('missing')).toThrow('Unknown region');
    expect(() => engine.startStorm('coast', 0)).toThrow('duration');
    engine.dispose();
    expect(scheduler.pending).toHaveLength(0);
  });
});
