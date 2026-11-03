import type { WorldState } from '../model';
import { invariant, validatePosition } from '../validation';
import { isUrbanResident } from '../demography/selectors';
import type { PropertyState } from './model';

const integer = (v: number, min = 0) => Number.isSafeInteger(v) && v >= min;
export function validatePropertyState(state: PropertyState, world: WorldState, pendingBuildings = new Set<string>(), checkOccupancy = true): void {
  invariant(state?.version === 1, 'Unsupported property state');
  invariant(world.buildings[state.builderId]?.kind === 'workplace', 'Property builder missing');
  invariant(integer(state.nextProjectSequence, 1) && integer(state.nextReviewAt), 'Invalid property clock');
  const s = state.settings;
  for (const key of ['reviewMinutes', 'constructionTickMinutes', 'rentPeriodMinutes', 'baseRentCents', 'minRentCents', 'maxRentCents', 'materialPerHome', 'laborPerHome', 'constructionRateCents', 'projectBudgetCents', 'failureMinutes'] as const)
    invariant(integer(s[key], 1), `Invalid property setting ${key}`);
  invariant(s.maxRentChange >= 0 && s.maxRentChange <= 1 && s.minRentCents <= s.baseRentCents && s.baseRentCents <= s.maxRentCents && typeof s.enableAutonomousConstruction === 'boolean', 'Invalid rent/construction policy');
  for (const [id, r] of Object.entries(state.records)) {
    invariant(id === r.buildingId && (world.buildings[id] || pendingBuildings.has(id)), 'Property must reference real premises');
    invariant(world.accounts[r.ownerAccountId] && (r.ownerId === 'world' || r.ownerId === world.player.id || world.citizens[r.ownerId]), 'Property owner missing');
    invariant(integer(r.valueCents, 1) && integer(r.rentCents, 1) && r.condition >= 0 && r.condition <= 1 && integer(r.lastReviewAt) && r.lastReviewAt <= world.time && typeof r.listed === 'boolean', 'Invalid property valuation');
    if (!pendingBuildings.has(id)) invariant(world.buildings[id]!.ownerId === r.ownerId, 'Property ownership diverged');
  }
  const active = new Set<string>();
  for (const [id, l] of Object.entries(state.leases)) {
    invariant(id === l.id && state.records[l.buildingId] && world.buildings[l.buildingId]?.kind === 'home' && (l.actorId === world.player.id || world.citizens[l.actorId]), 'Lease reference missing');
    invariant(['active', 'ended'].includes(l.status) && integer(l.startedAt) && integer(l.nextDueAt) && integer(l.rentCents, 1)
      && integer(l.periodMinutes, 1) && integer(l.arrearsCents) && integer(l.totalPaidCents), 'Invalid lease ledger');
    if (l.status === 'active') {
      invariant(!active.has(l.actorId), 'Actor has incompatible active leases'); active.add(l.actorId);
      if (checkOccupancy) {
        const c = world.citizens[l.actorId], home = world.buildings[l.buildingId]!;
        invariant(l.actorId === world.player.id ? world.life!.profiles[l.actorId]?.homeId === home.id
          : c?.alive && isUrbanResident(world, l.actorId) && c.homeId === home.id && home.residents.includes(l.actorId), 'Active lease requires real occupancy');
      }
    }
    if (l.externalExpenseId) invariant(world.life?.expenses[l.externalExpenseId]?.actorId === l.actorId, 'Legacy lease expense missing');
  }
  for (const [id, p] of Object.entries(state.plots)) {
    invariant(p.id === id && (p.ownerId === 'world' || p.ownerId === world.player.id || world.citizens[p.ownerId]) && integer(p.priceCents), 'Invalid plot'); validatePosition(p.position, world);
    if (p.projectId) invariant(state.projects[p.projectId]?.plotId === id, 'Plot reservation lost its project');
    if (p.buildingId) invariant(world.buildings[p.buildingId] || pendingBuildings.has(p.buildingId), 'Plot completed building missing');
  }
  const builders = new Set<string>();
  for (const [id, p] of Object.entries(state.projects)) {
    invariant(id === p.id && ['housing', 'productive'].includes(p.kind) && ['waiting-materials', 'building', 'blocked', 'completed', 'cancelled', 'failed'].includes(p.status), 'Invalid project');
    invariant(world.accounts[p.investorAccountId] && world.buildings[p.builderId], 'Project participants missing');
    for (const key of ['startedAt', 'lastUpdateAt', 'nextUpdateAt', 'materialRequired', 'reservedMaterial', 'materialConsumed', 'laborRequired', 'laborDone', 'budgetCents', 'paidCents', 'rateValidUntil', 'laborRate', 'expansionUnits'] as const)
      invariant(integer(p[key]), `Invalid construction quantity ${key}`);
    invariant(p.lastUpdateAt <= world.time && p.materialConsumed + p.reservedMaterial <= p.materialRequired && p.laborDone <= p.laborRequired && p.paidCents <= p.budgetCents, 'Construction conservation violated');
    invariant(new Set(p.workerIds).size === p.workerIds.length && p.workerIds.every(worker => !!world.citizens[worker]), 'Invalid construction workers');
    if (p.kind === 'housing') invariant(p.plotId && state.plots[p.plotId], 'Housing requires a finite plot');
    else invariant(p.targetBuildingId && world.buildings[p.targetBuildingId]?.kind !== 'home', 'Expansion requires productive premises');
    if (!['completed', 'failed', 'cancelled'].includes(p.status)) { invariant(!builders.has(p.builderId), 'Builder labor assigned to two projects'); builders.add(p.builderId); }
    if (p.status === 'completed') invariant(p.completedAt !== undefined && p.laborDone === p.laborRequired && p.materialConsumed === p.materialRequired && p.reservedMaterial === 0, 'Premature project completion');
  }
  for (const value of Object.values(state.stats)) invariant(integer(value), 'Invalid property statistics');
  const leases = Object.values(state.leases).filter(l => !l.externalExpenseId), projects = Object.values(state.projects);
  invariant(leases.reduce((sum, l) => sum + l.arrearsCents, 0) === state.stats.arrearsCents, 'Rent arrears accounting diverged');
  invariant(leases.reduce((sum, l) => sum + l.totalPaidCents, 0) === state.stats.rentPaidCents, 'Rent receipt accounting diverged');
  invariant(projects.length === state.stats.projectsStarted && projects.filter(p => p.status === 'completed').length === state.stats.projectsCompleted
    && projects.filter(p => p.status === 'failed').length === state.stats.projectsFailed, 'Construction status accounting diverged');
  invariant(projects.reduce((sum, p) => sum + p.paidCents, 0) === state.stats.constructionPaidCents
    && projects.reduce((sum, p) => sum + p.laborDone, 0) === state.stats.laborMinutes
    && projects.reduce((sum, p) => sum + p.materialConsumed, 0) === state.stats.materialsConsumed, 'Construction input/service accounting diverged');
}
export function assertPropertyIntegrity(world: WorldState): void { if (world.property) validatePropertyState(world.property, world); }
