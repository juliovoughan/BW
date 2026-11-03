import type { WorldState } from '../model';
import type { MobilityState, RoadLink } from './model';
import { assertMobilityIntegrity } from './index';

/** Finite regional road capacity, separate from the exterior cargo ledger. */
export function initializeMobility(world: WorldState): void {
  if (world.mobility) { assertMobilityIntegrity(world); return; }
  if (!world.economics) throw new Error('Regional mobility requires economic fee accounts');
  const regions = Object.values(world.regions).sort((a, b) => a.id < b.id ? -1 : 1), links: Record<string, RoadLink> = {}, linkLoads: Record<string, number> = {};
  for (let from = 0; from < regions.length; from++) for (let to = from + 1; to < regions.length; to++) {
    const a = regions[from]!, b = regions[to]!, id = `road:${a.id}:${b.id}`;
    links[id] = { id, fromRegionId: a.id, toRegionId: b.id,
      distanceMeters: Math.max(1, Math.hypot(a.center.x - b.center.x, a.center.y - b.center.y)), capacityUnits: 8192,
      personSpeedMetersPerMinute: 80, cargoSpeedMetersPerMinute: 250, feeCents: 5, closedUntil: 0 };
    linkLoads[id] = 0;
  }
  const state: MobilityState = { version: 1, links, linkLoads, journeys: {}, shipments: {}, nextSequence: 1,
    feeAccountId: world.economics.registryAccountId, settings: { progressMinutes: 15, closureRetryMinutes: 15 },
    stats: { journeysStarted: 0, journeysArrived: 0, journeysCancelled: 0, shipmentsStarted: 0,
      shipmentsDelivered: 0, goodsDelivered: 0, feesCents: 0, delays: 0 } };
  world.mobility = state; assertMobilityIntegrity(world);
}
