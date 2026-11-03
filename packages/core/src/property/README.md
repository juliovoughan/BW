# Property and construction — Phase 06

`WorldState.property` is an optional, versioned extension. Existing Phase 03–05
saves retain their original behavior until explicitly upgraded to workload
`phase06`. Reinitialization never refills equipment, cash, land or materials.

## Operational behavior

- `PropertyRecord` references canonical buildings: residential, commercial and
  productive premises. `Building.ownerId` owns the asset; residents, employees
  and a residential lease express occupancy and authorization separately.
- Prices and estimated values respond gradually to actual housing occupancy.
  Revaluation changes no account balance. A region with no homes is not itself
  housing demand. Sales transfer real funds and preserve occupants and leases.
- Adult residents receive individual leases. Rent is an actual transfer from
  the tenant account to the current owner account. A missing balance becomes
  persistent arrears; a second collection before the next due time is rejected.
  Death, departure or relocation ends occupancy without deleting outstanding debt.
- The player's previous `rent:*` expense remains authoritative. The corresponding
  lease is marked `externalExpenseId`, so rent is not collected twice. Relocating
  that player through this extension is rejected until the legacy contract has a
  supported settlement path.
- Changing residence updates the canonical resident list, citizen home and life
  profile together. It does not teleport the actor. Reserved immigration beds,
  player occupancy and other moves in the same proposal count toward capacity.

## Construction

`property.start` reserves a real finite plot or targets productive premises owned
by the investor. A dedicated contractor has one finite construction machine and
an operating account funded from the existing treasury. No second currency or
simulation clock is introduced.

Each project reserves delivered materials once. Workers must be living urban
residents with an actual construction employment contract, a valid shift and a
working activity at the contractor. Travelling workers contribute no labor.
Climate at the construction site can block the work. The prepared labor rate is
valid only until the next activity, shift or update boundary: materials delivered
later never create work retrospectively.

As work elapses, the investor pays real contractor service installments. The
existing employment system separately pays employee wages; this extension does
not pay those wages twice. The budget is a spending ceiling on a real account,
not a minted or duplicated escrow balance. If the investor spends that account
elsewhere, construction pauses or fails. Idle construction contracts are released
through the existing employment settlement service when no project remains.

Completion consumes the reserved material, creates a canonical empty home with
its own initially empty account/inventory, or expands real productive premises.
The industry extension activates expanded productive capacity using a matching,
idempotent completed-project receipt. Failed or cancelled work returns unconsumed
materials; paid labor remains a real sunk cost. Cancellation first settles
elapsed, affordable labor since the preceding tick, including partial funding;
replaying cancellation cannot collect those services again. Unfinished projects and exact rate
cursors survive save/load.

`PropertyEngine` reviews current housing offers and pressure before investing.
It also consults recent storage bottlenecks and observed demand for productive
expansions, so a nightly lack of workers does not erase daytime capacity pressure.
Its procurement callback uses the actual industry and freight services.

## Explicit remaining scope

Commercial tenancy contracts, recurring maintenance services, mortgages,
eviction/legal proceedings, inheritance, detailed construction geometry, and
autonomous household formation are not implemented here. Outstanding debt on an
ended lease is preserved, but there is no court collection or repayment policy.
Construction workers use an abstract contractor activity; this is not a visual
construction-site movement or equipment physics system.

`tests/property06.test.ts` exercises real resolver/scheduler payment, arrears,
finite input/labor, completion, failure, productive activation, rollback,
relocation, ownership and save/load/time-chunk continuity. Full local production
and transportation chains are separate runtime integration scenarios.
