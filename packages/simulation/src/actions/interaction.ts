import {
  FOOD_STOP_REACH_METERS, isUrbanResident, planJourney,
  type ActionIntent, type ActionRequest, type Citizen, type FoodTripStopRequest,
  type JourneyPlan, type JourneyPurpose, type PersonRouteMemo, type Position, type WorldState,
} from '@blackwater/core';

export const BUY_FOOD_RANGE_METRES = FOOD_STOP_REACH_METERS;
const FACILITY_RANGE_METRES = 4;
const OBJECT_RANGE_METRES = 35;

export interface InteractionTarget {
  position: Position;
  range: number;
  purpose: JourneyPurpose;
  destinationId?: string;
}

export function withinInteractionRange(position: Position, target: Pick<InteractionTarget, 'position' | 'range'>): boolean {
  return position.regionId === target.position.regionId
    && Math.hypot(position.x - target.position.x, position.y - target.position.y) <= target.range;
}

export function actionTravelPurpose(intent: Pick<ActionRequest, 'type' | 'purpose'>): JourneyPurpose {
  switch (intent.type) {
    case 'buy-food': return 'shop';
    case 'eat': case 'rest': case 'shelter': return 'home';
    case 'work': return 'work';
    case 'socialize': return 'social';
    case 'travel': {
      switch (intent.purpose) {
        case 'shop': case 'work': case 'home': case 'social': case 'training': return intent.purpose;
        default: return 'other';
      }
    }
    default: return 'other';
  }
}

/** At preparation time, a moving peer may be located through current local observation
 * or an explicitly supplied remembered position. A committed interaction still needs
 * the actual peer to be eligible and in range. */
export function interactionTarget(world: WorldState, citizen: Citizen, intent: Pick<ActionRequest, 'type' | 'targetId' | 'destination' | 'purpose'>): InteractionTarget | undefined {
  const purpose = actionTravelPurpose(intent);
  const id = intent.targetId;
  switch (intent.type) {
    case 'buy-food': {
      const shop = id && world.life?.markets[id] && world.buildings[id];
      return shop ? { position: shop.position, range: BUY_FOOD_RANGE_METRES, purpose, destinationId: shop.id } : undefined;
    }
    case 'eat': case 'rest': case 'shelter': {
      const home = world.buildings[citizen.homeId];
      return home && (!id || id === home.id) ? { position: home.position, range: FACILITY_RANGE_METRES, purpose, destinationId: home.id } : undefined;
    }
    case 'work': {
      const workplaceId = world.life?.jobs[citizen.id]?.workplaceId;
      const workplace = workplaceId && (!id || id === workplaceId) && world.buildings[workplaceId];
      return workplace ? { position: workplace.position, range: FACILITY_RANGE_METRES, purpose, destinationId: workplace.id } : undefined;
    }
    case 'use-object': {
      const object = id && world.life?.objects[id];
      return object ? { position: object.position, range: OBJECT_RANGE_METRES, purpose, destinationId: object.id } : undefined;
    }
    case 'socialize': {
      if (!id || id === citizen.id) return undefined;
      const peer = id === world.player.id ? world.player : world.citizens[id];
      const range = world.society?.settings.interactionRadius ?? 80;
      const visible = peer && withinInteractionRange(citizen.position, { position: peer.position, range });
      if (visible && 'alive' in peer && (!peer.alive || !isUrbanResident(world, id))) return undefined;
      const position = visible ? peer.position : intent.destination;
      return position ? { position, range, purpose, destinationId: id } : undefined;
    }
    case 'travel': {
      const position = intent.destination ?? (id ? world.buildings[id]?.position : undefined);
      return position ? { position, range: 0, purpose, ...(id ? { destinationId: id } : {}) } : undefined;
    }
  }
}

/** A paid approach is a concrete child of the purpose that justified it. */
export function approachRequest(intent: ActionIntent, target: InteractionTarget): ActionRequest {
  return {
    actorId: intent.actorId, type: 'travel', source: intent.source,
    priorityTier: intent.priorityTier, utilityScore: intent.utilityScore,
    parentIntentId: intent.id, purpose: target.purpose, destination: { ...target.position },
    interruptPolicy: 'safe', ...(target.destinationId === undefined ? {} : { targetId: target.destinationId }),
    ...(intent.deadline === undefined ? {} : { deadline: intent.deadline }),
  };
}

/** The mobility planner owns route, cost, availability and the resolver command. */
export function planActionApproach(world: WorldState, citizen: Citizen, intent: Pick<ActionRequest, 'type' | 'purpose'>,
  target: InteractionTarget, foodStop?: FoodTripStopRequest, routeMemo?: PersonRouteMemo): JourneyPlan {
  return planJourney(world, citizen.id, target.position,
    intent.type === 'travel' ? actionTravelPurpose(intent) : target.purpose, target.destinationId, foodStop, routeMemo);
}
