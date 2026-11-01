import type { Tick } from '../model';
export interface FreightRoute { id: string; destinationRegionId: string; regionIds: string[]; distanceMeters: number; speedMetersPerMinute: number; closedUntil: Tick }
export interface FreightOrder {
  id: string; sequence: number; direction: 'import' | 'export'; marketId: string; goodId: string; quantity: number;
  unitPriceCents: number; transportFeeCents: number; placedAt: Tick; eta: Tick; routeId: string;
  status: 'in-transit' | 'delivered'; cargoQuantity: number; delayMinutes: number; deliveredAt?: Tick;
}
/** Optional Phase05 aggregate supplier and finite concurrent route capacity. Inventories and money remain canonical in life/accounts. */
export interface ExternalFreightMarket {
  version: 1;
  prices: Record<string, number>;
  initialSupply: Record<string, number>;
  routeCapacityUnits: Record<string, number>;
  routeBaseFeeCents: Record<string, number>;
  goodCapacityUnits: Record<string, number>;
  unitFeeCents: number;
  lastPriceAt: Tick;
}
export interface TransportState {
  version: 1; routes: Record<string, FreightRoute>; orders: Record<string, FreightOrder>; nextOrderSequence: number;
  outsideAccountId: string; outsideInventoryOwnerId: 'world'; externalDemand: Record<string, number>;
  nextDispatchAt: Tick;
  externalMarket?: ExternalFreightMarket;
  stats: { ordersPlaced: number; ordersDelivered: number; imported: number; exported: number; feesCents: number; delays: number };
}
export type TransportCommand =
  | { type: 'transport.order'; order: FreightOrder }
  | { type: 'transport.arrive'; orderId: string; at: Tick }
  | { type: 'transport.delay'; orderId: string; until: Tick }
  | { type: 'transport.route'; route: FreightRoute }
  | { type: 'transport.external-prices'; prices: Record<string, number>; at: Tick }
  | { type: 'transport.dispatch'; nextAt: Tick };
