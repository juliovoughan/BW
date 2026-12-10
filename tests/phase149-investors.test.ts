import { describe, expect, it } from 'vitest';
import { assertWorldIntegrity, isInTransit, openingCapitalRequirement, type WorldCommand } from '@blackwater/core';
import { Simulation } from '@blackwater/simulation';

const first = 'npc-00001';
const second = 'npc-00002';
const premisesId = 'vacant-premises';

const routes = [
  { name: 'R8 property.review', task: 'property:review', kind: 'property.review' },
  { name: 'R10 economic.entry', task: 'economic:entry', kind: 'economic.entry' },
] as const;

const seed = 'phase149-investors';
function scenario(route: typeof routes[number], workload: 'phase05' | 'phase13' = 'phase13', funded = true) {
  const source = Simulation.create({ seed, workload, population: 8, recovery: false });
  const save = source.snapshot();
  source.dispose();

  const { world } = save;
  for (const citizen of Object.values(world.citizens)) {
    const account = world.accounts[citizen.accountId]!;
    const balance = !funded ? 1_000 : citizen.id === first ? 250_000 : citizen.id === second ? 200_000 : 1_000;
    world.accounts.treasury!.balanceCents += account.balanceCents - balance;
    account.balanceCents = balance;
  }
  if (route.kind === 'property.review') world.property!.nextReviewAt = world.time;
  if (route.kind === 'economic.entry') {
    const business = world.economics!.businesses['work-coast-0001']!;
    const existing = world.buildings[business.id]!;
    world.accounts['vacant-account'] = { id: 'vacant-account', ownerId: premisesId, balanceCents: 0 };
    world.buildings[premisesId] = { ...existing, id: premisesId, name: 'Vacant scenario premises',
      kind: 'workplace', accountId: 'vacant-account', employees: [] };
    delete world.buildings[premisesId]!.ownerId;
    world.life!.inventories[premisesId] = {};
  }
  const sim = Simulation.fromSave(save);
  try {
    for (const id of [first, second]) {
      if (sim.world.life!.jobs[id]) expect(sim.employment.quit(id).ok).toBe(true);
    }
    if (route.kind === 'economic.entry') sim.world.economics!.businesses['work-coast-0001']!.unmetDemand = 100;
    // Keep the installed callback, but isolate it from unrelated daily work.
    // Journeys and actions admitted below schedule their real tasks normally.
    for (const task of sim.scheduler.pending) if (task.id !== route.task) sim.scheduler.cancel(task.id);
    expect(sim.scheduler.getTask(route.task)?.kind).toBe(route.kind);
    expect(sim.scheduler.reschedule(route.task, world.time + 120)).toBe(true);
    return sim;
  } catch (error) {
    sim.dispose();
    throw error;
  }
}

function prepare(sim: Simulation, ...commands: WorldCommand[]) {
  expect(sim.resolver.resolve([{ id: `fixture:${sim.world.revision}`, source: 'fixture', priority: 80, commands }]).rejected).toEqual([]);
}

function travel(sim: Simulation, actorId: string) {
  const origin = sim.world.citizens[actorId]!.position;
  const result = sim.mobility!.travel(actorId, { ...origin, x: origin.x + 180 });
  expect(result.ok, result.reason).toBe(true);
  expect(isInTransit(sim.world, actorId)).toBe(true);
  expect(sim.scheduler.getTask(`mobility:person:${actorId}`)?.kind).toBe('mobility.person');
  expect(sim.world.citizens[actorId]!.position.regionId).toBe('coast');
}

function admit(sim: Simulation, how: 'pending' | 'object' | 'routine') {
  const { world } = sim;
  const object = world.life!.objects['object:public:bench']!;
  const home = world.buildings[world.citizens[first]!.homeId]!;
  prepare(sim, { type: 'entity.move', actorId: first, to: how === 'routine' ? home.position : object.position, reason: 'At the action target' });
  const intent = sim.actions!.request({
    actorId: first, source: 'personal-goal', priorityTier: 4, utilityScore: 100,
    ...(how === 'routine' ? { type: 'rest', targetId: home.id } : {
      type: 'use-object', targetId: object.id, affordanceId: 'rest',
      ...(how === 'pending' ? { earliestStart: world.time + 60 } : {}),
    }),
  });
  expect(intent.outcome).toBe('created');
  const state = () => sim.actions!.inspect(first)?.intents.find(row => row.id === intent.intentId)?.state;
  expect(state()).toBe('planned');
  if (how === 'pending') {
    expect(world.life!.activeActions[first]).toBeUndefined();
    return;
  }
  for (let i = 0; state() === 'planned' && i < 10; i++) sim.advance(1, { interruptible: false });
  expect(state()).toBe('active');
  if (how === 'object') {
    expect(world.life!.activeActions[first]).toMatchObject({ objectId: object.id });
    expect(world.life!.objects[object.id]!.reservedBy).toBe(first);
  } else {
    expect(world.life!.activeActions[first]).toBeUndefined();
    expect(world.citizens[first]!.activity).toMatchObject({ kind: 'sleeping' });
  }
}

type Availability = 'free' | 'pending' | 'travel' | 'object' | 'routine' | 'unfunded';

for (const route of routes) describe(route.name, () => {
  const cases: [string, Availability, boolean, string | undefined][] = [
    ['first is free', 'free', true, first],
    ['first has only a pending intent', 'pending', true, first],
    ['first is travelling', 'travel', true, second],
    ['first has a reserved object action', 'object', true, second],
    ['first is executing a routine intent', 'routine', true, second],
    ['both are unavailable', 'object', false, route.kind === 'property.review' ? 'world' : undefined],
    ['neither resident can finance', 'unfunded', true, route.kind === 'property.review' ? 'world' : undefined],
  ];
  it.each(cases)('%s', (_name, availability, alternative, expected) => {
    const sim = scenario(route, 'phase13', availability !== 'unfunded');
    const { world } = sim;
    try {
      if (availability === 'travel') travel(sim, first);
      else if (availability !== 'free' && availability !== 'unfunded') admit(sim, availability);
      if (!alternative) travel(sim, second);

      const accounts = [first, second].map(id => world.citizens[id]!.accountId);
      const before = accounts.map(id => world.accounts[id]!.balanceCents);
      const transactionCount = world.transactions.length;
      const cost = route.kind === 'property.review' ? world.property!.plots['plot:coast:0']!.priceCents : openingCapitalRequirement(world, premisesId);
      const at = world.time;
      expect(sim.scheduler.reschedule(route.task, at)).toBe(true);
      expect(sim.advance(0, { interruptible: false }).executed).toBeGreaterThan(0);
      expect(sim.scheduler.getTask(route.task)?.dueAt).toBeGreaterThan(at);
      expect(sim.bus.errors).toEqual([]);
      assertWorldIntegrity(world);

      const housing = Object.values(world.property!.projects);
      const business = world.economics!.businesses[premisesId];
      const selected = route.kind === 'property.review' ? housing[0]?.investorId : business?.ownerId;
      expect({
        selected,
        debits: accounts.map((id, i) => before[i]! - world.accounts[id]!.balanceCents),
        transfers: world.transactions.slice(transactionCount).filter(t => accounts.includes(t.from)).map(t => ({ from: t.from, amountCents: t.amountCents })),
      }).toEqual({
        selected: expected,
        debits: [first, second].map(id => id === expected ? cost : 0),
        transfers: [first, second].flatMap((id, i) => id === expected ? [{ from: accounts[i], amountCents: cost }] : []),
      });
      if (route.kind === 'property.review') {
        expect(housing).toHaveLength(1);
        expect(housing[0]).toMatchObject({ kind: 'housing', plotId: 'plot:coast:0', startedAt: at });
        if (expected === 'world') expect(housing[0]!.investorAccountId).toBe('treasury');
      } else {
        expect(world.economics!.stats.openings).toBe(expected ? 1 : 0);
        expect(world.accounts['vacant-account']!.balanceCents).toBe(expected ? cost : 0);
      }
    } finally {
      sim.dispose();
    }
  });
});

describe('R10 phase05 legacy investor availability', () => {
  const cases = [
    ['free', first],
    ['walking', second],
    ['elapsed walk', first],
    ['reserved object without a queue', second],
  ] as const;
  it.each(cases)('%s', (state, expected) => {
    const route = routes[1];
    const sim = scenario(route, 'phase05');
    const { world } = sim;
    const actor = () => world.citizens[first]!;
    try {
      expect(world.mobility).toBeUndefined();
      expect(sim.actions).toBeUndefined();
      if (state === 'walking' || state === 'elapsed walk') {
        const target = world.buildings['work-coast-0001']!;
        prepare(sim, { type: 'entity.move', actorId: first, to: { ...target.position, x: target.position.x + 240 }, reason: 'Start away from the workplace' });
        const goal = sim.autonomy!.assignGoal(first, 'learn-service', { targetId: target.id });
        expect(goal.ok, goal.reason).toBe(true);
        sim.advance(0, { interruptible: false });
        expect(sim.autonomy!.inspect(first)?.lastDecision?.outcome).toBe('travel-started');
        expect(actor().activity.kind).toBe('walking');
        expect(actor().activity.until).toBeGreaterThan(world.time);
        if (state === 'elapsed walk') sim.advance(actor().activity.until - world.time, { interruptible: false });
        expect(actor().activity.kind).toBe('walking');
        expect(actor().activity.until > world.time).toBe(state === 'walking');
      } else if (state === 'reserved object without a queue') {
        const bench = world.life!.objects['object:public:bench']!;
        prepare(sim, { type: 'entity.move', actorId: first, to: bench.position, reason: 'At the bench' });
        const action = sim.objects.use(first, bench.id, 'rest');
        expect(action.ok, action.reason).toBe(true);
        expect(world.life!.activeActions[first]?.id).toBe(action.actionId);
        expect(world.life!.objects[bench.id]!.reservedBy).toBe(first);
        expect(actor().activity.kind).toBe('idle');
      }
      expect(actor().actionQueue).toBeUndefined();
      if (state !== 'reserved object without a queue') expect(world.life!.activeActions[first]).toBeUndefined();

      const investors = [first, second].map(id => world.citizens[id]!);
      const cost = openingCapitalRequirement(world, premisesId);
      const before = investors.map(c => ({
        id: c.id, activity: c.activity.kind, until: c.activity.until,
        objectAction: world.life!.activeActions[c.id]?.kind ?? null,
        activeIntent: c.actionQueue?.intents.some(i => i.state === 'active') ?? false,
        balance: world.accounts[c.accountId]!.balanceCents,
      }));
      for (const c of investors) {
        expect(c.position.regionId).toBe('coast');
        expect(world.life!.jobs[c.id]).toBeUndefined();
      }
      expect(before[0]!.balance).toBeGreaterThan(before[1]!.balance);
      expect(before[1]!.balance).toBeGreaterThan(cost);
      const count = world.transactions.length;
      const at = world.time;
      expect(sim.scheduler.reschedule(route.task, at)).toBe(true);
      sim.advance(0, { interruptible: false });
      expect(sim.scheduler.getTask(route.task)?.dueAt).toBeGreaterThan(at);
      expect(sim.bus.errors).toEqual([]);
      assertWorldIntegrity(world);
      const selected = world.economics!.businesses[premisesId]?.ownerId;
      const after = investors.map(c => world.accounts[c.accountId]!.balanceCents);
      const payments = world.transactions.slice(count).filter(t => t.to === 'vacant-account')
        .map(t => ({ from: t.from, cents: t.amountCents }));
      if (process.env.BW_INVESTOR_RECEIPT === '1') {
        console.log(JSON.stringify({ state, workload: world.simulationConfig!.workload, config: world.simulationConfig!.version,
          seed, at, mobility: !!world.mobility, before, selected, after, payments }));
      }
      expect({ selected, after, payments }).toEqual({
        selected: expected, after: before.map(c => c.balance - (c.id === expected ? cost : 0)),
        payments: [{ from: world.citizens[expected]!.accountId, cents: cost }],
      });
    } finally {
      sim.dispose();
    }
  });
});
