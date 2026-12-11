import { isUrbanResident } from './demography/selectors';
import type { RecurringExpense } from './life-model';
import type { Citizen, Player, WorldState } from './model';
import { invariant } from './validation';

export interface Organization {
  id: string;
  kind: 'cooperative';
  name: string;
  accountId: string;
  memberIds: string[];
  stewardId: string | null;
}

export interface OrganizationState {
  version: 1;
  groups: Record<string, Organization>;
}

export type OrganizationCommand =
  | { type: 'organization.create'; actorId: string; name: string }
  | { type: 'organization.add-member' | 'organization.transfer-authority'; organizationId: string; actorId: string; memberId: string }
  | { type: 'organization.leave' | 'organization.assume-authority'; organizationId: string; actorId: string }
  | { type: 'organization.contribute-money'; organizationId: string; actorId: string; amountCents: number }
  | { type: 'organization.store' | 'organization.withdraw'; organizationId: string; actorId: string; goodId: string; quantity: number }
  | { type: 'organization.register-expense'; organizationId: string; actorId: string; payeeAccountId: string; amountCents: number; periodMinutes: number; nextDueAt: number }
  | { type: 'organization.settle-expense'; organizationId: string; actorId: string; expenseId: string };

export const organizationAccountId = (id: string): string => `treasury:${id}`;

export function organizationById(world: WorldState, id: string): Organization | undefined {
  const groups = world.organizations?.groups;
  return groups && Object.hasOwn(groups, id) ? groups[id] : undefined;
}

export function initializeOrganizations(world: WorldState): void {
  invariant(world.life && !world.organizations, 'Organizations require the life extension');
  world.organizations = { version: 1, groups: {} };
}

function eligible(actor: Player | Citizen | undefined, resident: boolean): actor is Player | Citizen {
  return !!actor && actor.age >= 18 && resident && (!('alive' in actor) || actor.alive);
}

function validName(name: unknown): name is string {
  return typeof name === 'string' && name.trim().length > 0 && name.trim().length <= 80;
}

export function assertOrganizationIntegrity(world: WorldState, entityIds: Set<string>): void {
  const state = world.organizations;
  if (state === undefined) return;
  invariant(state?.version === 1 && world.life && state.groups && typeof state.groups === 'object' && !Array.isArray(state.groups), 'Invalid organization state');
  for (const [id, org] of Object.entries(state.groups)) {
    const serial = Number(id.slice('organization:'.length));
    invariant(org && org.id === id && !entityIds.has(id) && !Object.hasOwn(world.archives, id) && /^organization:[1-9]\d*$/.test(id) &&
      Number.isSafeInteger(serial) && serial < world.nextId && org.kind === 'cooperative' && validName(org.name), 'Invalid organization identity');
    entityIds.add(id);
    invariant(org.accountId === organizationAccountId(id) && Object.hasOwn(world.accounts, org.accountId) &&
      world.accounts[org.accountId]!.ownerId === id, 'Organization treasury missing');
    invariant(Array.isArray(org.memberIds) && new Set(org.memberIds).size === org.memberIds.length &&
      org.memberIds.every((member, i) => typeof member === 'string' && (i === 0 || org.memberIds[i - 1]! < member) &&
        eligible(member === world.player.id ? world.player : Object.hasOwn(world.citizens, member) ? world.citizens[member] : undefined,
          isUrbanResident(world, member))), 'Invalid organization members');
    invariant(org.stewardId === null || org.memberIds.includes(org.stewardId), 'Organization steward must be a member');
  }
}

interface Host {
  world: WorldState;
  actor(id: string): Player | Citizen | undefined;
  isResident(id: string): boolean;
  isTravelling(id: string): boolean;
  id(prefix: string): string;
  createTreasury(org: Organization): void;
  transferMoney(from: string, to: string, amount: number, reason: string): void;
  transferStock(from: string, to: string, good: string, amount: number): void;
  expense(id: string): RecurringExpense | undefined;
  putExpense(expense: RecurringExpense, treasuryId: string): void;
}

export class OrganizationDraft {
  private readonly changes = new Map<string, Organization>();

  constructor(private readonly host: Host) {}

  get(id: string): Organization | undefined {
    return this.changes.get(id) ?? organizationById(this.host.world, id);
  }

  private member(id: string): Player | Citizen {
    const actor = this.host.actor(id);
    invariant(eligible(actor, this.host.isResident(id)), 'Organization requires a living urban adult');
    return actor;
  }

  private available(actor: Player | Citizen): void {
    const walking = 'activity' in actor && actor.activity.kind === 'walking' && actor.activity.until > this.host.world.time;
    invariant(!this.host.isTravelling(actor.id) && !walking, 'Organization actor is travelling');
  }

  apply(command: OrganizationCommand): void {
    const world = this.host.world;
    invariant(world.organizations, 'Organizations are not enabled');
    const actor = this.member(command.actorId);
    if (command.type === 'organization.create') {
      this.available(actor);
      invariant(validName(command.name), 'Invalid organization name');
      const id = this.host.id('organization');
      const org: Organization = { id, kind: 'cooperative', name: command.name.trim(), accountId: organizationAccountId(id), memberIds: [actor.id], stewardId: actor.id };
      this.host.createTreasury(org);
      this.changes.set(id, org);
      return;
    }

    const org = this.get(command.organizationId);
    invariant(org && org.memberIds.includes(actor.id), 'Actor is not a member of this organization');
    if (command.type === 'organization.leave') {
      this.remove(org, actor.id);
      return;
    }
    this.available(actor);
    if (command.type === 'organization.assume-authority') {
      invariant(org.stewardId === null, 'Organization already has a steward');
      this.changes.set(org.id, { ...org, stewardId: actor.id });
      return;
    }
    if (command.type === 'organization.contribute-money') {
      this.host.transferMoney(actor.accountId, org.accountId, command.amountCents, `Contribution: ${org.id}`);
      return;
    }

    invariant(org.stewardId === actor.id, 'Organization steward authority required');
    switch (command.type) {
      case 'organization.add-member':
        this.member(command.memberId);
        invariant(!org.memberIds.includes(command.memberId), 'Actor is already a member');
        this.changes.set(org.id, { ...org, memberIds: [...org.memberIds, command.memberId].sort() });
        break;
      case 'organization.transfer-authority':
        invariant(command.memberId !== actor.id && org.memberIds.includes(command.memberId), 'Choose another current member');
        this.available(this.member(command.memberId));
        this.changes.set(org.id, { ...org, stewardId: command.memberId });
        break;
      case 'organization.store':
        this.host.transferStock(actor.id, org.id, command.goodId, command.quantity);
        break;
      case 'organization.withdraw':
        this.host.transferStock(org.id, actor.id, command.goodId, command.quantity);
        break;
      case 'organization.register-expense': {
        invariant(command.nextDueAt > world.time, 'Organization expense must start in the future');
        invariant(!this.get(world.accounts[command.payeeAccountId]?.ownerId ?? ''), 'Organization-to-organization expenses are outside this contract');
        const id = this.host.id('organization-expense');
        invariant(!this.host.expense(id), 'Organization expense identity already exists');
        this.host.putExpense({ id, actorId: org.id, payeeAccountId: command.payeeAccountId,
          amountCents: command.amountCents, periodMinutes: command.periodMinutes, nextDueAt: command.nextDueAt, arrearsCents: 0 }, org.accountId);
        break;
      }
      case 'organization.settle-expense': {
        const expense = this.host.expense(command.expenseId);
        invariant(expense?.actorId === org.id && expense.nextDueAt <= world.time, 'Organization expense is unknown or not due');
        const periods = Math.floor((world.time - expense.nextDueAt) / expense.periodMinutes) + 1;
        const total = expense.arrearsCents + periods * expense.amountCents;
        this.host.transferMoney(org.accountId, expense.payeeAccountId, total, `Expense: ${expense.id}`);
        this.host.putExpense({ ...expense, nextDueAt: expense.nextDueAt + periods * expense.periodMinutes, arrearsCents: 0 }, org.accountId);
        break;
      }
      default: invariant(false, 'Unknown organization command');
    }
  }

  private remove(org: Organization, memberId: string): void {
    this.changes.set(org.id, { ...org, memberIds: org.memberIds.filter(id => id !== memberId),
      stewardId: org.stewardId === memberId ? null : org.stewardId });
  }

  reconcile(changedCitizens: Iterable<string>): void {
    const removed = new Set<string>();
    for (const id of changedCitizens) {
      if (!eligible(this.host.actor(id), this.host.isResident(id))) removed.add(id);
    }
    if (!removed.size) return;
    const groups = this.host.world.organizations!.groups;
    for (const id of new Set([...Object.keys(groups), ...this.changes.keys()])) {
      const org = this.get(id)!;
      for (const member of org.memberIds) if (removed.has(member)) this.remove(this.get(id)!, member);
    }
  }

  commit(): void {
    for (const [id, org] of this.changes) this.host.world.organizations!.groups[id] = org;
  }
}
