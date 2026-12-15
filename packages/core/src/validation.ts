import { assertRecoveryIntegrity } from './recovery/validation';
import { assertWarmArchiveIntegrity } from './storage/warm-archive';
import { assertIndustryIntegrity } from './industry';
import { assertPropertyIntegrity } from './property';
import { assertMobilityIntegrity } from './mobility';
import { assertHouseholdIntegrity } from './households';
import { assertSpaceIntegrity } from './spaces';
import { assertServiceIntegrity } from './services';
import { assertCareIntegrity } from './care';
import { assertColdHistoryIntegrity } from './storage/cold-history';
import { assertEconomicIntegrity } from './economics';
import { assertDemographyIntegrity, isUrbanResident } from './demography';
import type { Citizen, Needs, Position, Region, WorldState } from './model';
import { hasHouseholdFoodPlanning, type FoodPurchaseRetry, type HouseholdFoodRecord } from './household-food';
import { validateActionQueue } from './actions/validation';
import { assertOrganizationIntegrity, organizationById } from './organizations';
import { assertLifeIntegrity } from './life-validation';
import { assertSocietyIntegrity } from './society';
import { assertAutonomyIntegrity } from './autonomy';
import { assertEcologyIntegrity } from './ecology';
import { assertTransportIntegrity } from './transport';
import { assertLifeCycleIntegrity } from './lifecycle/validation';

export function invariant(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
export function finite(value: unknown, label: string): asserts value is number {
  invariant(typeof value === 'number' && Number.isFinite(value), `${label} must be finite`);
}
export function tick(value: unknown, label: string): asserts value is number {
  invariant(Number.isSafeInteger(value) && (value as number) >= 0, `${label} must be a nonnegative integer minute`);
}
export function range(value: unknown, min: number, max: number, label: string): asserts value is number {
  finite(value, label); invariant(value >= min && value <= max, `${label} must be in [${min}, ${max}]`);
}
export function validateNeeds(value: Needs, label = 'needs'): void {
  invariant(value && typeof value === 'object', `${label} missing`);
  for (const key of ['hunger', 'energy', 'social', 'safety'] as const) range(value[key], 0, 100, `${label}.${key}`);
}
function strings(value: unknown, label: string): asserts value is string[] {
  invariant(Array.isArray(value) && value.every(entry => typeof entry === 'string'), `${label} must be a string array`);
}
export function validatePosition(value: Position, world: Pick<WorldState, 'regions'>): void {
  invariant(value && typeof value === 'object', 'Position missing');
  finite(value.x, 'position.x'); finite(value.y, 'position.y');
  invariant(typeof value.regionId === 'string' && Object.hasOwn(world.regions, value.regionId), `Unknown region ${value.regionId}`);
}
export function validateHouseholdFood(plan: HouseholdFoodRecord, world: Pick<WorldState, 'simulationConfig' | 'time'>): void {
  invariant(hasHouseholdFoodPlanning(world.simulationConfig?.workload) && plan, 'Household food plan requires Phase11 or newer');
  for (const value of [plan.evaluatedAt, plan.reviewAt, plan.foodBudgetCents, plan.essentialReserveCents, plan.expectedFoodCostCents, plan.anticipatedFoodDeficitCents]) tick(value, 'Household food plan');
  invariant(plan.reviewAt >= plan.evaluatedAt && plan.evaluatedAt <= world.time, 'Invalid household review interval');
  if (plan.nextIncomeAt !== undefined) tick(plan.nextIncomeAt, 'Household expected income');
  if (plan.strategy !== undefined) invariant(plan.strategy === 'DAILY' || plan.strategy === 'SHORT' || plan.strategy === 'WEEKLY' || plan.strategy === 'EXTENDED', 'Invalid food strategy');
  if (plan.lastPurchaseAt !== undefined) {
    tick(plan.lastPurchaseAt, 'Household purchase date'); tick(plan.purchasedUnits, 'Household purchase quantity');
    tick(plan.spentCents, 'Household purchase cost'); tick(plan.wasteUnitsAtPurchase, 'Household waste feedback');
    invariant(plan.lastPurchaseAt <= plan.evaluatedAt && plan.strategy && plan.purchasedUnits! > 0 && plan.spentCents! > 0, 'Incomplete household purchase feedback');
  }
}
export function validateFoodPurchaseRetry(retry: FoodPurchaseRetry, world: Pick<WorldState, 'simulationConfig' | 'time' | 'life' | 'buildings'>): void {
  invariant(hasHouseholdFoodPlanning(world.simulationConfig?.workload) && retry && typeof retry === 'object', 'Food purchase retry requires Phase11 or newer');
  invariant(typeof retry.marketId === 'string' && Object.hasOwn(world.life?.markets ?? {}, retry.marketId)
    && Object.hasOwn(world.buildings, retry.marketId), 'Food purchase retry references an unknown market');
  tick(retry.failedAt, 'Food purchase failure time');
  tick(retry.retryAt, 'Food purchase retry time');
  invariant(retry.failedAt <= world.time && retry.retryAt > retry.failedAt, 'Invalid food purchase retry interval');
  invariant((retry.level === 4 || retry.level === 5) && (retry.priority === 'HIGH' || retry.priority === 'CRITICAL'), 'Invalid food purchase priority');
  invariant(retry.reason === 'ITEM_UNAVAILABLE' || retry.reason === 'SHOP_CLOSED', 'Invalid food purchase retry reason');
}
export function validateCitizen(citizen: Citizen, world: Pick<WorldState, 'regions' | 'buildings' | 'accounts'> & Partial<Pick<WorldState,'demography'>>): void {
  invariant(typeof citizen.id === 'string' && citizen.id.length > 0, 'Citizen ID missing');
  invariant(citizen.origin === 'manual' || citizen.origin === 'procedural', `Invalid citizen origin: ${citizen.id}`);
  invariant(Number.isSafeInteger(citizen.age) && citizen.age >= 18, `Citizen ${citizen.id} must be an adult`);
  invariant(typeof citizen.name === 'string' && citizen.name.length > 0, `Citizen ${citizen.id} name missing`);
  invariant(typeof citizen.alive === 'boolean', `Citizen ${citizen.id} alive state missing`);
  invariant(['individual', 'batch', 'simple'].includes(citizen.brain), `Citizen ${citizen.id} invalid brain`);
  invariant(citizen.origin !== 'manual' || citizen.brain === 'individual', `Manual citizen ${citizen.id} must use individual brain`);
  validateNeeds(citizen.needs, `${citizen.id}.needs`); range(citizen.health, 0, 100, `${citizen.id}.health`);
  validatePosition(citizen.position, world);
  invariant(Object.hasOwn(world.buildings, citizen.homeId) && world.buildings[citizen.homeId]?.kind === 'home', `Citizen ${citizen.id} has no home`);
  invariant(Object.hasOwn(world.accounts, citizen.accountId), `Citizen ${citizen.id} account missing`);
  invariant(world.accounts[citizen.accountId]!.ownerId === citizen.id, `Citizen ${citizen.id} account owner mismatch`);
  if (citizen.workplaceId) invariant(Object.hasOwn(world.buildings, citizen.workplaceId), `Citizen ${citizen.id} workplace missing`);
  tick(citizen.nextDecisionAt, `${citizen.id}.nextDecisionAt`); tick(citizen.lastUpdateAt, `${citizen.id}.lastUpdateAt`); tick(citizen.promotedUntil, `${citizen.id}.promotedUntil`);
  invariant(Number.isSafeInteger(citizen.bornAt), `${citizen.id}.bornAt must be integer`);
  invariant(citizen.activity && ['idle', 'walking', 'working', 'sleeping', 'eating', 'socializing', 'sheltering'].includes(citizen.activity.kind), `Invalid activity: ${citizen.id}`);
  tick(citizen.activity.startedAt, `${citizen.id}.activity.startedAt`); tick(citizen.activity.until, `${citizen.id}.activity.until`);
  invariant(citizen.activity.until >= citizen.activity.startedAt, `Activity ends before it starts: ${citizen.id}`);
  if (citizen.activity.destination) validatePosition(citizen.activity.destination, world);
  invariant(citizen.alive || citizen.activity.kind === 'idle', `Dead citizen ${citizen.id} has an active routine`);
  invariant(!world.demography?.residency[citizen.id] || world.demography.residency[citizen.id]!.status === 'resident' || citizen.activity.kind === 'idle', `Nonresident ${citizen.id} has an urban routine`);
  invariant(Array.isArray(citizen.goals) && Array.isArray(citizen.memories), `Citizen ${citizen.id} collections missing`);
  strings(citizen.knowledge, `${citizen.id}.knowledge`); strings(citizen.inventory, `${citizen.id}.inventory`);
  strings(citizen.traits, `${citizen.id}.traits`); strings(citizen.preferences, `${citizen.id}.preferences`);
  invariant(typeof citizen.emotion === 'string' && typeof citizen.occupation === 'string', `Citizen ${citizen.id} text state missing`);
  invariant(citizen.appearance && typeof citizen.appearance === 'object', `Citizen ${citizen.id} appearance missing`);
  for (const key of ['skin', 'hair', 'shirt'] as const) invariant(Number.isInteger(citizen.appearance[key]) && citizen.appearance[key] >= 0 && citizen.appearance[key] <= 0xffffff, `Invalid appearance ${citizen.id}.${key}`);
  invariant(citizen.personality && citizen.skills && citizen.relationships, `Citizen ${citizen.id} components missing`);
  for (const key of ['sociability', 'diligence', 'courage', 'curiosity'] as const) range(citizen.personality[key], 0, 100, `${citizen.id}.personality.${key}`);
  for (const value of Object.values(citizen.skills)) range(value, 0, 100, `${citizen.id}.skill`);
  for (const goal of citizen.goals) { finite(goal.priority, 'goal.priority'); invariant(typeof goal.id === 'string' && ['work', 'rest', 'eat', 'socialize', 'shelter', 'explore'].includes(goal.kind), 'Invalid goal'); }
  for (const memory of citizen.memories) { tick(memory.at, 'memory.at'); range(memory.importance, 0, 1, 'memory.importance'); invariant(typeof memory.id === 'string' && typeof memory.summary === 'string' && typeof memory.kind === 'string', 'Invalid memory'); }
}
export function validateRegion(region: Region, world: Pick<WorldState, 'regions'>): void {
  invariant(typeof region.id === 'string', 'Region ID missing'); validatePosition(region.center, world); finite(region.radius, 'region.radius');
  invariant(region.radius > 0, 'Region radius must be positive');
  for (const key of ['soilMoisture', 'vegetation', 'flood', 'fire'] as const) range(region[key], 0, 1, `${region.id}.${key}`);
  invariant(region.weather && region.wildlife, `Region ${region.id} components missing`);
  for (const [key, value] of Object.entries(region.weather)) if (key !== 'condition') finite(value, `weather.${key}`);
  for (const key of ['temperature', 'humidity', 'wind', 'precipitation', 'cloud', 'trend', 'stormUntil'] as const) finite(region.weather[key], `weather.${key}`);
  tick(region.weather.stormUntil, 'weather.stormUntil');
  invariant(['clear', 'cloudy', 'fog', 'rain', 'snow', 'storm'].includes(region.weather.condition), 'Invalid weather condition');
  range(region.weather.humidity, 0, 1, 'weather.humidity'); range(region.weather.cloud, 0, 1, 'weather.cloud');
  invariant(region.weather.wind >= 0 && region.weather.precipitation >= 0, 'Weather wind/precipitation cannot be negative');
  for (const key of ['herbivores', 'predators', 'birds'] as const) { finite(region.wildlife[key], `wildlife.${key}`); invariant(region.wildlife[key] >= 0, 'Wildlife population cannot be negative'); }
  tick(region.lastUpdateAt, 'region.lastUpdateAt'); tick(region.nextUpdateAt, 'region.nextUpdateAt'); tick(region.revision, 'region.revision');
}

/** Full O(entities + links) audit for saves, tests, and debugging; normal commits validate only touched objects. */
export function assertWorldIntegrity(world: WorldState): void {
  invariant(world && typeof world === 'object', 'World missing');
  invariant(world.version === 1, 'Unsupported world version');
  invariant(typeof world.seed === 'string' && world.seed.length > 0, 'World seed missing');
  tick(world.time, 'world.time'); tick(world.revision, 'world.revision'); tick(world.nextId, 'world.nextId');
  for (const name of ['citizens', 'archives', 'buildings', 'regions', 'items', 'accounts'] as const) invariant(world[name] && typeof world[name] === 'object' && !Array.isArray(world[name]), `World ${name} missing`);
  invariant(world.player && typeof world.player.id === 'string' && typeof world.player.name === 'string' && Number.isSafeInteger(world.player.age) && world.player.age >= 18, 'Player must be an adult');
  validatePosition(world.player.position, world); validateNeeds(world.player.needs, 'player.needs');
  invariant(Object.hasOwn(world.accounts, world.player.accountId), 'Player account missing');
  invariant(world.accounts[world.player.accountId]!.ownerId === world.player.id, 'Player account owner mismatch');
  strings(world.player.inventory, 'player.inventory');
  if (world.player.actionQueue) {
    invariant(world.simulationConfig?.deliberateActionQueue, 'Player action queue requires deliberate action migration');
    validateActionQueue(world.player.actionQueue, world.player.id, world);
  }
  invariant(!Object.hasOwn(world.citizens, world.player.id), 'Player ID duplicates a citizen');
  const entityIds = new Set<string>([world.player.id]);
  for (const [id, region] of Object.entries(world.regions)) { invariant(id === region.id, `Region key mismatch ${id}`); validateRegion(region, world); }
  for (const [id, citizen] of Object.entries(world.citizens)) {
    invariant(id === citizen.id, `Citizen key mismatch ${id}`); invariant(!entityIds.has(id), `Duplicate entity ${id}`); entityIds.add(id);
    validateCitizen(citizen, world);
    if (citizen.householdFood !== undefined) validateHouseholdFood(citizen.householdFood, world);
    if (citizen.foodPurchaseRetry !== undefined) validateFoodPurchaseRetry(citizen.foodPurchaseRetry, world);
    if (citizen.actionQueue !== undefined) validateActionQueue(citizen.actionQueue, citizen.id, world);
    if (citizen.alive) {
      if (isUrbanResident(world, id)) {
        invariant(world.buildings[citizen.homeId]!.residents.includes(id), `Home does not reference resident ${id}`);
        if (citizen.workplaceId) invariant(world.buildings[citizen.workplaceId]!.employees.includes(id), `Workplace does not reference employee ${id}`);
      }
    } else invariant(Object.hasOwn(world.archives, id), `Dead citizen ${id} archive missing`);
  }
  for (const [id, building] of Object.entries(world.buildings)) {
    invariant(id === building.id && !entityIds.has(id), `Duplicate building ${id}`); entityIds.add(id);
    invariant(['home', 'shop', 'workplace', 'clinic'].includes(building.kind) && typeof building.name === 'string', `Invalid building ${id}`);
    finite(building.width, 'building.width'); finite(building.height, 'building.height'); invariant(building.width > 0 && building.height > 0, `Invalid building dimensions ${id}`);
    validatePosition(building.position, world);
    invariant(Array.isArray(building.residents) && Array.isArray(building.employees), `Building ${id} links missing`);
    invariant(Number.isInteger(building.capacity) && building.capacity >= building.residents.length, `Building ${id} exceeds housing capacity`);
    invariant(Number.isInteger(building.jobs) && building.jobs >= building.employees.length, `Building ${id} exceeds job capacity`);
    invariant(new Set(building.residents).size === building.residents.length && new Set(building.employees).size === building.employees.length, `Duplicate occupants in ${id}`);
    invariant(Object.hasOwn(world.accounts, building.accountId), `Building ${id} account missing`);
    invariant(world.accounts[building.accountId]!.ownerId === id, `Building ${id} account owner mismatch`);
    for (const resident of building.residents) invariant(world.citizens[resident]?.homeId === id, `Invalid resident ${resident} in ${id}`);
    for (const employee of building.employees) invariant(world.citizens[employee]?.workplaceId === id, `Invalid employee ${employee} in ${id}`);
  }
  const owned = new Map<string, string>();
  for (const actor of [world.player, ...Object.values(world.citizens)]) {
    for (const item of actor.inventory) {
      invariant(!owned.has(item), `Unique item ${item} appears in two inventories`); owned.set(item, actor.id);
      invariant(world.items[item]?.ownerId === actor.id, `Inventory owner mismatch for ${item}`);
    }
  }
  for (const [id, item] of Object.entries(world.items)) {
    invariant(id === item.id && !entityIds.has(id), `Duplicate item ${id}`); entityIds.add(id);
    invariant(typeof item.name === 'string' && item.name.length > 0, `Item ${id} name missing`);
    invariant(owned.get(id) === item.ownerId, `Item ${id} absent from owner's inventory`);
  }
  assertOrganizationIntegrity(world, entityIds);
  for (const [id, account] of Object.entries(world.accounts)) {
    invariant(id === account.id && Number.isSafeInteger(account.balanceCents) && account.balanceCents >= 0, `Invalid account ${id}`);
    const org = organizationById(world, account.ownerId);
    invariant(!org || org.accountId === id, 'Organization account must be its treasury');
    invariant(account.ownerId === 'world' || account.ownerId === 'treasury' || entityIds.has(account.ownerId) || Object.hasOwn(world.archives, account.ownerId), `Account ${id} owner missing`);
  }
  for (const citizen of Object.values(world.citizens)) {
    for (const [otherId, relationship] of Object.entries(citizen.relationships)) {
      invariant(otherId !== citizen.id && (Object.hasOwn(world.citizens, otherId) || otherId === world.player.id || Object.hasOwn(world.archives, otherId)), `Invalid relationship ${citizen.id} -> ${otherId}`);
      range(relationship.affinity, -100, 100, 'relationship.affinity'); range(relationship.trust, -100, 100, 'relationship.trust'); tick(relationship.lastInteraction, 'relationship.lastInteraction');
      const other = world.citizens[otherId];
      if (other) invariant(other.relationships[citizen.id]?.affinity === relationship.affinity && other.relationships[citizen.id]?.trust === relationship.trust, `Asymmetric relationship ${citizen.id} / ${otherId}`);
    }
  }
  for (const [id, archive] of Object.entries(world.archives)) {
    invariant(id === archive.id && Number.isSafeInteger(archive.age) && archive.age >= 18 && !world.citizens[id]?.alive, `Invalid archive ${id}`); tick(archive.diedAt, 'archive.diedAt');
    invariant(typeof archive.name === 'string' && typeof archive.cause === 'string' && typeof archive.occupation === 'string' && Number.isSafeInteger(archive.bornAt), `Archive ${id} biography fields missing`);
    strings(archive.pendingConsequences, `Archive ${id} consequences`); strings(archive.biography, `Archive ${id} biography`);
  }
  invariant(Array.isArray(world.transactions) && Array.isArray(world.log), 'World history missing');
  assertColdHistoryIntegrity(world); assertWarmArchiveIntegrity(world);
  const transactionIds = new Set<string>();
  for (const transaction of world.transactions) {
    invariant(!transactionIds.has(transaction.id), `Duplicate transaction ${transaction.id}`); transactionIds.add(transaction.id);
    invariant(Object.hasOwn(world.accounts, transaction.from) && Object.hasOwn(world.accounts, transaction.to), `Transaction ${transaction.id} account missing`);
    invariant(Number.isSafeInteger(transaction.amountCents) && transaction.amountCents > 0, `Invalid transaction ${transaction.id}`); tick(transaction.at, 'transaction.at');
  }
  const logIds = new Set<string>();
  for (const entry of world.log) {
    invariant(typeof entry.id === 'string' && !logIds.has(entry.id), `Duplicate/invalid log ${entry.id}`); logIds.add(entry.id);
    tick(entry.at, 'log.at'); invariant(typeof entry.message === 'string' && typeof entry.type === 'string' && typeof entry.important === 'boolean', 'Invalid log entry'); strings(entry.entityIds, 'log.entityIds');
  }
  invariant(world.narrative && Array.isArray(world.narrative.occurrences) && world.narrative.cooldowns && world.narrative.flags, 'Narrative state missing');
  const occurrenceIds = new Set<string>();
  for (const occurrence of world.narrative.occurrences) {
    invariant(!occurrenceIds.has(occurrence.id), `Duplicate occurrence ${occurrence.id}`); occurrenceIds.add(occurrence.id); tick(occurrence.at, 'occurrence.at');
    invariant(typeof occurrence.id === 'string' && typeof occurrence.eventId === 'string' && typeof occurrence.textId === 'string' && typeof occurrence.text === 'string' && typeof occurrence.resolved === 'boolean', 'Invalid occurrence');
    strings(occurrence.choices, 'occurrence.choices'); strings(occurrence.actorIds, 'occurrence.actorIds');
    invariant(new Set(occurrence.choices).size === occurrence.choices.length, `Duplicate choices ${occurrence.id}`);
    for (const actorId of occurrence.actorIds) invariant(actorId === world.player.id || Object.hasOwn(world.citizens, actorId) || Object.hasOwn(world.archives, actorId), `Unknown occurrence actor ${actorId}`);
    if (occurrence.resolved && occurrence.choices.length > 0) invariant(!!occurrence.choiceId && occurrence.choices.includes(occurrence.choiceId), `Invalid resolved choice ${occurrence.id}`);
    if (occurrence.choices.length === 0) invariant(!occurrence.choiceId, `Passive occurrence ${occurrence.id} cannot have a choice`);
  }
  for (const value of Object.values(world.narrative.cooldowns)) tick(value, 'narrative.cooldown');
  for (const value of Object.values(world.narrative.flags)) invariant(typeof value === 'boolean', 'Narrative flag must be boolean');
  invariant(world.stats && typeof world.stats === 'object', 'World stats missing');
  for (const key of ['brainTransitions', 'decisions', 'events', 'wagesPaidCents'] as const) invariant(Number.isSafeInteger(world.stats[key]) && world.stats[key] >= 0, 'Stats must be nonnegative integers');
  assertRecoveryIntegrity(world);
  assertIndustryIntegrity(world); assertPropertyIntegrity(world); assertMobilityIntegrity(world); assertSpaceIntegrity(world); assertServiceIntegrity(world); assertCareIntegrity(world);
  if (world.households !== undefined) assertHouseholdIntegrity(world);
  assertLifeIntegrity(world);
  assertEconomicIntegrity(world); assertDemographyIntegrity(world);
  assertSocietyIntegrity(world); assertAutonomyIntegrity(world); assertEcologyIntegrity(world); assertTransportIntegrity(world);
  assertLifeCycleIntegrity(world);
  if (world.simulationConfig) {
    invariant(world.simulationConfig.version === 1 && ['phase04', 'phase05', 'phase06', 'phase09', 'phase10', 'phase11', 'phase12', 'phase13'].includes(world.simulationConfig.workload), 'Unsupported simulation configuration');
    const planningLimit = world.simulationConfig.actionPlanningLimit;
    invariant(world.simulationConfig.deliberateActionQueue === undefined || world.simulationConfig.deliberateActionQueue === true && world.simulationConfig.workload === 'phase13', 'Deliberate action queues require Phase13');
    if (planningLimit !== undefined) invariant(world.simulationConfig.workload === 'phase12'
      && Number.isInteger(planningLimit) && planningLimit >= 1 && planningLimit <= 4, 'Invalid Phase12 action planning limit');
    invariant(world.society && world.autonomy && world.ecology && world.transport, 'Phase04 configuration requires all versioned extensions');
    if (world.simulationConfig.workload !== 'phase04') invariant(world.economics && world.demography, 'Phase05 configuration requires economic and demographic extensions');
    if (['phase06', 'phase09', 'phase10', 'phase11', 'phase12', 'phase13'].includes(world.simulationConfig.workload)) invariant(world.industry && world.property && world.mobility, 'Phase06 requires industry, property and mobility');
    if (['phase09', 'phase10', 'phase11', 'phase12', 'phase13'].includes(world.simulationConfig.workload)) invariant(world.recovery, 'Phase09 requires versioned recovery settings');
    if (hasHouseholdFoodPlanning(world.simulationConfig.workload)) invariant(world.life?.foodShelfLife, 'Phase11 requires canonical food shelf life');
    const distances = world.simulationConfig.brainDistances;
    if (distances) {
      for (const value of Object.values(distances)) invariant(Number.isFinite(value) && value >= 0, 'Invalid brain distance');
      invariant(distances.individual > 0 && distances.batch > distances.individual && distances.hysteresis < distances.individual, 'Invalid brain distance boundaries');
    }
  }
}
