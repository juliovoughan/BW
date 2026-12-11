import { isUrbanResident } from './demography/selectors';
import type { Building, Citizen, Player, WorldState } from './model';
import { invariant } from './validation';

export interface Household { id: string; homeId: string; founderId: string }
export interface HouseholdInvitation { householdId: string; sponsorId: string }
export interface HouseholdState {
  version: 1; groups: Record<string, Household>; membership: Record<string, string>;
  invitations: Record<string, HouseholdInvitation>;
}
export type HouseholdCommand =
  | { type: 'household.create'; actorId: string }
  | { type: 'household.invite'; actorId: string; guestId: string }
  | { type: 'household.join'; actorId: string; householdId: string }
  | { type: 'household.leave'; actorId: string }
  | { type: 'household.store' | 'household.withdraw'; actorId: string; goodId: string; quantity: number };

const pantryPrefix = 'pantry:common:';
export const householdPantryId = (householdId: string): string => pantryPrefix + householdId;
export function householdPantryOwner(world: WorldState, ownerId: string): Household | undefined {
  return ownerId.startsWith(pantryPrefix) ? own(world.households?.groups, ownerId.slice(pantryPrefix.length)) : undefined;
}

function own<T>(record: Record<string, T> | undefined, id: string): T | undefined {
  return record && Object.hasOwn(record, id) ? record[id] : undefined;
}

export function initializeHouseholds(world: WorldState): void {
  invariant(!world.households && world.life?.foodShelfLife && world.property, 'Households require Phase11+ food lots and property');
  world.households = { version: 1, groups: {}, membership: {}, invitations: {} };
}

interface HomeReader {
  actor(id: string): Citizen | Player | undefined;
  building(id: string): Building | undefined;
  playerHome(): string | undefined;
  resident(id: string): boolean;
}

function residentialHome(reader: HomeReader, id: string): Building | undefined {
  const actor = reader.actor(id);
  if (!actor || !reader.resident(id)) return undefined;
  const citizen = 'alive' in actor ? actor : undefined;
  if (citizen && !citizen.alive) return undefined;
  const idOfHome = citizen ? citizen.homeId : reader.playerHome();
  const home = idOfHome === undefined ? undefined : reader.building(idOfHome);
  return home?.kind === 'home' && (!citizen || home.residents.includes(id)) ? home : undefined;
}

export function assertHouseholdIntegrity(world: WorldState): void {
  const state = world.households;
  if (state === undefined) return;
  invariant(state?.version === 1 && world.life?.foodShelfLife && world.property, 'Invalid household version or workload');
  for (const value of [state.groups, state.membership, state.invitations]) {
    invariant(value && typeof value === 'object' && !Array.isArray(value), 'Invalid household records');
  }
  const reader: HomeReader = {
    actor: id => id === world.player.id ? world.player : own(world.citizens, id),
    building: id => own(world.buildings, id),
    playerHome: () => world.life?.profiles[world.player.id]?.homeId,
    resident: id => isUrbanResident(world, id),
  };
  for (const [id, group] of Object.entries(state.groups)) {
    invariant(group && group.id === id && /^household:[1-9]\d*$/.test(id)
      && Number.isSafeInteger(Number(id.slice('household:'.length))) && Number(id.slice('household:'.length)) < world.nextId
      && own(world.buildings, group.homeId)?.kind === 'home'
      && (group.founderId === world.player.id || own(world.citizens, group.founderId)), 'Invalid household identity');
  }
  for (const [actorId, householdId] of Object.entries(state.membership)) {
    const group = typeof householdId === 'string' ? own(state.groups, householdId) : undefined;
    invariant(group && residentialHome(reader, actorId)?.id === group.homeId, 'Household member must reside at the household home');
  }
  for (const [guestId, invite] of Object.entries(state.invitations)) {
    invariant(invite && own(state.groups, invite.householdId) && guestId !== invite.sponsorId
      && reader.actor(guestId) && reader.actor(invite.sponsorId), 'Invalid household invitation');
  }
}

export class HouseholdDraft {
  private readonly groups = new Map<string, Household>();
  private readonly membership = new Map<string, string | null>();
  private readonly invitations = new Map<string, HouseholdInvitation | null>();
  constructor(private readonly state: HouseholdState, private readonly reader: HomeReader, private readonly nextId: () => string) {}

  private member(id: string): string | null | undefined {
    return this.membership.has(id) ? this.membership.get(id) : own(this.state.membership, id);
  }
  private group(id: string): Household | undefined {
    return this.groups.get(id) ?? own(this.state.groups, id);
  }
  private home(id: string): Building {
    const home = residentialHome(this.reader, id);
    invariant(home, 'Living urban resident with confirmed housing required');
    return home;
  }

  private removeMember(id: string): void {
    this.membership.set(id, null);
    for (const [guest, invite] of Object.entries(this.state.invitations)) {
      if (invite.sponsorId === id && !this.invitations.has(guest)) this.invitations.set(guest, null);
    }
    for (const [guest, invite] of this.invitations) {
      if (invite?.sponsorId === id) this.invitations.set(guest, null);
    }
  }

  change(command: Extract<HouseholdCommand, { type: 'household.create' | 'household.invite' | 'household.join' | 'household.leave' }>): void {
    const { actorId } = command;
    if (command.type === 'household.leave') {
      invariant(this.member(actorId), 'Actor is not a household member');
      this.removeMember(actorId);
      return;
    }
    if (command.type === 'household.invite') {
      const id = this.member(actorId), group = id ? this.group(id) : undefined;
      invariant(group && this.home(actorId).id === group.homeId && this.home(command.guestId).id === group.homeId
        && !this.member(command.guestId), 'Invitation requires a resident member and an unaffiliated co-resident');
      this.invitations.set(command.guestId, { householdId: group.id, sponsorId: actorId });
      return;
    }
    invariant(!this.member(actorId), 'Leave the current household before joining another');
    const home = this.home(actorId);
    if (command.type === 'household.create') {
      const id = this.nextId();
      invariant(!this.group(id), 'Household ID already exists');
      this.groups.set(id, { id, homeId: home.id, founderId: actorId });
      this.membership.set(actorId, id);
      this.invitations.set(actorId, null);
      return;
    }
    const group = this.group(command.householdId);
    invariant(group?.homeId === home.id, 'Household requires co-residence');
    if (actorId !== group.founderId) {
      const invitation = this.invitations.has(actorId) ? this.invitations.get(actorId) : own(this.state.invitations, actorId);
      invariant(invitation?.householdId === group.id && this.member(invitation.sponsorId) === group.id
        && this.home(invitation.sponsorId).id === home.id, 'Join requires an invitation from a current resident member');
    }
    this.membership.set(actorId, group.id);
    this.invitations.set(actorId, null);
  }

  pantry(actorId: string): { id: string; home: Building } {
    const member = this.member(actorId), group = member ? this.group(member) : undefined;
    const home = this.home(actorId);
    invariant(group?.homeId === home.id, 'Only a resident household member may access its pantry');
    return { id: householdPantryId(group.id), home };
  }

  /** Empty groups still use physical space while their stock remains at the house. */
  *pantriesAt(homeId: string): IterableIterator<string> {
    for (const group of Object.values(this.state.groups)) {
      if (group.homeId === homeId) yield householdPantryId(group.id);
    }
    for (const group of this.groups.values()) {
      if (group.homeId === homeId) yield householdPantryId(group.id);
    }
  }

  reconcile(actorIds: Iterable<string>): void {
    for (const id of actorIds) {
      const membership = this.member(id);
      if (membership && residentialHome(this.reader, id)?.id !== this.group(membership)?.homeId) this.removeMember(id);
    }
  }

  commit(): void {
    for (const [id, invite] of this.invitations) {
      if (invite === null) delete this.state.invitations[id];
      else this.state.invitations[id] = invite;
    }
    for (const [id, group] of this.groups) this.state.groups[id] = group;
    for (const [id, householdId] of this.membership) {
      if (householdId === null) delete this.state.membership[id];
      else this.state.membership[id] = householdId;
    }
  }
}
