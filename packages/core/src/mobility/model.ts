import type { Position, Tick } from '../model';

export interface RoadLink {
  id: string; fromRegionId: string; toRegionId: string; distanceMeters: number;
  capacityUnits: number; personSpeedMetersPerMinute: number; cargoSpeedMetersPerMinute: number;
  feeCents: number; closedUntil: Tick;
}
export interface MobilityRoute {
  linkIds: string[]; regionIds: string[]; path: Position[]; distanceMeters: number;
  durationMinutes: number; feeCents: number;
}
export type JourneyPurpose = 'home' | 'work' | 'shop' | 'training' | 'social' | 'other';
/** A bounded continuation of an existing routine after a physical market stop. */
export interface FoodTripStop { destinationId: string; purpose: 'home' | 'work'; latestArrivalAt: Tick }
export interface PersonJourney {
  id: string; sequence: number; actorId: string; purpose: JourneyPurpose; destinationId?: string;
  origin: Position; destination: Position; route: MobilityRoute; startedAt: Tick; eta: Tick;
  lastProgressAt: Tick; progressMeters: number; resumeAt: Tick; delayMinutes: number; status: 'in-transit' | 'arrived' | 'cancelled'; arrivedAt?: Tick; cancelledAt?: Tick;
  foodStop?: FoodTripStop;
}
export interface ShipmentRequest { fromId: string; toId: string; goodId: string; quantity: number; unitPriceCents: number }
export interface RegionalShipment extends ShipmentRequest {
  id: string; sequence: number; route: MobilityRoute; placedAt: Tick; eta: Tick;
  feeCents: number; cargoQuantity: number; delayMinutes: number;
  status: 'in-transit' | 'delivered'; deliveredAt?: Tick;
}
export interface MobilitySettings { progressMinutes: number; closureRetryMinutes: number }
export interface MobilityState {
  version: 1; links: Record<string, RoadLink>; linkLoads: Record<string, number>; journeys: Record<string, PersonJourney>;
  shipments: Record<string, RegionalShipment>; nextSequence: number; feeAccountId: string;
  settings: MobilitySettings;
  stats: { journeysStarted: number; journeysArrived: number; journeysCancelled: number; shipmentsStarted: number;
    shipmentsDelivered: number; goodsDelivered: number; feesCents: number; delays: number };
}
export type MobilityCommand =
  | { type: 'mobility.travel'; journey: PersonJourney }
  | { type: 'mobility.progress'; actorId: string; at: Tick }
  | { type: 'mobility.cancel'; actorId: string; at: Tick }
  | { type: 'mobility.arrive'; kind: 'person' | 'cargo'; id: string; at: Tick }
  | { type: 'mobility.delay'; kind: 'person' | 'cargo'; id: string; until: Tick }
  | { type: 'mobility.ship'; shipment: RegionalShipment }
  | { type: 'mobility.close'; linkId: string; until: Tick };
export interface JourneyPlan {
  ok: boolean; reason?: string; journey?: PersonJourney; commands: MobilityCommand[]; durationMinutes: number;
  foodDetour?: { extraMeters: number; extraMinutes: number };
}
export interface ShipmentQuote {
  ok: boolean; reason?: string; route?: MobilityRoute; feeCents: number; totalCents: number; durationMinutes: number;
}
export interface ShipmentPlan extends ShipmentQuote { shipment?: RegionalShipment; commands: MobilityCommand[] }
