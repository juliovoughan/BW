import { isUrbanResident, isMobilityRouteBlocked, planJourney, planShipment, transitionAction,
  type JourneyPurpose, type LifeResult, type MobilityCommand, type PersonJourney, type Position, type RegionalShipment, type ShipmentRequest, type WorldCommand } from '@blackwater/core';
import type { EngineContext } from '../context';
import { admitDeliberate } from '../actions/deliberate';

/** One logical scheduler owns progress/arrival for every persistent regional trip. */
export class MobilityEngine {
  private installed = false;
  private readonly off: (() => void)[] = [];
  private nextSequence: number;
  constructor(private readonly ctx: EngineContext) { this.nextSequence = ctx.world.mobility?.nextSequence ?? 1; }
  install(): void {
    const { world, scheduler, bus } = this.ctx;
    if (this.installed || !world.mobility) return; this.installed = true;
    scheduler.register('mobility.person', task => {
      if (typeof task.payload !== 'string') throw new Error('Invalid person journey task');
      return this.updatePerson(task.payload);
    });
    scheduler.register('mobility.cargo', task => {
      if (typeof task.payload !== 'string') throw new Error('Invalid regional cargo task');
      return this.updateCargo(task.payload);
    });
    for (const journey of Object.values(world.mobility.journeys)) this.schedulePerson(journey);
    for (const shipment of Object.values(world.mobility.shipments)) this.scheduleCargo(shipment);
    this.off.push(bus.on('world.changed', event => {
      const state = world.mobility!;
      if (event.commands.includes('mobility.travel')) for (const actorId of event.actorIds ?? []) {
        const journey = state.journeys[actorId]; if (journey) this.schedulePerson(journey);
      }
      if (event.commands.includes('mobility.ship') || event.commands.includes('mobility.travel')) {
        // IDs are sequence based. Discover new cargo in O(new trips), without scanning
        // every historical delivered shipment after each unrelated world update.
        for (; this.nextSequence < state.nextSequence; this.nextSequence++) {
          const shipment = state.shipments[`shipment:${this.nextSequence}`]; if (shipment) this.scheduleCargo(shipment);
        }
      }
      if (event.commands.some(c => c.startsWith('demography.'))) for (const actorId of event.actorIds ?? [])
        if (!isUrbanResident(world, actorId) && state.journeys[actorId]?.status === 'in-transit') this.command({ type: 'mobility.cancel', actorId, at: world.time });
      if (event.commands.includes('mobility.close')) this.wakeTravellers();
    }));
    this.off.push(bus.on('weather.changed', () => this.wakeTravellers()));
    this.off.push(bus.on('citizen.died', event => {
      if (world.mobility!.journeys[event.citizenId]?.status === 'in-transit') {
        this.command({ type: 'mobility.cancel', actorId: event.citizenId, at: world.time }); scheduler.cancel(`mobility:person:${event.citizenId}`);
      }
    }));
  }
  dispose(): void { for (const off of this.off.splice(0)) off(); this.installed = false; }
  travel(actorId: string, destination: Position, purpose: JourneyPurpose = 'other', destinationId?: string): LifeResult {
    const plan = planJourney(this.ctx.world, actorId, destination, purpose, destinationId);
    if (!plan.ok || !plan.journey) return { ok: false, reason: plan.reason };
    const result = this.command(plan.commands[0]!); if (result.ok) this.schedulePerson(this.ctx.world.mobility!.journeys[actorId]!);
    return { ...result, durationMinutes: plan.durationMinutes };
  }
  ship(request: ShipmentRequest): LifeResult {
    const plan = planShipment(this.ctx.world, request);
    if (!plan.ok || !plan.shipment) return { ok: false, reason: plan.reason };
    const result = this.command(plan.commands[0]!); if (result.ok) this.scheduleCargo(this.ctx.world.mobility!.shipments[plan.shipment.id]!);
    return { ...result, durationMinutes: plan.durationMinutes };
  }
  closeLink(linkId: string, until: number): LifeResult { return this.command({ type: 'mobility.close', linkId, until }); }
  command(command: MobilityCommand): LifeResult {
    const { world, resolver } = this.ctx;
    const commands: WorldCommand[] = [command];
    const actorId = world.player.id;
    if (world.simulationConfig?.deliberateActionQueue && command.type === 'mobility.travel' && command.journey.actorId === actorId) {
      const admitted = admitDeliberate(world, { actorId, type: 'travel', source: 'player', priorityTier: 4, utilityScore: 0,
        destination: command.journey.destination, purpose: command.journey.purpose });
      if (!admitted) return { ok: false, reason: 'Another action owns this player’s queue.' };
      commands.push(admitted.command(admitted.start(command.journey.eta)));
    }
    if ((command.type === 'mobility.arrive' || command.type === 'mobility.delay') && command.kind === 'person' && command.id === actorId ||
      command.type === 'mobility.cancel' && command.actorId === actorId) {
      const queue = world.player.actionQueue, journey = world.mobility?.journeys[actorId];
      const intent = queue?.intents.find(value => value.state === 'active' && value.type === 'travel' && value.startedAt === journey?.startedAt);
      if (queue && intent) commands.push({ type: 'action.queue', actorId,
        queue: transitionAction(queue, intent.id, command.type === 'mobility.delay' ? { state: 'active', endsAt: command.until }
          : { state: command.type === 'mobility.cancel' ? 'cancelled' : 'completed' }, world.time) });
    }
    const result = resolver.resolve([{ id: `mobility:${world.time}:${world.revision}`, source: 'mobility', priority: 45, commands }]);
    return result.rejected.length ? { ok: false, reason: result.rejected[0]!.reason } : { ok: true };
  }
  private schedulePerson(journey: PersonJourney): void {
    if (journey.status !== 'in-transit' || !this.installed) return;
    const { world, scheduler } = this.ctx, id = `mobility:person:${journey.actorId}`;
    if (!scheduler.hasTask(id)) scheduler.schedule({ id, kind: 'mobility.person', dueAt: Math.max(world.time, Math.min(journey.eta, world.time + world.mobility!.settings.progressMinutes)),
      payload: journey.actorId, priority: 46, maxInterval: world.mobility!.settings.progressMinutes });
  }
  private scheduleCargo(shipment: RegionalShipment): void {
    if (shipment.status !== 'in-transit' || !this.installed) return;
    const { world, scheduler } = this.ctx, id = `mobility:cargo:${shipment.id}`;
    if (!scheduler.hasTask(id)) scheduler.schedule({ id, kind: 'mobility.cargo', dueAt: Math.max(world.time, shipment.eta), payload: shipment.id, priority: 46, maxInterval: 1000000 });
  }
  private updatePerson(actorId: string): { nextAt: number } | void {
    const { world } = this.ctx, state = world.mobility!, journey = state.journeys[actorId]; if (!journey || journey.status !== 'in-transit') return;
    const actor = world.citizens[actorId];
    if (actor && (!actor.alive || !isUrbanResident(world, actorId))) { this.require({ type: 'mobility.cancel', actorId, at: world.time }); return; }
    if (isMobilityRouteBlocked(world, journey.route)) {
      const until = journey.eta + state.settings.closureRetryMinutes;
      this.require({ type: 'mobility.delay', kind: 'person', id: actorId, until });
      return { nextAt: world.time + state.settings.closureRetryMinutes };
    }
    if (world.time >= journey.eta) { this.require({ type: 'mobility.arrive', kind: 'person', id: actorId, at: world.time }); return; }
    this.require({ type: 'mobility.progress', actorId, at: world.time });
    return { nextAt: Math.min(state.journeys[actorId]!.eta, world.time + state.settings.progressMinutes) };
  }
  private updateCargo(id: string): { nextAt: number } | void {
    const { world } = this.ctx, state = world.mobility!, shipment = state.shipments[id]; if (!shipment || shipment.status !== 'in-transit') return;
    if (isMobilityRouteBlocked(world, shipment.route)) {
      const until = Math.max(world.time + state.settings.closureRetryMinutes, shipment.eta + state.settings.closureRetryMinutes);
      this.require({ type: 'mobility.delay', kind: 'cargo', id, until }); return { nextAt: until };
    }
    if (world.time < shipment.eta) return { nextAt: shipment.eta };
    this.require({ type: 'mobility.arrive', kind: 'cargo', id, at: world.time });
  }
  private require(command: MobilityCommand): void { const result = this.command(command); if (!result.ok) throw new Error(`Mobility rejected: ${result.reason}`); }
  private wakeTravellers(): void {
    // Environmental changes are rare and legitimately invalidate active trip schedules.
    // Only active trips are considered; completed history never receives a new task.
    const { scheduler, world } = this.ctx;
    for (const journey of Object.values(world.mobility!.journeys)) if (journey.status === 'in-transit') {
      const id = `mobility:person:${journey.actorId}`, task = scheduler.getTask(id);
      if (task && task.dueAt > world.time) scheduler.reschedule(id, world.time);
    }
  }
}
