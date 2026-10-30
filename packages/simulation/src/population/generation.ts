import { RandomStreams, type Building, type Citizen, type Position, type Region, type WorldState } from '@blackwater/core';
import { chooseBrain } from './brains';

const FIRST_NAMES = ['Alex', 'Morgan', 'Jordan', 'Casey', 'Riley', 'Taylor', 'Sam', 'Avery', 'Jamie', 'Robin', 'Cameron', 'Quinn', 'Drew', 'Rowan', 'Emerson', 'Blair'];
const LAST_NAMES = ['Ward', 'Rivera', 'Chen', 'Patel', 'Brooks', 'Sullivan', 'Reed', 'Park', 'Bennett', 'Alvarez', 'Kim', 'Costa', 'Hayes', 'Williams', 'Foster', 'Morgan'];
const SHIRTS = [0x5b7996, 0xc48763, 0x789578, 0x8f729e, 0xc6a562, 0x8a6864];
const SKIN = [0xf2cfab, 0xc7976f, 0x996548, 0x6e4934, 0xe0b58d];
const HAIR = [0x302c2a, 0x79533c, 0xb99a64, 0xbbb8b0, 0x543629];
const householdSize = 4;
const workplaceCapacity = 24;

function initialAccount(world: WorldState, id: string, ownerId: string, balanceCents: number): void {
  if (world.accounts[id]) throw new Error(`Population account already exists: ${id}`);
  world.accounts[id] = { id, ownerId, balanceCents };
}

function homePosition(region: Region, index: number, total: number, local: boolean): Position {
  if (local && index < 24) {
    const xs = [250, 350, 550, 780, 910, 1040];
    const ys = [180, 300, 600, 690];
    return { x: xs[index % xs.length]!, y: ys[Math.floor(index / xs.length)]!, regionId: region.id };
  }
  const side = Math.max(2, Math.ceil(Math.sqrt(Math.max(1, Math.ceil(total / householdSize)))));
  const spacing = Math.min(64, region.radius * 1.3 / side);
  return {
    x: Math.round(region.center.x + ((index % side) - (side - 1) / 2) * spacing),
    y: Math.round(region.center.y + (Math.floor(index / side) - (side - 1) / 2) * spacing),
    regionId: region.id,
  };
}

function createHome(world: WorldState, region: Region, index: number, total: number, local: boolean): Building {
  const id = `home-${region.id}-${String(index + 1).padStart(4, '0')}`;
  const accountId = `property:${id}`;
  initialAccount(world, accountId, id, 0);
  const building: Building = {
    id, name: `${region.name} · casa ${index + 1}`, kind: 'home',
    position: homePosition(region, index, total, local), capacity: householdSize,
    residents: [], employees: [], jobs: 0, width: 42, height: 34, accountId,
  };
  world.buildings[id] = building;
  return building;
}

function createWorkplace(world: WorldState, region: Region, index: number, local: boolean): Building {
  const id = `work-${region.id}-${String(index + 1).padStart(4, '0')}`;
  const accountId = `business:${id}`;
  // Explicit save-generation endowment: 30 eight-hour shifts per initial job, $15/hour.
  initialAccount(world, accountId, id, workplaceCapacity * 30 * 480 * 25);
  const firstLocal = local && index === 0;
  const building: Building = {
    id, name: firstLocal ? 'Harbor General Store' : `${region.name} · oficina ${index + 1}`,
    kind: firstLocal ? 'shop' : 'workplace',
    position: firstLocal ? { x: 440, y: 320, regionId: region.id } : local && index < 12 ? {
      x: [250, 350, 550, 780, 910, 1040][index % 6]!, y: index < 6 ? 380 : 500, regionId: region.id,
    } : {
      x: Math.round(region.center.x + Math.min(region.radius * 0.65, 180) + index % 5 * 58),
      y: Math.round(region.center.y - Math.min(region.radius * 0.65, 180) + Math.floor(index / 5) * 52),
      regionId: region.id,
    },
    capacity: 40, residents: [], employees: [], jobs: workplaceCapacity, width: firstLocal ? 64 : 48, height: 42, accountId,
  };
  world.buildings[id] = building;
  return building;
}

/** New-save generation only. No entity regeneration is performed on save/load or brain transitions. */
export function generatePopulation(world: WorldState, count: number, rng: RandomStreams): void {
  if (!Number.isSafeInteger(count) || count < 0 || count > 100_000) throw new Error('Population must be an integer between 0 and 100,000');
  if (Object.keys(world.citizens).length) throw new Error('Population has already been generated');
  const regions = Object.values(world.regions).sort((a, b) => {
    const da = Math.hypot(a.center.x - world.player.position.x, a.center.y - world.player.position.y);
    const db = Math.hypot(b.center.x - world.player.position.x, b.center.y - world.player.position.y);
    return da - db || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  });
  if (!regions.length && count) throw new Error('Cannot generate citizens without regions');
  const assignments: Region[] = [];
  const regionTotals = new Map<string, number>();
  for (let i = 0; i < count; i++) {
    const region = regions[i < Math.min(24, count) ? 0 : (i - Math.min(24, count)) % regions.length]!;
    assignments.push(region);
    regionTotals.set(region.id, (regionTotals.get(region.id) ?? 0) + 1);
  }
  const homes = new Map<string, Building[]>();
  const workplaces = new Map<string, Building[]>();
  for (let i = 0; i < count; i++) {
    const region = assignments[i]!;
    const local = region.id === regions[0]!.id;
    const regionHomes = homes.get(region.id) ?? [];
    homes.set(region.id, regionHomes);
    let home = regionHomes.at(-1);
    if (!home || home.residents.length >= home.capacity) {
      home = createHome(world, region, regionHomes.length, regionTotals.get(region.id)!, local);
      regionHomes.push(home);
    }
    const id = `npc-${String(i + 1).padStart(5, '0')}`;
    if (world.citizens[id] || world.archives[id]) throw new Error(`Citizen ID collision: ${id}`);
    const age = i === 0 ? 38 : rng.int('population.identity', 18, 82);
    const employed = i === 0 || age < 68 && i % 10 < 8;
    let workplace: Building | undefined;
    if (employed) {
      const regionWorkplaces = workplaces.get(region.id) ?? [];
      workplaces.set(region.id, regionWorkplaces);
      workplace = regionWorkplaces.at(-1);
      if (!workplace || workplace.employees.length >= workplace.jobs) {
        // Reuse a scenario-authored shop as long as it offers real vacancies.
        workplace = Object.values(world.buildings).find(b => b.kind !== 'home' && b.position.regionId === region.id && b.employees.length < b.jobs && !regionWorkplaces.includes(b));
        if (!workplace) workplace = createWorkplace(world, region, regionWorkplaces.length, local);
        regionWorkplaces.push(workplace);
      }
      workplace.employees.push(id);
    }
    home.residents.push(id);
    const accountId = `citizen:${id}`;
    initialAccount(world, accountId, id, rng.int('population.economy', 15000, 180000));
    const citizen: Citizen = {
      id, origin: i === 0 ? 'manual' : 'procedural',
      name: i === 0 ? 'Mira Ward' : `${rng.pick('population.identity', FIRST_NAMES)} ${rng.pick('population.identity', LAST_NAMES)}`,
      age, appearance: { skin: rng.pick('population.appearance', SKIN), hair: rng.pick('population.appearance', HAIR), shirt: rng.pick('population.appearance', SHIRTS) },
      personality: { sociability: rng.int('population.personality', 10, 95), diligence: rng.int('population.personality', 20, 95), courage: rng.int('population.personality', 10, 95), curiosity: rng.int('population.personality', 10, 95) },
      traits: [rng.pick('population.personality', ['patient', 'practical', 'reserved', 'outgoing', 'restless'])],
      skills: { work: rng.int('population.skills', 15, 80), social: rng.int('population.skills', 15, 80) },
      preferences: [rng.pick('population.personality', ['coast', 'forest', 'music', 'reading', 'gardening'])],
      needs: { hunger: rng.int('population.needs', 15, 38), energy: rng.int('population.needs', 65, 95), social: rng.int('population.needs', 45, 90), safety: 95 },
      health: 100, emotion: 'calm',
      goals: [
        { id: `${id}:rest`, kind: 'rest', targetId: home.id, priority: 30 },
        { id: `${id}:eat`, kind: 'eat', targetId: home.id, priority: 35 },
        { id: `${id}:social`, kind: 'socialize', priority: 20 },
        ...(workplace ? [{ id: `${id}:work`, kind: 'work' as const, targetId: workplace.id, priority: 50 }] : []),
      ],
      memories: [{ id: `${id}:arrival`, at: world.time, kind: 'biography', summary: `Vive em ${region.name} e ${workplace ? `trabalha em ${workplace.name}` : 'organiza a própria rotina'}.`, importance: 0.9 }],
      knowledge: [home.id, ...(workplace ? [workplace.id] : [])], homeId: home.id,
      ...(workplace ? { workplaceId: workplace.id } : {}), occupation: workplace ? workplace.kind === 'shop' ? 'comércio' : 'serviços locais' : age >= 68 ? 'reformado' : 'independente',
      accountId, inventory: [], relationships: {}, position: i === 0 && workplace ? {
        ...workplace.position, x: workplace.position.x + 20, y: workplace.position.y + workplace.height / 2 + 12,
      } : local && i < 24 ? {
        ...home.position, x: home.position.x + home.width / 2 + 10 + (home.residents.length - 1) % 2 * 10,
        y: home.position.y + home.height / 2 + 10 + Math.floor((home.residents.length - 1) / 2) * 10,
      } : { ...home.position },
      brain: 'simple', promotedUntil: 0,
      activity: { kind: 'idle', startedAt: world.time, until: world.time },
      nextDecisionAt: world.time + i % 9, lastUpdateAt: world.time,
      bornAt: Math.floor(world.time - age * 365.2425 * 1440), alive: true,
    };
    const distance = Math.hypot(citizen.position.x - world.player.position.x, citizen.position.y - world.player.position.y);
    citizen.brain = distance <= 600 ? 'individual' : distance <= 2000 ? 'batch' : 'simple';
    citizen.brain = chooseBrain(citizen, world.player.position, world.time);
    world.citizens[id] = citizen;
  }
  // Adults sharing housing are housemates; no contradictory parent/child genealogy is invented.
  for (const regionHomes of homes.values()) for (const home of regionHomes) {
    for (const a of home.residents) for (const b of home.residents) if (a !== b) {
      world.citizens[a]!.relationships[b] = { affinity: 35, trust: 45, lastInteraction: world.time };
    }
  }
}
