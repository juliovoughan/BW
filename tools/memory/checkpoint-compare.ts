import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile, copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CheckpointStore, MemoryCheckpointStorage, parseSave, jsonChunks, type SaveSnapshot } from '@blackwater/core';
import { createSimulation } from '@blackwater/simulation';
import { NodeCheckpointStorage, nodeSha256, writeSaveFile } from '../storage/node';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
const args=argumentsMap(),mode=args.get('mode'),seed='checkpoint-completion-equivalence-v1';
const fingerprint=async()=>Object.fromEntries(await Promise.all(['stream.ts','checkpoint.ts'].map(async name=>[name,createHash('sha256').update(await readFile(`packages/core/src/storage/${name}`)).digest('hex')])));
const memory=()=>({...process.memoryUsage(),processMaxRss:process.resourceUsage().maxRSS*1024});
const output=args.get('output')??'artifacts/checkpoint-comparison.json';
await mkdir(dirname(output),{recursive:true});
if(mode==='generate'){
 const population=integerArgument(args,'population',300),days=integerArgument(args,'days',8),file=args.get('fixture')!;
 const simulation=createSimulation({seed,population,workload:'phase04'});simulation.advance(days*1440,{interruptible:false});
 const snapshot:SaveSnapshot={formatVersion:1,world:simulation.world,rng:simulation.rng.snapshot(),scheduler:simulation.scheduler.snapshot()};
 const written=await writeSaveFile(file,snapshot);simulation.dispose();console.log(JSON.stringify({population,days,...written}));
}else if(mode==='measure'){
 const warmup=createSimulation({seed:'checkpoint-small-warmup',population:8,workload:'phase04'}),warmStore=new CheckpointStore(new MemoryCheckpointStorage(),nodeSha256);
 await warmup.checkpoint(warmStore,'warmup');warmup.dispose();
 let text:string|undefined=await readFile(args.get('fixture')!,'utf8');const inputSha256=createHash('sha256').update(text).digest('hex');let save:SaveSnapshot|undefined=parseSave(text);const logicalBytes=Buffer.byteLength(text);text=undefined;
 const directory=await mkdtemp(join(tmpdir(),'checkpoint-measure-')),store=new CheckpointStore(new NodeCheckpointStorage(directory),nodeSha256,{cacheBytes:0,maxSegmentBytes:524288});
 try{
 const before=memory(),started=performance.now(),written=await store.save('main',save),writeMs=performance.now()-started,afterWrite=memory();save=undefined;
 const loadAt=performance.now(),loaded=(await store.load('main'))!,loadMs=performance.now()-loadAt,afterLoad=memory();
 const hash=createHash('sha256');let restoredBytes=0;for(const chunk of jsonChunks(loaded)){hash.update(chunk);restoredBytes+=chunk.length;}assert.equal(hash.digest('hex'),inputSha256);assert.equal(restoredBytes,logicalBytes);
 const result={at:new Date().toISOString(),seed,fixture:args.get('fixture'),inputSha256,logicalBytes,sourceFingerprints:await fingerprint(),writeMs,loadMs,written,memory:{before,afterWrite,afterLoad,afterAudit:memory()},limitations:['Fresh independent process and store; same generated fixture shared across variants.','One eight-citizen warmup checkpoint precedes measurement.','Input document released before save; input world reference released before load; no forced GC or heap increase.','OS maximum includes warmup, parse, load and bounded hash audit; endpoints can miss synchronous peaks.','Only checkpoint write/load APIs timed; original fixture generation and post-load verification are separate.']};
 await writeFile(output,JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify({writeMs,loadMs,inputSha256,logicalBytes,commitId:written.commitId}));
 }finally{await rm(directory,{recursive:true,force:true});}
}else{
 const root=resolve('.'),reference=resolve(args.get('reference')??'/tmp/blackwater-completion-reference'),repetitions=integerArgument(args,'repetitions',3),fixtureRoot=await mkdtemp(join(tmpdir(),'blackwater-checkpoint-fixtures-'));
 const scenarios=(args.get('scenarios')??'300:8,3000:15').split(',').map(s=>{const [population,days]=s.split(':').map(Number);if(!population||!days)throw Error('Invalid scenarios');return{population,days};});
 const helper=fileURLToPath(import.meta.url),relative='tools/memory/checkpoint-compare.ts',loader=resolve('node_modules/tsx/dist/loader.mjs'),records:Record<string,unknown>[]=[],fixtures:Record<string,unknown>[]=[];
 await copyFile(helper,join(reference,relative));
 async function run(cwd:string,argv:string[],metadata:Record<string,unknown>){const startedAt=new Date().toISOString(),at=performance.now(),child=spawn(process.execPath,['--import',loader,join(cwd,relative),...argv],{cwd,stdio:['ignore','pipe','pipe']});let stdout='',stderr='';child.stdout.on('data',b=>stdout+=b);child.stderr.on('data',b=>stderr+=b);const exitCode=await new Promise<number>((done,reject)=>{child.on('error',reject);child.on('close',code=>done(code??1));});const record={...metadata,command:[process.execPath,'--import',loader,join(cwd,relative),...argv],cwd,startedAt,endedAt:new Date().toISOString(),elapsedMs:performance.now()-at,stdout,stderr,exitCode};records.push(record);await persist('running');assert.equal(exitCode,0,`${JSON.stringify(metadata)} failed: ${stderr}`);}
 const summaries=()=>scenarios.map(s=>({...s,variants:['reference','optimized'].map(variant=>{const rows=records.filter(r=>r.population===s.population&&r.variant===variant&&r.result).map(r=>r.result as {writeMs:number;loadMs:number;inputSha256:string;written:{commitId:string};memory:{afterAudit:{processMaxRss:number}}});const sorted=rows.map(r=>r.writeMs).sort((a,b)=>a-b);return{variant,samples:rows.length,writeMedianMs:sorted[Math.floor(sorted.length/2)]??null,writeMinMs:sorted[0]??null,writeMaxMs:sorted.at(-1)??null,loadMs:rows.map(r=>r.loadMs),processMaxRssBytes:Math.max(0,...rows.map(r=>r.memory.afterAudit.processMaxRss))};})}));
 async function persist(status:string){await writeFile(output,JSON.stringify({status,at:new Date().toISOString(),seed,repetitions,scenarios,fixtures,summaries:summaries(),records,limitations:['No simultaneous benchmark workers; each sample is a separate process.','Variant order alternates per repetition; no unfavorable sample removed.','Same frozen phase04 fixture used by both implementations; native full logical JSON hash and checkpoint manifest ID must match.','Warmup is a small in-process checkpoint, not an additional full scenario measurement.']},null,2)+'\n');}
 for(const s of scenarios){const fixture=join(fixtureRoot,`${s.population}-${s.days}.json`);console.log(`Generating ${s.population}/${s.days}d frozen fixture`);await run(reference,['--mode','generate','--population',String(s.population),'--days',String(s.days),'--fixture',fixture],{kind:'fixture',...s});fixtures.push({path:fixture,...s});for(let repeat=0;repeat<repetitions;repeat++)for(const variant of repeat%2?['optimized','reference']:['reference','optimized']){const destination=output.replace(/\.json$/,`.${s.population}-${s.days}.${repeat+1}.${variant}.json`);console.log(`Measuring ${s.population}/${s.days} ${repeat+1}/${repetitions} ${variant}`);await run(variant==='reference'?reference:root,['--mode','measure','--fixture',fixture,'--output',resolve(destination)],{kind:'measurement',...s,variant,repeat});records.at(-1)!.result=JSON.parse(await readFile(destination,'utf8'));await persist('running');}const rows=records.filter(r=>r.population===s.population&&r.kind==='measurement').map(r=>r.result as {inputSha256:string;written:{commitId:string}});assert.equal(new Set(rows.map(r=>r.inputSha256)).size,1);assert.equal(new Set(rows.map(r=>r.written.commitId)).size,1);}
 await persist('complete');console.log(JSON.stringify(summaries(),null,2));
}
