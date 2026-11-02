import { normalizedSaveDigest } from '../tools/benchmark/canonical-save';
import { describe,it,expect } from 'vitest';
import { CheckpointStore,ColdHistoryStore,JournalStore,MemoryCheckpointStorage,serializeSave,assertWorldIntegrity } from '@blackwater/core';
import { createSimulation,Simulation } from '@blackwater/simulation';
import { nodeSha256 } from '../tools/storage/node';

describe('durable batches with external cold history and adult admissions',()=>{
  it('refuses asynchronous capture inside an event transaction before its boundary completes',async()=>{
    const simulation=createSimulation({population:3,workload:'phase05'}),journal=new JournalStore(new CheckpointStore(new MemoryCheckpointStorage(),nodeSha256),nodeSha256);
    let pending:ReturnType<Simulation['initializeJournal']>|undefined;
    simulation.bus.on('world.changed',event=>{if(event.source==='boundary-test')pending=simulation.initializeJournal(journal,'invalid');});
    expect(simulation.resolver.resolve([{id:'boundary-test',source:'boundary-test',priority:1,commands:[{type:'flag.set',flag:'boundary',value:true}]}]).rejected).toEqual([]);
    await expect(pending).rejects.toThrow(/boundary/);expect(await journal.inspect('invalid')).toBeUndefined();
    expect(simulation.bus.errors).toEqual([]);await simulation.initializeJournal(journal,'valid');expect(await journal.inspect('valid')).toBeDefined();simulation.dispose();
  });
  it('keeps the complete future identical across eviction, journal replay, consolidation and portable export',async()=>{
    const live=createSimulation({seed:'completion-combined',population:40,workload:'phase05'});
    const control=Simulation.fromSave(live.snapshot());
    const journal=new JournalStore(new CheckpointStore(new MemoryCheckpointStorage(),nodeSha256),nodeSha256,{checkpointEvery:3});
    await live.initializeJournal(journal,'city');
    await live.useHistoryStore(new ColdHistoryStore(new MemoryCheckpointStorage(),nodeSha256,{pageEntries:16,cacheBytes:4096}));
    live.advance(1440,{interruptible:false});control.advance(1440,{interruptible:false});
    const before=live.world.transactions.length;
    const archived=await live.archiveHistory({keepRecent:2});
    expect(archived.archivedTransactions).toBeGreaterThan(0);expect(live.world.transactions.length).toBeLessThan(before);
    expect(()=>live.snapshot()).toThrow(/snapshotAsync/);
    expect(serializeSave(await live.snapshotAsync())).toBe(serializeSave(control.snapshot()));
    const first=await live.commitJournal(journal,'city','day-one');
    expect((await live.commitJournal(journal,'city','day-one')).duplicate).toBe(true);
    expect((await journal.inspect('city'))!.sequence).toBe(first.sequence);
    const restored=(await Simulation.fromJournal(journal,'city'))!;
    expect(restored.history).toBeDefined();
    restored.advance(720,{interruptible:false});control.advance(720,{interruptible:false});live.dispose();
    expect(serializeSave(await restored.snapshotAsync())).toBe(serializeSave(control.snapshot()));
    await restored.archiveHistory({keepRecent:1});await restored.commitJournal(journal,'city','next-half-day');
    await journal.consolidate('city');
    const checkpoint=new CheckpointStore(new MemoryCheckpointStorage(),nodeSha256);
    await restored.checkpoint(checkpoint,'thin',{compact:true});
    const loaded=(await Simulation.fromCheckpoint(checkpoint,'thin'))!;
    loaded.advance(1440,{interruptible:false});control.advance(1440,{interruptible:false});
    expect(normalizedSaveDigest(await loaded.snapshotAsync()).sha256).toBe(normalizedSaveDigest(control.snapshot()).sha256);
    assertWorldIntegrity(loaded.world);expect(loaded.bus.errors).toEqual([]);
    const page=await loaded.history!.page({limit:10});expect(page.total).toBe(control.world.transactions.length);expect(page.transactions).toEqual(control.world.transactions.slice(0,10));
    restored.dispose();loaded.dispose();control.dispose();
  });
});
