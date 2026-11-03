# Regional mobility — Phase 06

`MobilityState` belongs to the canonical world and uses the existing logical clock,
scheduler, resolver, event bus and economic accounts. The exterior freight ledger
remains in `TransportState`; regional shipments do not duplicate its cargo.

## Operational behavior

- `planJourney` and `planShipment` are pure quotes. They consume no RNG, funds,
  stock or capacity. The resolver checks the quote again before committing.
- Person journeys reserve finite road capacity, pay any fare to the existing
  registry account, progress over logical time and retain their ETA through saves.
  The latest journey is indexed by actor ID. Arrived and cancelled journeys cannot
  arrive again.
- NPC routines and autonomous goal travel use this same system in the explicit
  `phase06` workload. A travelling citizen cannot simultaneously work at the
  destination, use an object, or run a second routine. Brain changes preserve the
  journey and individual state.
- Regional freight removes the supplier's stock, pays the supplier and transport
  counterpart, and holds goods in transit until a scheduled arrival. Recipient
  industrial warehouse reservations include incoming cargo. Quotes inside one
  atomic proposal read staged inventories and shipments as well as live state.
- Weather, fire, flooding and explicit road closures can delay travel. Pending
  arrivals remain scheduled. Death or emigration cancels an active person journey
  without erasing its identity or creating a refund.
- Resolver resource claims cover indirect citizen changes, preventing a competing
  stale decision from overwriting travel needs or position in the same resolution.

The region graph uses deterministic shortest travel-time paths, with lexical IDs
as tie breakers. Local walking uses 80 metres per logical minute and local cargo
uses 250; inter-region link speeds, fees, distances and capacity are explicit data.
Initial roads form an abstract connected regional graph, rather than a street map.

## Ownership and costs

Committed records and the modified dictionaries are copied before replacement so
captured old module references do not change retroactively. That dictionary copy
still costs O(number of retained journeys or shipments). Direct actor/account
quote lookups use ephemeral overlays, and road capacity uses a validated load
index, avoiding separate population-wide scans for those operations. The overlays
are never persisted. No claim of constant total journey-update cost is made.

## Scope limits

This is abstract regional travel and freight, not vehicle physics, public transport,
street traffic, cargo spoilage, insurance or optimal rerouting of trips already in
progress. Capacity reservations cover all links of a trip for its duration. Completed
regional shipment records are retained for audit; their long-term archival is not
implemented. Industrial warehouse limits apply to normal shipment quotes; raw
administrative stock commands remain trusted resolver operations.

`tests/mobility06.test.ts` exercises payments, conservation, temporal ownership,
road capacity and delays, death cancellation, atomic rollback, simultaneous
conflicts, staged warehouse reservations, save/load continuity, and a second
player move rejected without advancing time.
