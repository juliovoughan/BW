import { assertWorldIntegrity, getActorSkillLevel, MemoryCheckpointStorage, CheckpointStore, pantryInventoryId, parseSave, serializeSave, type WorldCommand } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';
import { nodeSha256 } from '../tools/storage/node';
import { findWalkingRoute } from '../packages/simulation/src/navigation';
import { employmentRoles } from '../packages/simulation/src/economy/roles';
import { AutonomyActions } from '../packages/simulation/src/autonomy/actions';
import { executeRecoveryRoute } from '../packages/simulation/src/recovery/actions';
import { expect, it } from 'vitest';

const create = () => Simulation.create({ workload: 'phase13', deliberateActionQueue: true, seed: 'phase06-endurance-v1', population: 30 });
const reload = (simulation: Simulation) => Simulation.fromSave(parseSave(serializeSave(simulation.snapshot())));
function prepare(sim: Simulation, ...commands: WorldCommand[]) {
  expect(sim.resolver.resolve([{ id: `phase145-fixture:${sim.world.revision}`, source: 'fixture', priority: 1, commands }]).rejected).toEqual([]);
}

it('retains the real player travel order across a checkpoint, and cancels without a second outcome', async () => {
  const sim = create();
  const id = sim.world.player.id;
  let restored: Simulation | undefined;
  try {
    const origin = sim.world.player.position;
    const destination = Object.values(sim.world.regions).map(place => place.center)
      .find(position => position.regionId !== origin.regionId && findWalkingRoute(sim.world, origin, position))!;
    expect(destination).toBeDefined();
    const placed = sim.commitPlayerJourney(destination);
    expect(placed.ok, placed.reason).toBe(true);
    const order = sim.world.player.actionQueue!.intents.find(intent => intent.state === 'active')!;
    const journey = sim.world.mobility!.journeys[id]!;
    expect(order).toMatchObject({ type: 'travel', source: 'player', endsAt: journey.eta });
    const store = new CheckpointStore(new MemoryCheckpointStorage(), nodeSha256);
    await sim.checkpoint(store, 'phase145-player');
    restored = await Simulation.fromCheckpoint(store, 'phase145-player');
    expect(restored!.world.player.actionQueue!.intents).toContainEqual(order);
    restored!.actionPlans!.clearCache();
    expect(sim.commitPlayerJourney(destination).ok).toBe(false);
    for (const branch of [sim, restored!]) branch.advance(placed.durationMinutes!, { interruptible: false });
    expect(serializeSave(sim.snapshot())).toBe(serializeSave(restored!.snapshot()));
    expect(sim.world.player.actionQueue!.intents.find(intent => intent.id === order.id)?.state).toBe('completed');
    expect(sim.world.transactions.filter(transaction => transaction.reason === `Regional travel: ${journey.id}`)).toHaveLength(1);
    expect(sim.world.mobility!.journeys[id]!.status).toBe('arrived');
    const next = sim.commitPlayerJourney({ ...sim.world.player.position, x: sim.world.player.position.x + 150 });
    expect(next.ok, next.reason).toBe(true);
    expect(sim.cancelAction().ok).toBe(true);
    expect(sim.world.player.actionQueue!.intents.at(-1)?.state).toBe('cancelled');
    expect(sim.mobility!.command({ type: 'mobility.cancel', actorId: id, at: sim.world.time }).ok).toBe(false);
  } finally { sim.dispose(); restored?.dispose(); }
});

it('commits purchase and contract orders with their queue receipts and rejects unavailable effects', () => {
  const sim = create();
  let restored: Simulation | undefined;
  try {
    const { world } = sim, id = world.player.id;
    const market = Object.keys(world.life!.markets).find(key => world.life!.inventories[key]?.bread)!;
    expect(sim.buyGoods(market, 'unknown', 1).ok).toBe(false);
    expect(world.player.actionQueue).toBeUndefined();
    prepare(sim, { type: 'entity.move', actorId: id, to: world.buildings[market]!.position, reason: 'Observe counter' });
    expect(sim.buyGoods(market, 'bread').ok).toBe(true);
    expect(world.player.actionQueue!.intents.at(-1)).toMatchObject({ source: 'player', type: 'buy-food', state: 'completed', attempts: 1 });
    const vacancy = Object.values(world.buildings).find(building => building.kind !== 'home' && building.jobs > building.employees.length && !world.economics!.businesses[building.id])!;
    prepare(sim, { type: 'entity.move', actorId: id, to: vacancy.position, reason: 'Apply in person' });
    expect(sim.applyForJob(vacancy.id).ok).toBe(true);
    expect(world.player.actionQueue!.intents.at(-1)).toMatchObject({ source: 'player', type: 'apply-job', state: 'completed' });
    restored = reload(sim);
    const committed = serializeSave(restored.snapshot());
    expect(restored.applyForJob(vacancy.id).ok).toBe(false);
    expect(serializeSave(restored.snapshot())).toBe(committed);
    expect(restored.quitJob().ok).toBe(true);
    expect(restored.world.player.actionQueue!.intents.at(-1)).toMatchObject({ type: 'quit-job', state: 'completed' });
  } finally { sim.dispose(); restored?.dispose(); }
});

it('preserves a player object reservation in the queue and restores voluntary cancellation exactly once', () => {
  const sim = create();
  let restored: Simulation | undefined;
  try {
    const { world } = sim, id = world.player.id, home = world.life!.profiles[id]!.homeId;
    const object = Object.values(world.life!.objects).find(item => item.buildingId === home
      && world.life!.objectDefinitions[item.definitionId]?.actions.some(action => action.id === 'sleep'))!;
    expect(object).toBeDefined();
    prepare(sim, { type: 'entity.move', actorId: id, to: object.position, reason: 'Reach own object' });
    const action = sim.objects.available(id, object.id).find(entry => entry.id === 'sleep')!;
    const accepted = sim.objects.use(id, object.id, action.id);
    expect(accepted.ok, accepted.reason).toBe(true);
    expect(world.player.actionQueue!.intents.at(-1)).toMatchObject({ type: 'use-object', state: 'active' });
    restored = reload(sim);
    for (const branch of [sim, restored]) {
      expect(branch.cancelAction().ok).toBe(true);
      expect(branch.cancelAction().ok).toBe(false);
    }
    expect(world.player.actionQueue!.intents.at(-1)).toMatchObject({ state: 'cancelled' });
    expect(serializeSave(sim.snapshot())).toBe(serializeSave(restored.snapshot()));
  } finally { sim.dispose(); restored?.dispose(); }
});

it('writes matching advice receipts only for a qualified nearby mentor with known facts', () => {
  const sim = create();
  let restored: Simulation | undefined;
  try {
    const { world } = sim;
    const [learner, mentor] = Object.values(world.citizens);
    const workplace = world.buildings[world.life!.jobs[mentor!.id]!.workplaceId]!;
    expect(sim.social!.requestAdvice(learner!.id, mentor!.id, workplace.id).ok).toBe(false);
    prepare(sim, { type: 'entity.move', actorId: learner!.id, to: workplace.position, reason: 'Visit posting' },
      { type: 'entity.move', actorId: mentor!.id, to: workplace.position, reason: 'Meet attendee' },
      { type: 'development.record', evidence: { id: 'phase145:mentor-practice', actorId: mentor!.id, kind: 'practice', targetId: 'service', at: world.time, minutes: 1200 } });
    expect(getActorSkillLevel(world, mentor!.id, 'service')).toBeGreaterThanOrEqual(2);
    expect(sim.social!.discoverJob(learner!.id, workplace.id, 'personal-goal').ok).toBe(true);
    expect(sim.social!.discoverJob(mentor!.id, workplace.id).ok).toBe(true);
    const sequence = world.society!.nextEncounterSequence;
    const result = sim.social!.requestAdvice(learner!.id, mentor!.id, workplace.id);
    expect(result.ok, result.reason).toBe(true);
    expect(world.society!.nextEncounterSequence).toBe(sequence + 1);
    expect(world.citizens[learner!.id]!.actionQueue!.intents.at(-1)).toMatchObject({ type: 'seek-advice', targetId: mentor!.id, state: 'completed' });
    expect(world.citizens[mentor!.id]!.actionQueue!.intents.at(-1)).toMatchObject({ type: 'meet', targetId: learner!.id, state: 'completed' });
    restored = reload(sim);
    expect(restored.social!.requestAdvice(learner!.id, mentor!.id, workplace.id).ok).toBe(false);
    expect(serializeSave(restored.snapshot())).toBe(serializeSave(sim.snapshot()));
  } finally { sim.dispose(); restored?.dispose(); }
});

it('preserves an NPC contract on rejected promotion and atomically replaces it when qualified', () => {
  const sim = create();
  let restored: Simulation | undefined;
  try {
    const { world } = sim;
    const actor = Object.values(world.citizens).find(citizen => world.life!.jobs[citizen.id] && getActorSkillLevel(world, citizen.id, 'service') >= 2)!;
    expect(actor).toBeDefined();
    const workplace = Object.values(world.buildings).find(building => building.kind !== 'home'
      && building.jobs > building.employees.length && !world.economics!.businesses[building.id])!;
    const initialContract = world.life!.jobs[actor.id];
    const distant = Object.values(world.regions).find(region => region.id !== workplace.position.regionId)!;
    prepare(sim, { type: 'entity.move', actorId: actor.id, to: distant.center, reason: 'Start in another region' });
    expect(sim.employment.apply(actor.id, workplace.id, 'qualified-service', 'personal-goal', true).ok).toBe(false);
    expect(world.life!.jobs[actor.id]).toEqual(initialContract);
    prepare(sim, { type: 'entity.move', actorId: actor.id, to: workplace.position, reason: 'Reach workplace' });
    restored = reload(sim);
    for (const branch of [sim, restored]) {
      expect(branch.employment.apply(actor.id, workplace.id, 'qualified-service', 'personal-goal', true).ok).toBe(true);
      expect(branch.employment.apply(actor.id, workplace.id, 'qualified-service', 'personal-goal', true).ok).toBe(false);
      expect(branch.world.buildings[workplace.id]!.employees.filter(id => id === actor.id)).toHaveLength(1);
      expect(branch.world.citizens[actor.id]!.actionQueue!.intents.at(-1)).toMatchObject({ type: 'apply-job', source: 'personal-goal', purpose: 'qualified-service', state: 'completed' });
    }
    expect(serializeSave(sim.snapshot())).toBe(serializeSave(restored.snapshot()));
  } finally { sim.dispose(); restored?.dispose(); }
});

it('restores a pending pantry order, moves existing lots once and fails if access was lost', () => {
  const sim = create();
  let restored: Simulation | undefined, away: Simulation | undefined, cancelled: Simulation | undefined;
  try {
    const actor = Object.values(sim.world.citizens)[0]!, home = sim.world.buildings[actor.homeId]!, key = pantryInventoryId(actor.id, home.id);
    prepare(sim, { type: 'entity.move', actorId: actor.id, to: home.position, reason: 'At home' },
      { type: 'goods.adjust', ownerId: actor.id, goodId: 'bread', delta: 2, reason: 'Fixture provisions' });
    const original = sim.world.life!.inventories[actor.id]!.bread!;
    const result = sim.actions!.request({ actorId: actor.id, targetId: home.id, type: 'store-food', source: 'pns', priorityTier: 5,
      utilityScore: 10000, goodId: 'bread', quantity: 1, earliestStart: sim.world.time + 1 });
    expect(result.outcome).toBe('created');
    restored = reload(sim); away = reload(sim); cancelled = reload(sim);
    expect(cancelled.actions!.cancelPending(actor.id, result.intentId!)).toBe(true);
    expect(cancelled.actions!.cancelPending(actor.id, result.intentId!)).toBe(false);
    expect(cancelled.world.citizens[actor.id]!.actionQueue?.intents.find(row => row.id === result.intentId)?.state).toBe('cancelled');
    const elsewhere = Object.values(sim.world.regions).find(region => region.id !== home.position.regionId)!;
    prepare(away, { type: 'entity.move', actorId: actor.id, to: elsewhere.center, reason: 'Leave pantry' });
    for (const branch of [sim, restored, away, cancelled]) branch.advance(1, { interruptible: false });
    expect(serializeSave(sim.snapshot())).toBe(serializeSave(restored.snapshot()));
    expect(sim.world.citizens[actor.id]!.actionQueue?.intents.find(row => row.id === result.intentId)?.state).toBe('completed');
    expect(sim.world.life!.inventories[key]?.bread).toBe(1);
    expect(sim.world.life!.inventories[actor.id]!.bread).toBe(original - 1);
    expect(away.world.life!.inventories[key]?.bread ?? 0).toBe(0);
    expect(away.world.citizens[actor.id]!.actionQueue?.intents.find(row => row.id === result.intentId)?.state).toBe('failed');
    expect(cancelled.world.citizens[actor.id]!.actionQueue?.intents.some(row => row.id === result.intentId && row.state === 'completed')).toBeFalsy();
  } finally { sim.dispose(); restored?.dispose(); away?.dispose(); cancelled?.dispose(); }
});

it('commits one bilateral appointment from the autonomous society scheduler and replays its exact future', () => {
  const sim = create();
  const restored = reload(sim);
  const encounters: string[][] = [];
  const stop = sim.bus.on('world.changed', event => {
    if (event.commands.includes('social.encounter') && event.commands.filter(type => type === 'action.queue').length === 2) encounters.push([...event.actorIds ?? []]);
  });
  try {
    for (const branch of [sim, restored]) branch.advance(120, { interruptible: false });
    expect(encounters.length).toBeGreaterThan(0);
    expect(encounters.every(row => new Set(row).size >= 2)).toBe(true);
    expect(serializeSave(restored.snapshot())).toBe(serializeSave(sim.snapshot()));
  } finally { stop(); sim.dispose(); restored.dispose(); }
});

it('commits narrative player choices through the same queue after reopening', () => {
  const sim = create();
  let restored: Simulation | undefined;
  try {
    const actor = Object.values(sim.world.citizens)[0]!;
    prepare(sim, { type: 'entity.move', actorId: sim.world.player.id, to: actor.position, reason: 'Meet neighbour' });
    const greeting = sim.interact(actor.id);
    expect(greeting.ok, greeting.reason).toBe(true);
    expect(sim.world.player.actionQueue!.intents.at(-1)).toMatchObject({ type: 'socialize', source: 'player', state: 'completed' });
    restored = reload(sim);
    for (const branch of [sim, restored]) {
      expect(branch.choose(greeting.occurrenceId!, 'introduce').ok).toBe(true);
      const committed = serializeSave(branch.snapshot());
      expect(branch.choose(greeting.occurrenceId!, 'introduce').ok).toBe(false);
      expect(serializeSave(branch.snapshot())).toBe(committed);
    }
    expect(serializeSave(restored.snapshot())).toBe(serializeSave(sim.snapshot()));
  } finally { sim.dispose(); restored?.dispose(); }
});

it('takes the known job recovery route through the common queue without consuming or paying wages twice', () => {
  const sim = create();
  let restored: Simulation | undefined;
  try {
    const { world } = sim;
    const actor = Object.values(world.citizens).find(citizen => !world.life!.jobs[citizen.id])!;
    const workplace = Object.values(world.buildings).find(building => building.kind !== 'home'
      && building.jobs > building.employees.length && !world.economics!.businesses[building.id])!;
    expect(actor).toBeDefined();
    prepare(sim, { type: 'entity.move', actorId: actor.id, to: workplace.position, reason: 'Reach known workplace' });
    expect(sim.social!.discoverJob(actor.id, workplace.id).ok).toBe(true);
    const apply = (branch: Simulation) => executeRecoveryRoute(branch, actor.id, {
      id: 'phase145-known-job', kind: 'seek-known-job', targetId: workplace.id, estimatedMinutes: 60,
      confidence: 1, risk: 0, source: 'knowledge', observedAt: world.time,
    }, { employment: branch.employment, society: branch.social });
    const hunger = actor.needs.hunger, transactions = world.transactions.length;
    restored = reload(sim);
    for (const branch of [sim, restored]) {
      expect(apply(branch).state).toBe('completed');
      expect(branch.world.citizens[actor.id]!.actionQueue!.intents.at(-1)).toMatchObject({ type: 'apply-job', source: 'arp', state: 'completed' });
      expect(branch.world.citizens[actor.id]!.needs.hunger).toBe(hunger);
      expect(branch.world.transactions).toHaveLength(transactions);
      const committed = serializeSave(branch.snapshot());
      expect(apply(branch).state).toBe('completed');
      expect(serializeSave(branch.snapshot())).toBe(committed);
    }
    expect(serializeSave(restored.snapshot())).toBe(serializeSave(sim.snapshot()));
  } finally { sim.dispose(); restored?.dispose(); }
});

it('arbitrates two qualified replacements at the same tick for one funded vacancy', () => {
  const sim = create();
  try {
    const { world } = sim;
    const employer = world.buildings['work-forest-0001']!;
    expect(employer.employees).toHaveLength(1);
    expect(sim.employment.quit(employer.employees[0]!).ok).toBe(true);
    const applicants = Object.values(world.citizens).filter(actor => world.life!.jobs[actor.id]?.workplaceId === 'work-coast-0001'
      && getActorSkillLevel(world, actor.id, 'service') >= 2).slice(0, 2);
    expect(applicants).toHaveLength(2);
    const [a, b] = applicants.map(actor => actor.id) as [string, string];
    const cash = world.accounts[employer.accountId]!.balanceCents;
    const reserve = world.economics!.settings.hiringReserveDays * 480 * employmentRoles.find(role => role.id === 'qualified-service')!.wageCentsPerMinute;
    const priorEmployer = world.buildings['work-coast-0001']!;
    prepare(sim, { type: 'money.transfer', from: employer.accountId, to: priorEmployer.accountId, amountCents: cash - reserve, reason: 'One funded shift reserve in controlled fixture' },
      ...applicants.map(actor => ({ type: 'entity.move' as const, actorId: actor.id, to: employer.position, reason: 'Arrive for same-time applications' })));
    expect(employer.jobs).toBeGreaterThan(1);
    expect(world.accounts[employer.accountId]!.balanceCents).toBe(reserve);
    const fixture = sim.snapshot();
    const { businesses, settings } = fixture.world.economics!;
    const business = businesses[employer.id]!;
    // Set a controlled observed demand so two roles are productive but only one is funded.
    business.effectiveDemand = business.ovens * settings.machineBatchesPerHour * 8 * 2;
    const productiveSlots = Math.ceil(business.effectiveDemand * settings.workerMinutesPerBatch / (480 * 2));
    expect(productiveSlots).toBeGreaterThan(1);
    const save = serializeSave(fixture);
    for (const [first, second] of [[a, b], [b, a]]) {
      const branch = Simulation.fromSave(parseSave(save));
      try {
        const { world: candidate } = branch;
        const at = candidate.time, before = structuredClone(candidate.life!.jobs[second!]!);
        const beforeEmployees = [...candidate.buildings[priorEmployer.id]!.employees];
        const commits: number[] = [];
        branch.bus.on('world.changed', evt => { if (evt.commands.includes('job.assign')) commits.push(evt.at); });
        expect(branch.employment.apply(first!, employer.id, 'qualified-service', 'personal-goal', true).ok).toBe(true);
        const afterWinner = serializeSave(branch.snapshot());
        expect(branch.employment.apply(second!, employer.id, 'qualified-service', 'personal-goal', true)).toEqual({ ok: false, reason: 'No funded productive vacancy is currently needed.' });
        expect(candidate.life!.jobs[second!]).toEqual(before);
        expect(candidate.buildings[priorEmployer.id]!.employees).toEqual(beforeEmployees.filter(id => id !== first));
        expect(candidate.buildings[employer.id]!.employees).toEqual([first]);
        expect(candidate.life!.jobs[first!]).toMatchObject({ workplaceId: employer.id, roleId: 'qualified-service' });
        expect(candidate.citizens[first!]!.actionQueue!.intents.at(-1)).toMatchObject({ type: 'apply-job', state: 'completed', source: 'personal-goal' });
        expect(serializeSave(branch.snapshot())).toBe(afterWinner);
        expect(commits).toEqual([at]);
        assertWorldIntegrity(candidate);
        console.log(JSON.stringify({ gate: 'last-funded-vacancy', at, winner: first, loser: second, reserveCents: reserve,
          workplace: employer.id, productiveSlots, contractCommits: commits.length, rejectedAttemptUnchanged: true }));
      } finally { branch.dispose(); }
    }
  } finally { sim.dispose(); }
});

it('arbitrates the mentor’s deliberate posting consultation before giving advice', () => {
  const sim = create();
  let reopened: Simulation | undefined;
  try {
    const { world } = sim;
    const [learner, mentor] = Object.values(world.citizens).filter(actor => actor.position.regionId === 'coast');
    const workplace = world.buildings['work-forest-0001']!;
    expect(learner).toBeDefined();
    expect(mentor).toBeDefined();
    expect(sim.social!.knowsJob(mentor!.id, workplace.id)).toBe(false);
    expect(getActorSkillLevel(world, mentor!.id, 'service')).toBeGreaterThanOrEqual(2);
    prepare(sim, ...[learner!, mentor!].map(actor => ({ type: 'entity.move' as const, actorId: actor.id, to: workplace.position, reason: 'Two adults approach posting' })));
    expect(sim.autonomy!.assignGoal(learner!.id, 'career', { id: 'mentor-queue', targetId: workplace.id }).ok).toBe(true);
    const urgent = sim.actions!.request({ type: 'shelter', source: 'routine', actorId: mentor!.id, targetId: mentor!.homeId, priorityTier: 5, utilityScore: 0 });
    expect(urgent.outcome).toBe('created');
    const saved = sim.snapshot();
    reopened = Simulation.fromSave(saved);
    for (const branch of [sim, reopened]) {
      const effects: string[] = [];
      branch.bus.on('world.changed', evt => { if (evt.actorIds?.includes(mentor!.id)) effects.push(...evt.commands); });
      const actions = new AutonomyActions(branch, { society: branch.social!, objects: branch.objects, employment: branch.employment });
      const goal = structuredClone(branch.world.autonomy!.actors[learner!.id]!.goals['mentor-queue']!);
      expect(actions.execute(branch.world.citizens[learner!.id]!, goal).outcome).toBe('step-completed');
      expect(goal.plan[goal.step]?.kind).toBe('seek-advice');
      expect(actions.execute(branch.world.citizens[learner!.id]!, goal).outcome).toBe('meeting-blocked');
      expect(branch.social!.knowsJob(mentor!.id, workplace.id)).toBe(false);
      expect(effects).not.toContain('social.discover-job');
      expect(branch.actions!.cancelPending(mentor!.id, urgent.intentId!)).toBe(true);
      expect(actions.execute(branch.world.citizens[learner!.id]!, goal).outcome).toBe('step-completed');
      expect(branch.world.citizens[mentor!.id]!.actionQueue!.intents).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: 'inspect-job', source: 'social', state: 'completed', targetId: workplace.id }),
        expect.objectContaining({ type: 'meet', source: 'social', state: 'completed', targetId: learner!.id }),
      ]));
      expect(effects.filter(command => command === 'social.discover-job')).toHaveLength(1);
      expect(effects.filter(command => command === 'social.advice')).toHaveLength(1);
    }
    expect(serializeSave(sim.snapshot())).toBe(serializeSave(reopened.snapshot()));
  } finally { sim.dispose(); reopened?.dispose(); }
});

it('gives a vital intent and a pending planned conversation precedence over an autonomous encounter', () => {
  const sim = create();
  try {
    const { world } = sim;
    const [a, b] = Object.values(world.citizens);
    const home = world.buildings[a!.homeId]!;
    prepare(sim, ...[a!, b!].map(actor => ({ type: 'entity.move' as const, actorId: actor.id, to: home.position, reason: 'Eligible pair in same location' })));
    const vital = sim.actions!.request({ type: 'shelter', actorId: a!.id, targetId: home.id, source: 'routine', priorityTier: 5, utilityScore: 0 });
    expect(vital.outcome).toBe('created');
    const before = serializeSave(sim.snapshot());
    expect(sim.social!.encounter(a!.id, b!.id, 'conversation', undefined, true)).toMatchObject({ ok: false, reason: expect.stringContaining('queue') });
    expect(serializeSave(sim.snapshot())).toBe(before);
    expect(sim.actions!.cancelPending(a!.id, vital.intentId!)).toBe(true);
    const conversation = sim.actions!.request({ type: 'socialize', actorId: a!.id, targetId: b!.id, source: 'personal-goal', priorityTier: 3, utilityScore: 50 });
    expect(conversation.outcome).toBe('created');
    const planned = serializeSave(sim.snapshot());
    expect(sim.social!.encounter(a!.id, b!.id, 'conversation', undefined, true)).toMatchObject({ ok: false, reason: expect.stringContaining('queue') });
    expect(serializeSave(sim.snapshot())).toBe(planned);
    expect(sim.actions!.cancelPending(a!.id, conversation.intentId!)).toBe(true);
    const sequence = world.society!.nextEncounterSequence;
    expect(sim.social!.encounter(a!.id, b!.id, 'conversation', undefined, true).ok).toBe(true);
    const settled = serializeSave(sim.snapshot());
    expect(sim.social!.encounter(b!.id, a!.id, 'conversation', undefined, true).ok).toBe(false);
    expect(serializeSave(sim.snapshot())).toBe(settled);
    expect(world.society!.nextEncounterSequence).toBe(sequence + 1);
  } finally { sim.dispose(); }
});

it('interrupts a reserved player object after external movement and consumes owned food once', () => {
  const sim = create();
  let restored: Simulation | undefined;
  try {
    const { world } = sim, id = world.player.id, home = world.life!.profiles[id]!.homeId;
    const bed = Object.values(world.life!.objects).find(item => item.buildingId === home
      && world.life!.objectDefinitions[item.definitionId]?.actions.some(action => action.id === 'sleep'))!;
    const elsewhere = Object.values(world.regions).find(region => region.id !== bed.position.regionId)!;
    prepare(sim, { type: 'entity.move', actorId: id, to: bed.position, reason: 'Reach bed' },
      { type: 'goods.adjust', ownerId: id, goodId: 'bread', delta: 1 - (world.life!.inventories[id]?.bread ?? 0), reason: 'One owned serving' });
    const started = sim.objects.use(id, bed.id, 'sleep');
    expect(started.ok).toBe(true);
    expect(sim.economy.consume(id, 'bread').ok).toBe(false);
    restored = reload(sim);
    for (const branch of [sim, restored]) {
      prepare(branch, { type: 'entity.move', actorId: id, to: elsewhere.center, reason: 'External displacement from bed' });
      expect(branch.world.life!.activeActions[id]).toBeUndefined();
      expect(branch.world.player.actionQueue!.intents.at(-1)).toMatchObject({ type: 'use-object', state: 'cancelled' });
      expect(branch.cancelAction().ok).toBe(false);
      expect(branch.economy.consume(id, 'bread').ok).toBe(true);
      expect(branch.world.player.actionQueue!.intents.at(-1)).toMatchObject({ type: 'eat', state: 'completed', source: 'player' });
      const consumed = serializeSave(branch.snapshot());
      expect(branch.economy.consume(id, 'bread').ok).toBe(false);
      expect(serializeSave(branch.snapshot())).toBe(consumed);
      expect(branch.bus.errors).toEqual([]);
    }
    expect(serializeSave(sim.snapshot())).toBe(serializeSave(restored.snapshot()));
  } finally { sim.dispose(); restored?.dispose(); }
});
