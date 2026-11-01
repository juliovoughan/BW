import type { Citizen, Player, WorldCommand, WorldState } from './model';
import { SocietyDraft, societyResources, type SocietyCommand } from './society';
import { AutonomyDraft, autonomyResources, type AutonomyCommand } from './autonomy';
import { EcologyDraft, ecologyResources, type EcologyCommand } from './ecology';
import { TransportDraft, transportResources, type TransportCommand } from './transport';

interface Host { world: WorldState; actor(id: string, requireAlive?: boolean): Player | Citizen; citizen(id: string, requireAlive?: boolean): Citizen; apply(command: WorldCommand): void }
export function isExtensionCommand(command: WorldCommand): boolean { return command.type.startsWith('social.') || command.type.startsWith('autonomy.') || command.type.startsWith('ecology.') || command.type.startsWith('transport.'); }
/** Lazy adapters retain the existing atomic resolver and avoid allocations in legacy hot paths. */
export class ExtensionDraft {
  private society?: SocietyDraft;
  private autonomy?: AutonomyDraft;
  private ecology?: EcologyDraft;
  private transport?: TransportDraft;
  constructor(private readonly host: Host) {}
  apply(command: WorldCommand): boolean {
    if (command.type.startsWith('social.')) { (this.society ??= new SocietyDraft(this.host)).apply(command as SocietyCommand); return true; }
    if (command.type.startsWith('autonomy.')) { (this.autonomy ??= new AutonomyDraft(this.host)).apply(command as AutonomyCommand); return true; }
    if (command.type.startsWith('ecology.')) { (this.ecology ??= new EcologyDraft(this.host)).apply(command as EcologyCommand); return true; }
    if (command.type.startsWith('transport.')) { (this.transport ??= new TransportDraft(this.host)).apply(command as TransportCommand); return true; }
    return false;
  }
  prepare(): void { this.society?.prepare(); this.autonomy?.prepare(); this.ecology?.prepare(); this.transport?.prepare(); }
  commit(): void { this.society?.commit(); this.autonomy?.commit(); this.ecology?.commit(); this.transport?.commit(); }
}
export function extensionResources(command: WorldCommand): string[] | undefined {
  if (command.type.startsWith('social.')) return societyResources(command as SocietyCommand);
  if (command.type.startsWith('autonomy.')) return autonomyResources(command as AutonomyCommand);
  if (command.type.startsWith('ecology.')) return ecologyResources(command as EcologyCommand);
  if (command.type.startsWith('transport.')) return transportResources(command as TransportCommand);
  return undefined;
}
