import {
  FOOD_STOP_REACH_METERS, FOOD_STOP_SERVICE_MINUTES, foodTripDestination, hasHouseholdFoodPlanning, isUrbanResident, planJourney,
  type Citizen, type FoodTripStop, type FoodTripStopRequest, type JourneyPlan, type PersonJourney, type Position, type WorldState,
} from '@blackwater/core';

type ConfirmedLegPlan = JourneyPlan & { journey: PersonJourney };

export interface FoodTripStopPlan {
  firstLeg: ConfirmedLegPlan;
  stop: FoodTripStop;
  extraMeters: number;
  extraMinutes: number;
}

function within(a: Position, b: Position, meters: number) {
  return a.regionId === b.regionId && Math.hypot(a.x - b.x, a.y - b.y) <= meters;
}

function workTripDeadline(world: WorldState, citizen: Citizen) {
  const job = world.life?.jobs[citizen.id];
  if (!job) return undefined;
  const shiftLength = (job.endMinute - job.startMinute + 1440) % 1440 || 1440;
  const sinceShiftStart = (world.time % 1440 - job.startMinute + 1440) % 1440;
  if (sinceShiftStart < shiftLength) return world.time + shiftLength - sinceShiftStart - 1;
  const toNextShift = 1440 - sinceShiftStart;
  return toNextShift <= 60 ? world.time + toNextShift + shiftLength - 1 : undefined;
}

/** Attach a single procurement stop to a work or home journey being decided now.
 * The caller supplies the candidate seller already chosen by provisioning. The
 * planner uses its known opening hours and physical route, without inspecting
 * an unvisited seller's live food stock or prices.
 */
export function planFoodTripStop(world: WorldState, citizen: Citizen, destination: { buildingId: string; purpose: FoodTripStop['purpose']; latestArrivalAt?: number }, marketId: string): FoodTripStopPlan | undefined {
  if (!hasHouseholdFoodPlanning(world.simulationConfig?.workload) || !citizen.alive || !isUrbanResident(world, citizen.id) || citizen.needs.hunger >= 90) return undefined;
  const shop = world.buildings[marketId];
  const home = world.buildings[citizen.homeId];
  const familiarId = home && `work-${home.position.regionId}-0001`;
  const observationRadius = world.society?.settings.interactionRadius ?? 80;
  if (!shop || (!within(citizen.position, shop.position, observationRadius) && marketId !== familiarId)) return undefined;

  const workDeadline = destination.purpose === 'work' ? workTripDeadline(world, citizen) : undefined;
  if (destination.purpose === 'work' && workDeadline === undefined) return undefined;
  const latestArrivalAt = Math.min(destination.latestArrivalAt ?? Infinity, workDeadline ?? Infinity);
  const request: FoodTripStopRequest = {
    destinationId: destination.buildingId, purpose: destination.purpose,
    ...(latestArrivalAt !== Infinity ? { latestArrivalAt } : {}),
  };
  const firstLeg = planJourney(world, citizen.id, shop.position, 'shop', marketId, request);
  if (!firstLeg.ok || !firstLeg.journey?.foodStop || !firstLeg.foodDetour) return undefined;
  return { firstLeg: { ...firstLeg, journey: firstLeg.journey }, stop: firstLeg.journey.foodStop, ...firstLeg.foodDetour };
}

/** A stale, unrelated or interrupted leg cannot authorize shopping or travel. */
export function pendingFoodTripStop(world: WorldState, citizen: Citizen): FoodTripStop | undefined {
  const journey = world.mobility?.journeys[citizen.id];
  const stop = journey?.foodStop;
  if (!hasHouseholdFoodPlanning(world.simulationConfig?.workload) || !citizen.alive || !isUrbanResident(world, citizen.id) || !journey || !stop
    || journey.status !== 'arrived' || journey.arrivedAt === undefined || world.time > stop.latestArrivalAt
    || !within(citizen.position, journey.destination, FOOD_STOP_REACH_METERS) || !foodTripDestination(world, citizen, stop)) return undefined;
  if (stop.purpose === 'work' && workTripDeadline(world, citizen) === undefined) return undefined;
  return stop;
}

/** The follow-up departure is planned from the actor's actual market position.
 * Sending it through the ordinary resolver rechecks affordability and capacity.
 */
export function resumeFoodTripStop(world: WorldState, citizen: Citizen, stop: FoodTripStop): JourneyPlan | undefined {
  const pending = pendingFoodTripStop(world, citizen);
  const journey = world.mobility?.journeys[citizen.id];
  if (!pending || pending.destinationId !== stop.destinationId || pending.purpose !== stop.purpose
    || pending.latestArrivalAt !== stop.latestArrivalAt || journey?.arrivedAt === undefined
    || world.time < journey.arrivedAt + FOOD_STOP_SERVICE_MINUTES) return undefined;

  const final = foodTripDestination(world, citizen, stop);
  if (!final || within(citizen.position, final.position, FOOD_STOP_REACH_METERS)) return undefined;
  const workDeadline = stop.purpose === 'work' ? workTripDeadline(world, citizen) : undefined;
  if (stop.purpose === 'work' && workDeadline === undefined) return undefined;
  const plan = planJourney(world, citizen.id, final.position, stop.purpose, stop.destinationId);
  return world.time + plan.durationMinutes <= Math.min(stop.latestArrivalAt, workDeadline ?? Infinity) ? plan : undefined;
}
