import { RecoveryDraft, recoveryResources, type RecoveryCommand } from './recovery/resolver';
import { IndustryDraft, industryResources, type IndustryCommand } from './industry';
import { PropertyDraft, propertyResources, type PropertyCommand } from './property';
import { MobilityDraft, mobilityResources, type MobilityCommand } from './mobility';
import { EconomicDraft, economicsResources, type EconomicCommand } from './economics';
import { DemographyDraft, demographyResources, type DemographyCommand } from './demography';
import type { Account, Building, Citizen, Player, WorldCommand, WorldState } from './model';
import { SocietyDraft, societyResources, type SocietyCommand } from './society';
import { AutonomyDraft, autonomyResources, type AutonomyCommand } from './autonomy';
import { EcologyDraft, ecologyResources, type EcologyCommand } from './ecology';
import { TransportDraft, transportResources, type TransportCommand } from './transport';
import { SpaceDraft, spaceResources, type SpaceCommand, type SpaceRefusalEvent } from './spaces';
import type { SpaceState } from './spaces/model';
import type { EmploymentContract } from './life-model';
import { LifeCycleDraft, lifeCycleResources } from './lifecycle/resolver';
import type { LifeCycleCommand, LifeCycleState } from './lifecycle/model';

interface Host { noteArchiveConsequence?(actorId: string, text: string): void; peekActor?(id: string): Player | Citizen | undefined; isTravelling?(id: string): boolean; peekBuilding?(id: string): Building | undefined; peekJob?(id: string): EmploymentContract | undefined; peekPlayerHome?(): string | undefined; spaceRefused?(event: SpaceRefusalEvent): void; inventory?(id: string): Readonly<Record<string, number>> | undefined; consumePantry(actorId: string, goodId: string, quantity: number): void; consumeFood(actorId: string, goodId: string, quantity: number): void; loadFoodCargo(fromId: string, holdId: string, goodId: string, quantity: number, priceCents: number): void; deliverFoodCargo(toId: string, holdId: string, goodId: string): number; stageBuilding(building: Building, account: Account): void; stageCitizen(citizen: Citizen, account: Account): void; account(id: string): Account; building(id: string): Building; world: WorldState; actor(id: string, requireAlive?: boolean): Player | Citizen; citizen(id: string, requireAlive?: boolean): Citizen; apply(command: WorldCommand): void; isUrbanResident?(id: string): boolean; housingReservations?(id: string): readonly string[] }
export function isExtensionCommand(command: WorldCommand): boolean { return command.type.startsWith('recovery.') || command.type.startsWith('industry.') || command.type.startsWith('property.') || command.type.startsWith('mobility.') || command.type.startsWith('economic.') || command.type.startsWith('demography.') || command.type.startsWith('social.') || command.type.startsWith('autonomy.') || command.type.startsWith('ecology.') || command.type.startsWith('transport.') || command.type.startsWith('space.') || command.type.startsWith('lifecycle.'); }
/** Lazy adapters retain the existing atomic resolver and avoid allocations in legacy hot paths. */
export class ExtensionDraft {
  private recovery?: RecoveryDraft;
  private industry?: IndustryDraft;
  private property?: PropertyDraft;
  private mobility?: MobilityDraft;
  private economics?: EconomicDraft;
  private demography?: DemographyDraft;
  private society?: SocietyDraft;
  private autonomy?: AutonomyDraft;
  private ecology?: EcologyDraft;
  private transport?: TransportDraft;
  private spaces?: SpaceDraft;
  private lifeCycle?: LifeCycleDraft;
  constructor(private readonly host: Host) {}
  /** Life-cycle state as staged by this transaction (committed state when untouched). */
  lifeCycleState(): LifeCycleState | undefined { return this.lifeCycle?.staged(); }
  spaceOccupant(id: string): string | null | undefined { return this.spaces?.stagedOccupant(id); }
  spaceState(): SpaceState | undefined { return this.spaces?.stagedState(); }
  housingReservations(id: string): readonly string[] | undefined { return this.demography?.housingReservations(id); }
  profileHome(id: string): string | undefined { return this.property?.profileHome(id); }
  urbanResident(id: string): boolean | undefined { return this.demography?.urbanResident(id); }
  mobilityInTransit(id: string): boolean | undefined { return this.mobility?.inTransit(id); }
  apply(command: WorldCommand): boolean {
    if (command.type.startsWith('recovery.')) { (this.recovery ??= new RecoveryDraft(this.host)).apply(command as RecoveryCommand); return true; }
    if (command.type.startsWith('industry.')) { (this.industry ??= new IndustryDraft(this.host)).apply(command as IndustryCommand); return true; }
    if (command.type.startsWith('property.')) { (this.property ??= new PropertyDraft(this.host)).apply(command as PropertyCommand); return true; }
    if (command.type.startsWith('mobility.')) { (this.mobility ??= new MobilityDraft(this.host)).apply(command as MobilityCommand); return true; }
    if (command.type.startsWith('economic.')) { (this.economics ??= new EconomicDraft(this.host)).apply(command as EconomicCommand); return true; }
    if (command.type.startsWith('demography.')) { (this.demography ??= new DemographyDraft(this.host)).apply(command as DemographyCommand); return true; }
    if (command.type.startsWith('social.')) { (this.society ??= new SocietyDraft(this.host)).apply(command as SocietyCommand); return true; }
    if (command.type.startsWith('autonomy.')) { (this.autonomy ??= new AutonomyDraft(this.host)).apply(command as AutonomyCommand); return true; }
    if (command.type.startsWith('ecology.')) { (this.ecology ??= new EcologyDraft(this.host)).apply(command as EcologyCommand); return true; }
    if (command.type.startsWith('transport.')) { (this.transport ??= new TransportDraft(this.host)).apply(command as TransportCommand); return true; }
    if (command.type.startsWith('space.')) {
      const host = this.host;
      (this.spaces ??= new SpaceDraft({ world: host.world, peekActor: id => host.peekActor!(id), isTravelling: id => host.isTravelling!(id), isUrbanResident: id => host.isUrbanResident!(id),
        peekBuilding: id => host.peekBuilding!(id), peekJob: id => host.peekJob!(id),
        // A player home staged by property in this same transaction wins over the committed profile.
        peekPlayerHome: () => this.property?.profileHome(host.world.player.id) ?? host.peekPlayerHome!(), refused: event => host.spaceRefused!(event) })).apply(command as SpaceCommand);
      return true;
    }
    if (command.type.startsWith('lifecycle.')) { (this.lifeCycle ??= new LifeCycleDraft(this.host)).apply(command as LifeCycleCommand); return true; }
    return false;
  }
  prepare(): void { this.recovery?.prepare(); this.economics?.prepare(); this.demography?.prepare(); this.society?.prepare(); this.autonomy?.prepare(); this.ecology?.prepare(); this.transport?.prepare(); this.industry?.prepare(); this.property?.prepare(); this.mobility?.prepare(); this.spaces?.prepare(); this.lifeCycle?.prepare(); }
  commit(): void { this.recovery?.commit(); this.economics?.commit(); this.demography?.commit(); this.society?.commit(); this.autonomy?.commit(); this.ecology?.commit(); this.transport?.commit(); this.industry?.commit(); this.property?.commit(); this.mobility?.commit(); this.spaces?.commit(); this.lifeCycle?.commit(); }
}
export function extensionResources(command: WorldCommand): string[] | undefined {
  if (command.type.startsWith('recovery.')) return recoveryResources(command as RecoveryCommand);
  if (command.type.startsWith('industry.')) return industryResources(command as IndustryCommand);
  if (command.type.startsWith('property.')) return propertyResources(command as PropertyCommand);
  if (command.type.startsWith('mobility.')) return mobilityResources(command as MobilityCommand);
  if (command.type.startsWith('economic.')) return economicsResources(command as EconomicCommand);
  if (command.type.startsWith('demography.')) return demographyResources(command as DemographyCommand);
  if (command.type.startsWith('social.')) return societyResources(command as SocietyCommand);
  if (command.type.startsWith('autonomy.')) return autonomyResources(command as AutonomyCommand);
  if (command.type.startsWith('ecology.')) return ecologyResources(command as EcologyCommand);
  if (command.type.startsWith('transport.')) return transportResources(command as TransportCommand);
  if (command.type.startsWith('space.')) return spaceResources(command as SpaceCommand);
  if (command.type.startsWith('lifecycle.')) return lifeCycleResources(command as LifeCycleCommand);
  return undefined;
}
