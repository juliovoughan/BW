import type { WorldState } from '../model';
import type { PropertySettings } from './model';
import { assertPropertyIntegrity } from './validation';

export const propertyDefaults: PropertySettings = {
  reviewMinutes: 1440, constructionTickMinutes: 30, rentPeriodMinutes: 1440,
  baseRentCents: 250, minRentCents: 100, maxRentCents: 3000, maxRentChange: .05,
  materialPerHome: 16, laborPerHome: 960, constructionRateCents: 30,
  projectBudgetCents: 80000, failureMinutes: 1440 * 14, enableAutonomousConstruction: true,
};
/** An explicit finite initial setup; never runs again on an initialized save. */
export function initializeProperty(world: WorldState, settings: Partial<PropertySettings> = {}): void {
  if (world.property) { assertPropertyIntegrity(world); return; }
  if (!world.life || !world.industry) throw new Error('Property requires life and industry.');
  const region = Object.values(world.regions).find(r => r.biome === 'town') ?? Object.values(world.regions)[0]!;
  const builderId = 'property:builder', accountId = 'account:property:builder';
  if (world.buildings[builderId] || world.accounts[accountId]) throw new Error('Property builder ID collision');
  world.buildings[builderId] = { id: builderId, name: 'Blackwater Construction', kind: 'workplace',
    position: { ...region.center, x: region.center.x + 180, y: region.center.y + 130 }, capacity: 8, residents: [], employees: [], jobs: 3,
    ownerId: 'world', width: 44, height: 36, accountId };
  world.accounts[accountId] = { id: accountId, ownerId: builderId, balanceCents: 0 };
  const capital = Math.min(300000, world.accounts.treasury!.balanceCents);
  world.accounts.treasury!.balanceCents -= capital; world.accounts[accountId]!.balanceCents += capital;
  if (capital) world.transactions.push({ id: `property-bootstrap:${builderId}`, at: world.time, from: 'treasury', to: accountId, amountCents: capital, reason: 'Explicit phase06 construction working capital allocation' });
  // One finite initial machine; subsequent construction uses the same physical equipment.
  world.life.inventories[builderId] = { 'construction-equipment': 1, 'building-material': 0 };
  const s = { ...propertyDefaults, ...settings };
  world.property = { version: 1, records: {}, leases: {}, plots: {}, projects: {}, builderId,
    nextProjectSequence: 1, nextReviewAt: world.time + 1, settings: s,
    stats: { rentPaidCents: 0, arrearsCents: 0, moves: 0, sales: 0, projectsStarted: 0,
      projectsCompleted: 0, projectsFailed: 0, materialsConsumed: 0, laborMinutes: 0,
      constructionPaidCents: 0, initialEquipment: 1, initialWorkingCapitalCents: capital } };
  for (const b of Object.values(world.buildings).sort((a, b) => a.id < b.id ? -1 : 1)) {
    const ownerId = b.ownerId ?? 'world'; b.ownerId = ownerId;
    const ownerAccountId = ownerId === 'world' ? 'treasury' : world.citizens[ownerId]?.accountId ?? (ownerId === world.player.id ? world.player.accountId : b.accountId);
    world.property.records[b.id] = { buildingId: b.id, ownerId, ownerAccountId, valueCents: 100000,
      rentCents: s.baseRentCents, condition: 1, lastReviewAt: world.time, listed: true };
    for (const actorId of b.kind === 'home' ? b.residents : []) if (world.citizens[actorId]?.alive) {
      const id = `lease:${b.id}:${actorId}`;
      world.property.leases[id] = { id, buildingId: b.id, actorId, startedAt: world.time,
        nextDueAt: world.time + s.rentPeriodMinutes, rentCents: s.baseRentCents, periodMinutes: s.rentPeriodMinutes,
        arrearsCents: 0, totalPaidCents: 0, status: 'active' };
    }
  }
  // Existing player bill remains the authority; it is deliberately not collected by PropertyEngine.
  const playerHome = world.life.profiles[world.player.id]?.homeId;
  const legacy = Object.values(world.life.expenses).find(e => e.actorId === world.player.id && e.id.startsWith('rent:'));
  if (playerHome && legacy && world.property.records[playerHome]) {
    const id = `lease:${playerHome}:${world.player.id}`;
    world.property.leases[id] = { id, buildingId: playerHome, actorId: world.player.id, startedAt: world.time,
      nextDueAt: legacy.nextDueAt, rentCents: legacy.amountCents, periodMinutes: legacy.periodMinutes,
      arrearsCents: legacy.arrearsCents, totalPaidCents: 0, status: 'active', externalExpenseId: legacy.id };
  }
  for (const r of Object.values(world.regions).sort((a, b) => a.id < b.id ? -1 : 1)) {
    if (r.biome === 'wetland' || r.biome === 'island') continue;
    for (let i = 0; i < 2; i++) {
      const id = `plot:${r.id}:${i}`;
      world.property.plots[id] = { id, ownerId: 'world', priceCents: 15000,
        position: { ...r.center, x: r.center.x + 240 + i * 70, y: r.center.y + 190 } };
    }
  }
  assertPropertyIntegrity(world);
}
