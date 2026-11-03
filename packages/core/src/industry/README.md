# Industry — Phase 06

This optional extension runs only in the explicit `phase06` workload. It reuses
canonical buildings, jobs, inventories, accounts, resolver transactions, logical
clock, event bus and scheduler. It introduces no renderer, service dependency or
second economic balance.

## Operational slice

The validated external `catalog.json` defines generic input/output recipes,
equipment, labor costs, storage and four initial facilities:

- Standing grain → wheat → flour; the existing food economy turns flour into
  bread and records consumption.
- Standing timber → raw timber → building materials; the property extension
  reserves delivered materials and incorporates them into completed construction.

The initial grain and timber are finite scenario resources, not goods created
on each production update. Machines and working capital are also explicit finite
initial endowments. Capital comes from the existing treasury. Reloading or
reinitializing an initialized extension replenishes none of them.

A contract alone supplies no labor. Production requires a living urban resident
working within the premises during the employment shift, or a real timed work
object action. Travelling workers do not contribute. Preparation records the
available inputs and labor rate until the next relevant boundary; a later input
arrival cannot retroactively create output. Recipes consume and produce integer
physical units. Fractional production credit is bounded, and idle time cannot
accumulate unlimited future production.

Warehouses count saleable input and output units. Standing resources and installed
equipment have separate physical meanings and do not occupy goods storage.
Procurement counts stock already in transit; it requests only available warehouse
space. The mobility quote also checks capacity so direct shipments use the same
rule. A recipe's net storage change bounds production safely, including recipes
whose outputs occupy more units than their inputs.

## Decisions and accounting

Scheduled reviews observe actual stock, outstanding requests, labor cost and
supplier prices. A configurable bounded step moves asking prices toward costs
and scarcity. These are simplified market rules, not a general price equilibrium
solver. Staffing scales with the facility's machinery allowance and real job
vacancies, and every hire must have a cash reserve under the existing finite
accounting rules.

`IndustryEngine.procure` records persistent demand, chooses available local
suppliers and submits ordinary paid freight commands. Orders deduct the buyer's
actual funds, credit the seller and freight counterpart, and hold goods in the
single regional cargo record until arrival. Unavailable stock, route capacity,
warehouse capacity or money leaves a real bottleneck. Repeating the request
counts pending cargo rather than buying the same target again.

`initialGoods`, `consumedGoods` and `producedGoods` support exact conservation
checks. `industryAccountingCorrections` reverses completed transformations for
an auditor; it does not change live stock. Price queries and offer selection
consume no RNG. Recent price/bottleneck history is limited to 32 observations per
facility. Completed expansion receipts remain persistent to prevent replay.

A productive construction completion adds real premises/storage capacity and
an allowance for equipment. It does not manufacture an extra machine: production
continues to use the minimum of physical equipment and the permitted limit.

## Remaining scope

This slice does not implement crop regrowth, annual planting, forestry ecology,
machine manufacturing, wear/maintenance, worker specialties for each industry,
financial loans, or unrestricted investment/firm creation. It provides four
working facilities and reusable recipes and procurement rules, not a complete
balanced economy for every target population. Long-duration demand, cash flow
and workforce balance must be assessed using the actual scenario and endurance
reports.

`tests/industry06.test.ts` exercises the real runtime for production, paid cargo,
finite accounts/resources, continuation and atomic rejection. The independent
urban scenarios cover the complete construction chain.
