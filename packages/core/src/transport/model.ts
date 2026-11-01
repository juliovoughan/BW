import type { Tick } from '../model';
export interface FreightRoute { id: string; destinationRegionId: string; regionIds: string[]; distanceMeters: number; speedMetersPerMinute: number; closedUntil: Tick }
export interface FreightOrder {
  id: string; sequence: number; direction: 'import' | 'export'; marketId: string; goodId: string; quantity: number;
  unitPriceCents: number; transportFeeCents: number; placedAt: Tick; eta: Tick; routeId: string;
  status: 'in-transit' | 'delivered'; cargoQuantity: number; delayMinutes: number; deliveredAt?: Tick;
}
export interface TransportState {
  version: 1; routes: Record<string, FreightRoute>; orders: Record<string, FreightOrder>; nextOrderSequence: number;
  outsideAccountId: string; outsideInventoryOwnerId: 'world'; externalDemand: Record<string, number>;
  nextDispatchAt: Tick;
  stats: { ordersPlaced: number; ordersDelivered: number; imported: number; exported: number; feesCents: number; delays: number };
}
export type TransportCommand =
  | { type: 'transport.order'; order: FreightOrder }
  | { type: 'transport.arrive'; orderId: string; at: Tick }
  | { type: 'transport.delay'; orderId: string; until: Tick }
  | { type: 'transport.route'; route: FreightRoute }
  | { type: 'transport.dispatch'; nextAt: Tick };
