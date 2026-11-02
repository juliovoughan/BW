import { describe, it, expect, vi } from 'vitest';
import { CheckpointStore } from '../packages/core/src/storage/checkpoint';
import { MemoryCheckpointStorage } from '../packages/core/src/storage/memory';
import { nodeSha256 } from '../tools/storage/node';
import { createSimulation } from '@blackwater/simulation';
import type { SegmentTree, SegmentReference } from '../packages/core/src/storage/types';
import { encodeJsonBounded, jsonByteLengthBounded, jsonChunks, StorageBudgetExceeded } from '../packages/core/src/storage/stream';

describe('bounded native JSON encoding and allocation-free token UTF8', () => {
  it('matches native JSON and exact byte boundaries across every UTF16 code unit', () => {
    let text='';for(let code=0;code<65536;code++)text+=String.fromCharCode(code);
    const value={text,numbers:[0,-0,1.125,Number.MAX_SAFE_INTEGER,1e-30],sparse:[undefined,,null],omitted:undefined};
    const expected=JSON.stringify(value),bytes=Buffer.byteLength(expected);
    expect(jsonByteLengthBounded(value,bytes)).toBe(bytes);
    expect(Buffer.from(encodeJsonBounded(value,bytes)).toString()).toBe(expected);
    expect(()=>encodeJsonBounded(value,bytes-1)).toThrow(StorageBudgetExceeded);
    for(const chunkBytes of [1,3,17,1024]){
      const chunks=[...jsonChunks(value,{chunkBytes})];expect(chunks.every(c=>c.length<=chunkBytes)).toBe(true);
      expect(Buffer.concat(chunks).toString()).toBe(expected);
    }
  });
  it('refuses an oversized subtree before native serialization can allocate a document string', () => {
    const huge={records:Array.from({length:10000},(_,id)=>({id,value:'bounded-pages'}))};
    const native=vi.spyOn(JSON,'stringify');
    try{expect(()=>encodeJsonBounded(huge,128)).toThrow(StorageBudgetExceeded);expect(native.mock.calls.some(([value])=>value===huge)).toBe(false);}
    finally{native.mockRestore();}
  });
  it('keeps accessor fallback single-pass and never invokes hidden serialization hooks', () => {
    let reads=0,hooks=0;const accessor={get content(){reads++;return 'x'.repeat(10000);}};
    expect(()=>encodeJsonBounded(accessor,64)).toThrow(StorageBudgetExceeded);expect(reads).toBe(1);
    const value={ordinary:'safe'};Object.defineProperty(value,'toJSON',{value(){hooks++;return {poison:'wrong'};}});
    expect(Buffer.from(encodeJsonBounded(value,1024)).toString()).toBe('{"ordinary":"safe"}');expect(hooks).toBe(0);
    const array=[1,2,3];Object.defineProperty(array,'toJSON',{value(){hooks++;return 'wrong';}});
    expect(Buffer.from(encodeJsonBounded(array,1024)).toString()).toBe('[1,2,3]');expect(hooks).toBe(0);
  });
  it('retains strict plain data, finite number, cycle and depth requirements', () => {
    for(const value of [{value:NaN},[Infinity],{value:BigInt(1)},new Date(),{f(){return 1;}}])expect(()=>encodeJsonBounded(value,4096)).toThrow();
    const cyclic:unknown[]=[];cyclic.push(cyclic);expect(()=>encodeJsonBounded(cyclic,4096)).toThrow('Cyclic');
    let deep:unknown=null;for(let i=0;i<258;i++)deep={deep};expect(()=>encodeJsonBounded(deep,100000)).toThrow('depth');
  });
});


describe('concurrent checkpoint inspection cache', () => {
  it('counts a concurrent miss only once and remains bounded across eviction', async () => {
    const simulation=createSimulation({population:6,workload:'phase04'}),storage=new MemoryCheckpointStorage();
    const store=new CheckpointStore(storage,nodeSha256,{maxSegmentBytes:2048,cacheBytes:4096});
    const saved=await simulation.checkpoint(store,'main'),manifest=await store.manifest(saved.commitId);
    const refs:SegmentReference[]=[];
    function collect(node:SegmentTree):void{if(node.kind==='leaf'){refs.push(node.ref);return;}if(node.kind==='string'){refs.push(...node.parts);return;}for(const part of node.parts)if(part.kind==='page')refs.push(part.ref);else collect(part.node);}
    collect(manifest.root);const first=refs.find(ref=>ref.bytes>500)!;
    const results=await Promise.all(Array.from({length:24},()=>store.readSegment(first)));
    expect(results.every(result=>JSON.stringify(result)===JSON.stringify(results[0]))).toBe(true);
    expect(store.cacheBytes).toBe(first.bytes);
    await Promise.all(refs.slice(0,24).map(ref=>store.readSegment(ref)));
    expect(store.cacheBytes).toBeLessThanOrEqual(4096);
    const inspection=await store.readSegment(first);if(inspection&&typeof inspection==='object')Object.defineProperty(inspection,'untrustedChange',{value:true,enumerable:true});
    expect(await store.readSegment(first)).not.toHaveProperty('untrustedChange');
    store.clearCache();expect(store.cacheBytes).toBe(0);simulation.dispose();
  });
});
