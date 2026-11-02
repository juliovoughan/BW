import assert from 'node:assert/strict';
import {mkdir,writeFile,readFile,mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {CheckpointStore,ColdHistoryStore,JournalStore,assertWorldIntegrity,jsonByteLength,type SaveSnapshot} from '@blackwater/core';
import {createSimulation,Simulation} from '@blackwater/simulation';
import {NodeCheckpointStorage,nodeSha256} from '../storage/node';
import {argumentsMap,integerArgument} from '../../apps/tools/src/arguments';
import {normalizedSaveDigest} from './canonical-save';
import {conservedTotals,assertConserved,sourceProvenance} from './phase05-common';
const args=argumentsMap(),population=integerArgument(args,'population',300),days=integerArgument(args,'days',30),mode=args.get('mode');
const output=args.get('output')??'artifacts/completion-endurance.json';await mkdir(dirname(output),{recursive:true});
if(mode){
 const source=await sourceProvenance(),directory=await mkdtemp(join(tmpdir(),'blackwater-completion-endurance-'));
 const adapter=new NodeCheckpointStorage(directory),checkpoint=new CheckpointStore(adapter,nodeSha256,{cacheBytes:0}),journal=new JournalStore(checkpoint,nodeSha256,{checkpointEvery:4});
 let sim:Simulation|undefined=createSimulation({seed:'completion-long-continuity-v1',population,workload:'phase05'});
 const initial=conservedTotals(sim.world),samples=[];let durableMs=0;const started=performance.now();
 if(mode==='cold'){await sim.useHistoryStore(new ColdHistoryStore(adapter,nodeSha256,{cacheBytes:16384}));await sim.initializeJournal(journal,'city');}
 for(let day=1;day<=days;day++){
  const at=performance.now();sim.advance(1440,{interruptible:false});const advanceMs=performance.now()-at;
  assertConserved(sim.world,initial);assertWorldIntegrity(sim.world);assert.deepEqual(sim.bus.errors,[]);
  const persistAt=performance.now();
  if(mode==='cold'){await sim.archiveHistory({keepRecent:32});await sim.commitJournal(journal,'city',`day:${day}`);}
  durableMs+=performance.now()-persistAt;
  if(mode==='cold'&&day===Math.floor(days/2)){sim.dispose();sim=undefined;sim=(await Simulation.fromJournal(journal,'city'))!;assert.ok(sim);}
  samples.push({day,advanceMs,hotTransactions:sim.world.transactions.length,archivedTransactions:sim.world.coldHistory?.archivedCount??0,hotLedgerBytes:jsonByteLength(sim.world.transactions),residents:sim.urban!.city().residents,citizens:Object.keys(sim.world.citizens).length,pendingTasks:sim.scheduler.pending.length,memory:process.memoryUsage(),cacheBytes:sim.history?.cacheBytes??0});
 }
 const beforeHydration={...process.memoryUsage(),processMaxRssBytes:process.resourceUsage().maxRSS*1024};
 const snapshot:SaveSnapshot=mode==='cold'?await sim.snapshotAsync():sim.snapshot(),digest=normalizedSaveDigest(snapshot);
 assertConserved(snapshot.world,initial);assertWorldIntegrity(snapshot.world);
 const report={at:new Date().toISOString(),source,mode,population,days,directory,elapsedMs:performance.now()-started,durableMs,advanceMs:samples.reduce((n,s)=>n+s.advanceMs,0),beforeHydration,processMaxRssBytes:process.resourceUsage().maxRSS*1024,canonicalSha256:digest.sha256,completeLogicalBytes:digest.bytes,final:samples.at(-1),samples,assertions:['Money/food/water/equipment conserved daily','Daily full integrity and zero event errors','Cold mode uses real filesystem pages and recovers mid-run from journal'],limitations:['Single isolated process per variant, not repeated performance medians.','RSS includes runtime, validation, diagnostics and portable full hydration; no GC or heap increase forced.','Only financially inactive history is evicted; player challenge transactions and all operational/social state remain hot.']};
 await writeFile(output,JSON.stringify(report,null,2)+'\n');sim.dispose();console.log(JSON.stringify({mode,canonicalSha256:digest.sha256,bytes:digest.bytes,hot:report.final!.hotTransactions,archived:report.final!.archivedTransactions}));
}else{
 const records=[];
 for(const variant of ['hot','cold']){
  const path=output.replace(/\.json$/,`.${variant}.json`),startedAt=new Date().toISOString();
  const command=['--import',fileURLToPath(new URL('../../node_modules/tsx/dist/loader.mjs',import.meta.url)),fileURLToPath(import.meta.url),'--mode',variant,'--population',String(population),'--days',String(days),'--output',path];
  const child=spawn(process.execPath,command,{stdio:'inherit'}),exitCode=await new Promise<number>((resolve,reject)=>{child.on('error',reject);child.on('close',code=>resolve(code??1));});
  records.push({variant,command:[process.execPath,...command],startedAt,endedAt:new Date().toISOString(),exitCode,report:path});assert.equal(exitCode,0);
 }
 const hot=JSON.parse(await readFile(output.replace(/\.json$/,'.hot.json'),'utf8')),cold=JSON.parse(await readFile(output.replace(/\.json$/,'.cold.json'),'utf8'));
 assert.equal(hot.canonicalSha256,cold.canonicalSha256,'Full future state changed after cold archival and journal recovery');assert.equal(hot.completeLogicalBytes,cold.completeLogicalBytes);
 await writeFile(output,JSON.stringify({at:new Date().toISOString(),population,days,records,canonicalSha256:hot.canonicalSha256,completeLogicalBytes:hot.completeLogicalBytes,hot,cold,assertions:['Complete canonical future world/RNG/scheduler identical across modes and mid-run recovery']},null,2)+'\n');
 console.log(JSON.stringify({equivalent:true,hotTransactions:hot.final.hotTransactions,coldHotTransactions:cold.final.hotTransactions,archived:cold.final.archivedTransactions}));
}
