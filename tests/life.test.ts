import { describe, expect, it } from 'vitest';
import { assertWorldIntegrity, parseSave, serializeSave, createSave, RandomStreams, WorldScheduler, personalityDefinition, type WorldCommand } from '@blackwater/core';
import { createSimulation, createWorld, Simulation, DEFAULT_CREATION_OPTIONS, creationCatalog, type CreationOptions } from '@blackwater/simulation';

const options = (scenarioId: string): Extract<CreationOptions, { mode: 'custom' }> => ({ ...DEFAULT_CREATION_OPTIONS, mode: 'custom', scenarioId, appearance: { ...DEFAULT_CREATION_OPTIONS.appearance } });
const command = (s: Simulation, commands: WorldCommand[]) => s.resolver.resolve([{ id: `test:${s.world.revision}`, source: 'test', priority: 100, commands }]);
const money = (s: Simulation) => Object.values(s.world.accounts).reduce((n, a) => n + a.balanceCents, 0);
function approach(s: Simulation, id: string) {
  const o = s.world.life!.objects[id]!;
  for (let attempt = 0; attempt < 5; attempt++) {
    const result = s.movePlayer(o.position);
    expect(result.ok, result.reason).toBe(true);
    if (Math.hypot(s.world.player.position.x - o.position.x, s.world.player.position.y - o.position.y) < 1) return;
  }
  throw new Error('Repeated interruptions prevented arrival.');
}

describe('scenario and challenge construction', () => {
  it.each(['homeless', 'newcomer', 'worker', 'heir'])('creates a coherent %s with data-defined funds and traits', scenario => {
    const s = createSimulation({ seed: 'starts', population: 100, creation: { ...options(scenario), extraTraitId: 'patient' } });
    const definition = creationCatalog.scenarios.find(d => d.id === scenario)!;
    const profile = s.world.life!.profiles.player!;
    expect(s.world.accounts[s.world.player.accountId]!.balanceCents).toBe(definition.balanceCents);
    expect(profile.traits.filter(t => t.source === 'creation')).toHaveLength(1);
    expect(profile.traits.filter(t => t.source === 'scenario').map(t => t.id).sort()).toEqual(definition.traits.filter(id => personalityDefinition(id)).sort());
    expect(!!profile.homeId).toBe(definition.housed);
    expect(!!s.world.life!.jobs.player).toBe(definition.employed);
    assertWorldIntegrity(s.world); s.dispose();
  });
  it('rejects minors, unsupported appearances, extra trait arrays and customization of challenge presets', () => {
    for (const creation of [
      { ...options('newcomer'), age: 17 }, { ...options('newcomer'), extraTraits: ['curious', 'patient'] },
      { ...options('homeless'), extraTraitId: 'resilient' },
      { ...options('newcomer'), appearance: { ...DEFAULT_CREATION_OPTIONS.appearance, hairStyle: 'invalid' } },
      { mode: 'challenge', challengeId: 'first-paycheck', name: 'Override' }, { mode: 'challenge', challengeId: 'magic-mastery' },
    ]) expect(() => createSimulation({ population: 10, creation: creation as CreationOptions })).toThrow();
  });
  it('persists creation and gameplay trait provenance with no second creation slot', () => {
    const s = createSimulation({ population: 10, creation: { ...options('heir'), name: 'Riley', extraTraitId: 'curious' } });
    expect(command(s, [{ type: 'trait.acquire', actorId: 'player', traitId: 'first-earner' }]).rejected).toEqual([]);
    const loaded = Simulation.fromSave(parseSave(serializeSave(s.snapshot())));
    expect(loaded.world.life!.profiles.player).toEqual(s.world.life!.profiles.player);
    expect(loaded.world.life!.profiles.player!.traits.filter(t => t.source === 'creation')).toHaveLength(1);
    expect(command(loaded, [{ type: 'trait.acquire', actorId: 'player', traitId: 'first-earner' }]).rejected).toHaveLength(1);
    loaded.dispose(); s.dispose();
  });
});

describe('timed usable objects and actual livelihood', () => {
  it('bootstraps original saves without resetting player money, identity, clock or RNG', () => {
    const rng = new RandomStreams('legacy-life'); const world = createWorld('legacy-life', 30, rng);
    world.player.name = 'Original character'; world.accounts[world.player.accountId]!.balanceCents = 123456;
    const original = structuredClone(world.player), rngState = rng.snapshot();
    const legacy = createSave(world, rng, new WorldScheduler(world.time));
    const restored = Simulation.fromSave(legacy);
    expect(restored.world.player).toEqual(original);
    expect(restored.rng.snapshot()).toEqual(rngState);
    expect(restored.world.accounts[original.accountId]!.balanceCents).toBe(123456);
    expect(restored.world.life!.profiles.player!.scenarioId).toBe('legacy');
    const next = Simulation.fromSave(restored.snapshot());
    expect(serializeSave(next.snapshot())).toBe(serializeSave(restored.snapshot()));
    restored.dispose(); next.dispose();
  });
  it('reserves food, refunds interrupted meals, and completes a real meal once', () => {
    const s = createSimulation({ seed: 'food-test', population: 30 });
    const id = 'object:public:fridge'; approach(s, id);
    const before = s.world.life!.inventories.player!.bread!;
    const hunger = s.world.player.needs.hunger;
    expect(s.objects.use('player', id, 'eat').ok).toBe(true);
    expect(s.world.life!.inventories.player!.bread).toBe(before - 1);
    expect(s.objects.use('player', id, 'eat').ok).toBe(false);
    expect(s.movePlayer({ x: 500, y: 560, regionId: 'coast' }).ok).toBe(false);
    s.advance(5, { interruptible: false });
    expect(s.cancelAction().ok).toBe(true);
    expect(s.world.life!.inventories.player!.bread).toBe(before);
    expect(s.world.player.needs.hunger).toBeGreaterThanOrEqual(hunger);
    expect(s.useObject(id, 'eat').ok).toBe(true);
    expect(s.world.life!.inventories.player!.bread).toBe(before - 1);
    expect(s.world.player.needs.hunger).toBeLessThan(hunger);
    expect(s.cancelAction().ok).toBe(false);
    assertWorldIntegrity(s.world); s.dispose();
  });
  it('save/load midway through rest has identical outcome and no duplicate completion', () => {
    const s = createSimulation({ seed: 'rest-resume', population: 30 });
    approach(s, 'object:public:bench');
    expect(s.objects.use('player', 'object:public:bench', 'rest').ok).toBe(true);
    s.advance(27, { interruptible: false });
    const text = serializeSave(s.snapshot());
    const resumed = Simulation.fromSave(parseSave(text));
    expect(serializeSave(resumed.snapshot())).toBe(text);
    s.advance(120, { interruptible: false }); resumed.advance(120, { interruptible: false });
    expect(serializeSave(resumed.snapshot())).toBe(serializeSave(s.snapshot()));
    expect(s.world.log.filter(l => l.type === 'object.action.completed' && l.entityIds.includes('player'))).toHaveLength(1);
    expect(s.world.life!.objects['object:public:bench']!.reservedBy).toBeUndefined();
    s.dispose(); resumed.dispose();
  });
  it('allows the resident to sleep, rejects strangers, and rejects distant object actions', () => {
    const s = createSimulation({ population: 30 });
    const ownBed = 'object:home-player:bed'; approach(s, ownBed);
    expect(s.objects.available('player', ownBed).some(a => a.id === 'sleep')).toBe(true);
    expect(s.objects.use('player', ownBed, 'sleep').ok).toBe(true);
    s.advance(30, { interruptible: false }); expect(s.cancelAction().ok).toBe(true);
    const other = Object.values(s.world.life!.objects).find(o => o.definitionId === 'bed' && o.buildingId !== 'home-player')!;
    approach(s, other.id);
    expect(s.objects.use('player', other.id, 'sleep').ok).toBe(false);
    expect(s.objects.use('player', ownBed, 'sleep').ok).toBe(false);
    s.dispose();
  });
  it('completes the first-paycheck challenge through work and purchase, conserving money', () => {
    const s = createSimulation({ seed: 'first-paycheck', population: 30, creation: { mode: 'challenge', challengeId: 'first-paycheck' } });
    const total = money(s);
    const workplace = s.world.life!.jobs.player!.workplaceId;
    const workstation = `object:${workplace}:workstation`;
    approach(s, workstation);
    s.advance(Math.max(0, 480 - s.world.time), { interruptible: false });
    const balance = s.world.accounts[s.world.player.accountId]!.balanceCents;
    const action = s.objects.use('player', workstation, 'work'); expect(action.ok, action.reason).toBe(true);
    s.advance(action.durationMinutes!, { interruptible: false });
    expect(s.world.accounts[s.world.player.accountId]!.balanceCents).toBe(balance + 1500);
    expect(s.buyGoods(workplace, 'bread', 1).ok).toBe(true);
    s.advance(0, { interruptible: false });
    expect(s.challenges.status().completed).toBe(true);
    expect(s.world.life!.development!.actors.player!.milestones.some(t => t.id === 'first-earner' && t.source === 'gameplay')).toBe(true);
    expect(money(s)).toBe(total);
    expect(s.world.life!.activeActions.player).toBeUndefined();
    expect(s.bus.errors).toEqual([]);
    assertWorldIntegrity(s.world); s.dispose();
  });
  it('retains unpaid recurring expenses without creating negative money', () => {
    const s = createSimulation({ population: 20 }); const total = money(s);
    command(s, [{ type: 'money.transfer', from: s.world.player.accountId, to: 'treasury', amountCents: 20000, reason: 'test depletion' }]);
    s.advance(1440 * 2, { interruptible: false });
    expect(s.world.accounts[s.world.player.accountId]!.balanceCents).toBe(0);
    expect(s.world.life!.expenses['rent:player']!.arrearsCents).toBe(3000);
    expect(money(s)).toBe(total); assertWorldIntegrity(s.world); s.dispose();
  });
  it('makes the homeless challenge achievable through hiring, work, eating and public rest', () => {
    const s = createSimulation({ seed: 'self-sufficient', population: 30, creation: { mode: 'challenge', challengeId: 'self-sufficient' } });
    const total = money(s);
    const workplace = Object.keys(s.world.life!.markets)[0]!;
    const workstation = `object:${workplace}:workstation`;
    approach(s, workstation);
    expect(s.applyForJob(workplace).ok).toBe(true);
    s.advance(Math.max(0, 480 - s.world.time), { interruptible: false });
    const work = s.objects.use('player', workstation, 'work'); expect(work.ok, work.reason).toBe(true);
    s.advance(work.durationMinutes!, { interruptible: false });
    for (const [id, affordance] of [['object:public:fridge', 'eat'], ['object:public:bench', 'rest']] as const) {
      approach(s, id); const action = s.objects.use('player', id, affordance); expect(action.ok, action.reason).toBe(true);
      s.advance(action.durationMinutes!, { interruptible: false });
    }
    s.advance(0, { interruptible: false });
    expect(s.challenges.status().completed).toBe(true);
    expect(s.world.life!.development!.actors.player!.milestones.some(t => t.id === 'self-reliant' && t.source === 'gameplay')).toBe(true);
    expect(money(s)).toBe(total); assertWorldIntegrity(s.world); s.dispose();
  });
  it('pays interrupted work once for actual elapsed minutes after saving mid-shift', () => {
    const s = createSimulation({ seed: 'partial-work', population: 30, creation: options('worker') });
    const id = `object:${s.world.life!.jobs.player!.workplaceId}:workstation`; approach(s, id);
    s.advance(Math.max(0, 480 - s.world.time), { interruptible: false });
    const balance = s.world.accounts[s.world.player.accountId]!.balanceCents;
    expect(s.objects.use('player', id, 'work').ok).toBe(true);
    s.advance(17, { interruptible: false });
    const restored = Simulation.fromSave(parseSave(serializeSave(s.snapshot())));
    for (const world of [s, restored]) {
      expect(world.quitJob().ok).toBe(false);
      expect(world.cancelAction().ok).toBe(true);
      expect(world.world.accounts[world.world.player.accountId]!.balanceCents).toBe(balance + 17 * 25);
      expect(world.cancelAction().ok).toBe(false);
      expect(world.quitJob().ok).toBe(true);
      world.advance(100, { interruptible: false });
      expect(world.world.accounts[world.world.player.accountId]!.balanceCents).toBe(balance + 17 * 25);
    }
    expect(serializeSave(s.snapshot())).toBe(serializeSave(restored.snapshot()));
    s.dispose(); restored.dispose();
  });
  it('returns prepared food and releases reservations when an NPC dies mid-meal', () => {
    const s = createSimulation({ population: 30 });
    const npc = Object.values(s.world.citizens)[0]!;
    const table = s.world.life!.objects['object:public:fridge']!;
    command(s, [{ type: 'entity.move', actorId: npc.id, to: table.position, reason: 'test visit' }]);
    const bread = s.world.life!.inventories[npc.id]!.bread!;
    expect(s.objects.use(npc.id, table.id, 'eat').ok).toBe(true);
    expect(s.world.life!.inventories[npc.id]!.bread).toBe(bread - 1);
    expect(command(s, [{ type: 'citizen.die', citizenId: npc.id, cause: 'test', pendingConsequences: ['inheritance'] }]).rejected).toEqual([]);
    expect(s.world.life!.inventories[npc.id]!.bread).toBe(bread);
    expect(s.world.life!.objects[table.id]!.reservedBy).toBeUndefined();
    expect(s.world.life!.activeActions[npc.id]).toBeUndefined();
    s.advance(60, { interruptible: false });
    assertWorldIntegrity(s.world); expect(s.bus.errors).toEqual([]); s.dispose();
  });
  it('same-day reading trains study without instantly acquiring personality or losing progress to log compaction', () => {
    const s = createSimulation({ seed: 'reading', population: 20 });
    const id = 'object:public:bookshelf'; approach(s, id);
    for (let i = 0; i < 3; i++) {
      if (i === 2) command(s, Array.from({ length: 1100 }, (): WorldCommand => ({ type: 'log.add', entry: { type: 'observation', message: 'Ordinary observation', entityIds: [], important: false } })));
      const start = s.objects.use('player', id, 'read'); expect(start.ok, start.reason).toBe(true);
      s.advance(start.durationMinutes!, { interruptible: false });
    }
    expect(s.world.life!.profiles.player!.traits.some(t => t.id === 'curious')).toBe(false);
    expect(s.development.skill('player', 'study').level).toBe(2);
    expect(s.world.life!.profiles.player!.traits.filter(t => t.source === 'creation')).toHaveLength(0);
    expect(s.world.life!.actionCounts?.player?.read).toBe(3);
    s.dispose();
  });
});
