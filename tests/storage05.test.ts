import { describe, it, expect } from 'vitest';
import { mkdtemp, rm, readFile, writeFile, mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CheckpointStore, MemoryCheckpointStorage, CheckpointConflict, CheckpointCorruption, StorageBudgetExceeded, jsonChunks, writeJsonStream, type CheckpointStorage, type SegmentTree, type SegmentReference } from '../packages/core/src/storage';
import { NodeCheckpointStorage, nodeSha256, writeSaveFile } from '../tools/storage/node';
import { parseSave, serializeSave } from '@blackwater/core';
import { createSimulation, Simulation } from '@blackwater/simulation';

function references(tree: SegmentTree): SegmentReference[] {
  if (tree.kind==='leaf') return [tree.ref]; if(tree.kind==='string')return tree.parts;
  return tree.parts.flatMap(p=>p.kind==='page'?[p.ref]:references(p.node));
}
describe('bounded streaming and transactional segmented checkpoints', () => {
  it('persists the live engine through a guarded checkpoint and restores owned records without exposing a mutable view', async()=>{
    const s=createSimulation({population:8,workload:'phase05'}),store=new CheckpointStore(new MemoryCheckpointStorage(),nodeSha256,{maxSegmentBytes:4096});
    const pending=s.checkpoint(store,'main');expect(()=>s.advance(1)).toThrow('checkpoint');expect(()=>s.resolver.resolve([])).toThrow('checkpoint');
    await pending;const restored=(await Simulation.fromCheckpoint(store,'main'))!;
    s.advance(100,{interruptible:false});restored.advance(100,{interruptible:false});expect(serializeSave(restored.snapshot())).toBe(serializeSave(s.snapshot()));s.dispose();restored.dispose();
  });
  it('streams exact native JSON with bounded independently owned buffers and awaited backpressure', async () => {
    const value={utf8:'🌊ação\n\u0000'.repeat(1000),numbers:[0,-0,1e20],sparse:[undefined,null],nested:{omit:undefined}};
    const chunks=[...jsonChunks(value,{chunkBytes:17})]; expect(chunks.every(c=>c.length<=17)).toBe(true);
    expect(Buffer.concat(chunks).toString()).toBe(JSON.stringify(value));
    let inflight=0, maximum=0;const writes:Uint8Array[]=[];
    await writeJsonStream(value,{async write(c){inflight++;maximum=Math.max(maximum,inflight);await Promise.resolve();writes.push(c);inflight--;}},{chunkBytes:257});
    expect(maximum).toBe(1);expect(Buffer.concat(writes).toString()).toBe(JSON.stringify(value));
    chunks[0]![0]=0;expect(chunks[1]![0]).not.toBe(0);
    expect(()=>[...jsonChunks({n:NaN})]).toThrow(); const cycle:unknown[]=[];cycle.push(cycle);expect(()=>[...jsonChunks(cycle)]).toThrow('Cyclic');
  });
  it('round-trips all runtime data and reuses unchanged immutable pages without changing the source', async () => {
    const s=createSimulation({population:12,workload:'phase05',seed:'segmented-roundtrip'});s.advance(90,{interruptible:false});
    const input=s.snapshot(), before=serializeSave(input), storage=new MemoryCheckpointStorage(), store=new CheckpointStore(storage,nodeSha256,{maxSegmentBytes:4096,segmentEntries:8,cacheBytes:8192});
    const first=await store.save('main',input), second=await store.save('main',input);
    expect(second.writtenSegments).toBe(0);expect(second.reusedSegments).toBeGreaterThan(0);expect(serializeSave(input)).toBe(before);
    const loaded=await store.load('main');expect(serializeSave(loaded!)).toBe(before);expect(store.cacheBytes).toBeLessThanOrEqual(8192);
    const copy=Simulation.fromSave(loaded!);s.advance(180,{interruptible:false});copy.advance(180,{interruptible:false});expect(serializeSave(copy.snapshot())).toBe(serializeSave(s.snapshot()));
    expect(serializeSave((await store.load('main',first.commitId))!)).toBe(before);
    store.clearCache();expect(store.cacheBytes).toBe(0);s.dispose();copy.dispose();
  });
  it.each(['before-write','during-segments','before-manifest','before-activation','after-activation'] as const)('recovers a consistent committed epoch after failure %s', async point=>{
    const s=createSimulation({population:5,workload:'phase05'}), memory=new MemoryCheckpointStorage(), originalStore=new CheckpointStore(memory,nodeSha256,{maxSegmentBytes:2048});
    const previous=s.snapshot(), old=await originalStore.save('main',previous);s.advance(45,{interruptible:false});const next=s.snapshot();let puts=0;
    const failed:CheckpointStorage={read:(...a)=>memory.read(...a),active:(...a)=>memory.active(...a),async put(key,bytes){puts++;if(point==='before-write'||point==='during-segments'&&puts===3||point==='before-manifest'&&key.startsWith('manifests/'))throw Error('simulated interruption');return memory.put(key,bytes);},async commit(slot,expected,id){if(point==='before-activation')throw Error('simulated interruption');const ok=await memory.commit(slot,expected,id);if(point==='after-activation')throw Error('simulated interruption');return ok;}};
    await expect(new CheckpointStore(failed,nodeSha256,{maxSegmentBytes:2048}).save('main',next)).rejects.toThrow('simulated');
    const recovered=await new CheckpointStore(memory,nodeSha256,{maxSegmentBytes:2048}).load('main');
    expect(serializeSave(recovered!)).toBe(serializeSave(point==='after-activation'?next:previous));
    expect(serializeSave((await originalStore.load('main',old.commitId))!)).toBe(serializeSave(previous));s.dispose();
  });
  it('rejects stale activation, detects changed source epochs and refuses corrupt segments', async()=>{
    const s=createSimulation({population:3,workload:'phase05'}), memory=new MemoryCheckpointStorage(), store=new CheckpointStore(memory,nodeSha256,{maxSegmentBytes:2048});
    const initial=await store.save('main',s.snapshot());
    await expect(store.save('main',s.snapshot(),{expectedCommit:null})).rejects.toBeInstanceOf(CheckpointConflict);
    const manifest=await store.manifest(initial.commitId), target=references(manifest.root)[0]!;
    const corrupt:CheckpointStorage={active:(...a)=>memory.active(...a),put:(...a)=>memory.put(...a),commit:(...a)=>memory.commit(...a),async read(key,max){const bytes=await memory.read(key,max);if(key===`blobs/${target.hash}`&&bytes)bytes[0]=bytes[0]!^1;return bytes;}};
    await expect(new CheckpointStore(corrupt,nodeSha256,{maxSegmentBytes:2048}).load('main')).rejects.toBeInstanceOf(CheckpointCorruption);
    const view={formatVersion:1 as const,world:s.world,rng:s.rng.snapshot(),scheduler:s.scheduler.snapshot()};let changed=false;
    const drifting:CheckpointStorage={active:(...a)=>memory.active(...a),read:(...a)=>memory.read(...a),commit:(...a)=>memory.commit(...a),async put(k,b){const result=await memory.put(k,b);if(!changed){changed=true;s.advance(1,{interruptible:false});}return result;}};
    await expect(new CheckpointStore(drifting,nodeSha256,{maxSegmentBytes:2048}).save('main',view)).rejects.toBeInstanceOf(CheckpointConflict);expect(await memory.active('main')).toBe(initial.commitId);s.dispose();
  });
  it('writes real filesystem checkpoints and atomic legacy streaming files with abort recovery', async()=>{
    const dir=await mkdtemp(join(tmpdir(),'blackwater-checkpoint-')),s=createSimulation({population:6,workload:'phase05'});
    try {
      const store=new CheckpointStore(new NodeCheckpointStorage(dir),nodeSha256,{maxSegmentBytes:4096}), snapshot=s.snapshot();
      await store.save('main',snapshot);expect(serializeSave((await store.load('main'))!)).toBe(serializeSave(snapshot));
      const file=join(dir,'legacy.json');await writeSaveFile(file,snapshot,{chunkBytes:1024});const before=await readFile(file,'utf8');expect(serializeSave(parseSave(before))).toBe(serializeSave(snapshot));
      const abort=new AbortController();abort.abort(Error('requested abort'));s.advance(1,{interruptible:false});await expect(writeSaveFile(file,s.snapshot(),{signal:abort.signal})).rejects.toThrow('abort');expect(await readFile(file,'utf8')).toBe(before);
    } finally {s.dispose();await rm(dir,{recursive:true,force:true});}
  });

  it('keeps native JSON escaping across surrogate boundaries and does not read ahead through pending writes', async () => {
    const unicode = 'x'.repeat(1023) + '\ud83c\udf0a' + '\ud800' + '\udfff' + '"\\\b\f\r\t\n\u0000';
    for (const chunkBytes of [1, 2, 17, 1024]) expect(Buffer.concat([...jsonChunks({ unicode }, { chunkBytes })]).toString()).toBe(JSON.stringify({ unicode }));
    let readAhead = false, release: (() => void) | undefined, writes = 0, closes = 0;
    const data = { first: 'x'.repeat(80), get later() { readAhead = true; return 'last'; } };
    const pending = writeJsonStream(data, {
      async write() { if (++writes === 1) await new Promise<void>(resolve => { release = resolve; }); },
      close() { closes++; },
    }, { chunkBytes: 16 });
    expect(writes).toBe(1); expect(readAhead).toBe(false); release!(); await pending;
    expect(readAhead).toBe(true); expect(closes).toBe(1);
    let aborted = 0;
    await expect(writeJsonStream(data, { write() { throw Error('sink failed'); }, abort() { aborted++; } })).rejects.toThrow('sink failed');
    expect(aborted).toBe(1);
  });

  it('segments oversized strings, preserves numeric-key order and bounds inspection caches', async () => {
    const s = createSimulation({ population: 4, workload: 'phase05', seed: 'large-string-page' }), snapshot = s.snapshot();
    snapshot.world.log.push({ id: 'diagnostic-large-text', at: snapshot.world.time, type: 'diagnostic', message: ('🌊\ud800\n').repeat(4000), entityIds: [], important: true });
    snapshot.world.narrative.cooldowns['10'] = snapshot.world.time; snapshot.world.narrative.cooldowns['2'] = snapshot.world.time;
    const memory = new MemoryCheckpointStorage(), store = new CheckpointStore(memory, nodeSha256, { maxSegmentBytes: 2048, segmentEntries: 3, cacheBytes: 4096 });
    const saved = await store.save('main', snapshot), loaded = await store.load('main');
    expect(serializeSave(loaded!)).toBe(serializeSave(snapshot));
    const refs = references((await store.manifest(saved.commitId)).root);
    for (const ref of refs) { expect(ref.bytes).toBeLessThanOrEqual(2048); await store.readSegment(ref); expect(store.cacheBytes).toBeLessThanOrEqual(4096); }
    const recordRef = refs.find(ref => ref.bytes > 100)!;
    const inspection = await store.readSegment(recordRef);
    if (inspection && typeof inspection === 'object') Object.defineProperty(inspection, 'mutatedInspection', { value: true, enumerable: true });
    expect(await store.readSegment(recordRef)).not.toHaveProperty('mutatedInspection');
    store.clearCache(); expect(store.cacheBytes).toBe(0); s.dispose();
  });

  it('admits only one competing activation and fails controlled when manifest budget is insufficient', async () => {
    const s = createSimulation({ population: 8, workload: 'phase05' }), memory = new MemoryCheckpointStorage();
    const firstStore = new CheckpointStore(memory, nodeSha256, { maxSegmentBytes: 2048 }), secondStore = new CheckpointStore(memory, nodeSha256, { maxSegmentBytes: 2048 });
    const original = await firstStore.save('main', s.snapshot()); s.advance(10, { interruptible: false });
    const snapshot = s.snapshot(), expectedCommit = original.commitId;
    const attempts = await Promise.allSettled([firstStore.save('main', snapshot, { expectedCommit }), secondStore.save('main', snapshot, { expectedCommit })]);
    expect(attempts.filter(a => a.status === 'fulfilled')).toHaveLength(1);
    const failure = attempts.find(a => a.status === 'rejected') as PromiseRejectedResult; expect(failure.reason).toBeInstanceOf(CheckpointConflict);
    expect(serializeSave((await firstStore.load('main'))!)).toBe(serializeSave(snapshot));
    const committed = await memory.active('main');
    await expect(new CheckpointStore(memory, nodeSha256, { maxSegmentBytes: 1024, maxManifestBytes: 1024, segmentEntries: 1 }).save('main', snapshot)).rejects.toBeInstanceOf(StorageBudgetExceeded);
    expect(await memory.active('main')).toBe(committed);
    expect(serializeSave((await firstStore.load('main'))!)).toBe(serializeSave(snapshot)); s.dispose();
  });

  it('recovers a dead filesystem writer lock without allowing two stale-lock recoverers to commit', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'blackwater-stale-checkpoint-')), s = createSimulation({ population: 3, workload: 'phase05' });
    try {
      const one = new CheckpointStore(new NodeCheckpointStorage(directory), nodeSha256, { maxSegmentBytes: 2048 });
      const two = new CheckpointStore(new NodeCheckpointStorage(directory), nodeSha256, { maxSegmentBytes: 2048 });
      const previous = await one.save('main', s.snapshot());
      await mkdir(join(directory, 'slots'), { recursive: true });
      execFileSync(process.execPath, ['-e', 'require("node:fs").writeFileSync(process.argv[1], String(process.pid))', join(directory, 'slots', 'main.lock')]);
      s.advance(5, { interruptible: false }); const snapshot = s.snapshot();
      const attempts = await Promise.allSettled([one.save('main', snapshot, { expectedCommit: previous.commitId }), two.save('main', snapshot, { expectedCommit: previous.commitId })]);
      expect(attempts.filter(a => a.status === 'fulfilled')).toHaveLength(1);
      expect(serializeSave((await one.load('main'))!)).toBe(serializeSave(snapshot));
      await writeFile(join(directory, 'slots', 'main.active'), 'corrupt-pointer');
      await expect(one.load('main')).rejects.toThrow('pointer');
      expect(serializeSave((await one.load('main', previous.commitId))!)).toBe(serializeSave((await two.load('main', previous.commitId))!));
    } finally { s.dispose(); await rm(directory, { recursive: true, force: true }); }
  });

  it.each(['phase03', 'phase04'] as const)('preserves a legacy %s workload and supports a detached explicit upgrade', async workload => {
    const simulation = createSimulation({ population: 5, seed: `legacy-storage-${workload}`, workload });
    simulation.advance(30, { interruptible: false });
    const snapshot = simulation.snapshot(), original = serializeSave(snapshot), store = new CheckpointStore(new MemoryCheckpointStorage(), nodeSha256, { maxSegmentBytes: 2048 });
    await store.save('legacy', snapshot);
    const restored = (await Simulation.fromCheckpoint(store, 'legacy'))!;
    expect(serializeSave(restored.snapshot())).toBe(original);
    const upgraded = (await Simulation.fromCheckpoint(store, 'legacy', { workload: 'phase05' }))!;
    expect(upgraded.world.simulationConfig?.workload).toBe('phase05'); expect(upgraded.world.economics).toBeDefined();
    expect(serializeSave(snapshot)).toBe(original);
    expect(serializeSave((await store.load('legacy'))!)).toBe(original);
    expect(upgraded.world.citizens).toEqual(restored.world.citizens);
    simulation.dispose(); restored.dispose(); upgraded.dispose();
  });
});
