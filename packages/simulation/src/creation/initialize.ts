import { personalityDefinition, type AcquiredTrait, type Building, type CharacterAppearance, type CharacterProfile, type WorldState } from '@blackwater/core';
import { creationCatalog, creationOptionsSchema, type CreationOptions } from '../../../content/src/creation/schema';

export const DEFAULT_APPEARANCE: CharacterAppearance = { gender: 'nonbinary', hairStyle: 'short', face: 'oval', skin: 0xe0b58d, hair: 0x302c2a, shirt: 0x5b7996 };
export const DEFAULT_CREATION_OPTIONS: Extract<CreationOptions, { mode: 'custom' }> = {
  mode: 'custom', name: 'Alex Morgan', age: 28, scenarioId: 'newcomer',
  appearance: { ...DEFAULT_APPEARANCE },
};

function createPlayerHome(world: WorldState, owned: boolean): Building {
  const id = 'home-player';
  if (world.buildings[id]) throw new Error('Player home already exists.');
  const candidates = [[640, 610], [640, 690], [680, 610], [1140, 500], [1140, 600]] as const;
  const site = candidates.find(([x, y]) => Object.values(world.buildings).every(building =>
    Math.abs(building.position.x - x) > building.width / 2 + 34 || Math.abs(building.position.y - y) > building.height / 2 + 30));
  if (!site) throw new Error('No clear plot is available for the starting player home.');
  const regionId = world.player.position.regionId;
  const accountId = 'property:home-player';
  const home: Building = { id, name: owned ? 'Casa do jogador' : 'Arrendamento do jogador', kind: 'home', position: { x: site[0], y: site[1], regionId }, capacity: 1, residents: [], employees: [], jobs: 0, width: 48, height: 40, accountId, ...(owned ? { ownerId: world.player.id } : {}) };
  world.buildings[id] = home;
  world.accounts[accountId] = { id: accountId, ownerId: id, balanceCents: 0 };
  return home;
}

/** Generation-only: scenarios declare initial endowments; runtime operations never mint this money. */
export function initializeCreation(world: WorldState, input?: CreationOptions): void {
  const life = world.life;
  if (!life) throw new Error('Initialize the life extension and economy before character creation.');
  if (life.profiles[world.player.id]) throw new Error('Player creation can only run once.');
  const options = creationOptionsSchema.parse(input ?? DEFAULT_CREATION_OPTIONS);
  const challenge = options.mode === 'challenge' ? creationCatalog.challenges.find(entry => entry.id === options.challengeId) : undefined;
  if (options.mode === 'challenge' && (!challenge || !challenge.available)) throw new Error(challenge?.unavailableReason ?? `Unknown challenge ${options.challengeId}.`);
  const character = options.mode === 'custom' ? options : challenge!.character;
  const scenarioId = options.mode === 'custom' ? options.scenarioId : challenge!.scenarioId;
  const scenario = creationCatalog.scenarios.find(entry => entry.id === scenarioId);
  if (!scenario) throw new Error(`Unknown creation scenario ${scenarioId}.`);
  if (!creationCatalog.hairStyles.includes(character.appearance.hairStyle) || !creationCatalog.faces.includes(character.appearance.face)) throw new Error('Unsupported hair style or face.');
  const extraTrait = options.mode === 'custom' ? options.extraTraitId : undefined;
  if (extraTrait && (!personalityDefinition(extraTrait) || !creationCatalog.creationTraits.includes(extraTrait) || scenario.traits.includes(extraTrait))) throw new Error('The extra trait must be one distinct, allowed personality trait.');
  for (const goodId of Object.keys(scenario.goods)) if (!life.goods[goodId]) throw new Error(`Scenario references unknown good ${goodId}.`);
  const account = world.accounts[world.player.accountId];
  if (!account) throw new Error('Player account missing.');
  const employer = scenario.employed ? Object.values(world.buildings).filter(building => building.kind !== 'home' && building.employees.length + Object.values(life.jobs).filter(job => job.actorId === world.player.id && job.workplaceId === building.id).length < building.jobs).sort((a, b) => a.kind === 'shop' && b.kind !== 'shop' ? -1 : a.kind !== 'shop' && b.kind === 'shop' ? 1 : a.id < b.id ? -1 : 1)[0] : undefined;
  if (scenario.employed && !employer) throw new Error('Worker scenario requires a real vacancy.');
  // Perform every fallible validation before mutating generation state.
  const home = scenario.housed ? createPlayerHome(world, scenario.ownedHome) : undefined;
  for (const [index, citizen] of Object.values(world.citizens).entries()) {
    if (life.profiles[citizen.id]) continue;
    life.profiles[citizen.id] = {
      actorId: citizen.id, homeId: citizen.homeId,
      appearance: { ...citizen.appearance, gender: (['female', 'male', 'nonbinary'] as const)[index % 3]!, hairStyle: creationCatalog.hairStyles[index % creationCatalog.hairStyles.length]!, face: creationCatalog.faces[index % creationCatalog.faces.length]! },
      traits: citizen.traits.map(id => ({ id, source: 'scenario', acquiredAt: world.time })),
    };
  }
  const traits: AcquiredTrait[] = scenario.traits.map(id => ({ id, source: 'scenario', acquiredAt: world.time }));
  if (extraTrait) traits.push({ id: extraTrait, source: 'creation', acquiredAt: world.time });
  for (const id of challenge?.traits ?? []) if (!traits.some(trait => trait.id === id)) traits.push({ id, source: 'challenge', acquiredAt: world.time });
  const profile: CharacterProfile = { actorId: world.player.id, appearance: { ...character.appearance }, traits, scenarioId, ...(home ? { homeId: home.id } : {}), ...(challenge ? { challengeId: challenge.id } : {}) };
  world.player.name = character.name;
  world.player.age = character.age;
  account.balanceCents = scenario.balanceCents;
  life.profiles[world.player.id] = profile;
  life.inventories[world.player.id] = { ...scenario.goods };
  if (scenario.id === 'homeless') world.player.position = { x: 500, y: 760, regionId: world.player.position.regionId };
  if (home && scenario.rentCents > 0) life.expenses['rent:player'] = { id: 'rent:player', actorId: world.player.id, payeeAccountId: home.accountId, amountCents: scenario.rentCents, periodMinutes: 1440, nextDueAt: world.time + 1440, arrearsCents: 0 };
  if (employer) life.jobs[world.player.id] = { actorId: world.player.id, workplaceId: employer.id, wageCentsPerMinute: 25, startMinute: 480, endMinute: 960, experience: 0 };
  if (challenge) life.challenge = { definitionId: challenge.id, startedAt: world.time, progress: Object.fromEntries(challenge.objectives.map(objective => [objective.id, 0])) };
  world.log.push({ id: `creation:${world.nextId++}`, at: world.time, type: 'character.created', message: `${character.name}: ${scenario.name}${challenge ? ` · ${challenge.name}` : ''}. Dotação inicial: ${scenario.balanceCents} cêntimos.`, entityIds: [world.player.id], important: true });
}
