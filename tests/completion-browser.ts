import assert from 'node:assert/strict';
import {spawn,type ChildProcess} from 'node:child_process';
import {writeFile,mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {chromium} from 'playwright';
const url='http://127.0.0.1:4186',databaseName=`blackwater-completion-${Date.now()}`;
const output=process.env.COMPLETION_BROWSER_OUTPUT??'artifacts/completion-browser.json';
let server:ChildProcess|undefined;
if(!await fetch(url).then(r=>r.ok).catch(()=>false)){
 server=spawn(process.execPath,['node_modules/vite/bin/vite.js','--host','127.0.0.1','--port','4186','--strictPort'],{stdio:'ignore'});
 for(let i=0;i<100;i++){if(await fetch(url).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}
}
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH??'/usr/bin/chromium',args:['--no-sandbox','--disable-dev-shm-usage']});
const errors:string[]=[];
try{
 const page=await browser.newPage();page.on('pageerror',e=>errors.push(e.message));
 await page.route(`${url}/__completion__`,r=>r.fulfill({contentType:'text/html',body:'<!doctype html><title>Engine persistence verification</title>'}));
 await page.goto(`${url}/__completion__`);
 const modules={coreUrl:`/@fs${resolve('packages/core/src/index.ts')}`,simUrl:`/@fs${resolve('packages/simulation/src/index.ts')}`,databaseName};
 const initial=await page.evaluate(async({coreUrl,simUrl,databaseName})=>{
  const core=await import(coreUrl) as typeof import('@blackwater/core');
  const {createSimulation,Simulation}=await import(simUrl) as typeof import('@blackwater/simulation');
  const adapter=new core.IndexedDbCheckpointStorage(databaseName),checkpoint=new core.CheckpointStore(adapter),journal=new core.JournalStore(checkpoint,undefined,{checkpointEvery:2});
  const live=createSimulation({population:12,seed:'completion-indexeddb',workload:'phase05'});
  await live.initializeJournal(journal,'city');live.advance(1440,{interruptible:false});
  const canonical=live.snapshot(),count=live.world.transactions.length;
  await live.useHistoryStore(new core.ColdHistoryStore(adapter,undefined,{cacheBytes:4096}));
  const result=await live.archiveHistory({keepRecent:2});
  if(!result.archivedTransactions||live.world.transactions.length>=count)throw new Error('Financial history did not leave operational RAM');
  if(core.serializeSave(await live.snapshotAsync())!==core.serializeSave(canonical))throw new Error('Portable cold export changed complete state');
  const commit=await live.commitJournal(journal,'city','day-one');
  const duplicate=await live.commitJournal(journal,'city','day-one');
  if(!duplicate.duplicate||duplicate.sequence!==commit.sequence)throw new Error('Journal duplicate reapplied effects');
  const loaded=(await Simulation.fromJournal(journal,'city'))!;
  live.advance(180,{interruptible:false});loaded.advance(180,{interruptible:false});
  if(core.serializeSave(await live.snapshotAsync())!==core.serializeSave(await loaded.snapshotAsync()))throw new Error('Journal replay changed future state');
  await live.commitJournal(journal,'city','later');await journal.consolidate('city');
  const expected=core.serializeSave(await live.snapshotAsync());
  const ledger=await live.history!.page({limit:10});if(ledger.total!==live.world.transactions.length+live.world.coldHistory!.archivedCount)throw new Error('Historical query lost ledger records');
  if(live.history!.cacheBytes>4096)throw new Error('Cold cache exceeded limit');
  if(live.bus.errors.length||loaded.bus.errors.length)throw new Error('Runtime event subscriber failed');
  live.dispose();loaded.dispose();await adapter.close();return{expected,archived:result.archivedTransactions};
 },modules);
 await page.reload();
 const after=await page.evaluate(async({coreUrl,simUrl,databaseName,expected})=>{
  const core=await import(coreUrl) as typeof import('@blackwater/core');const {Simulation}=await import(simUrl) as typeof import('@blackwater/simulation');
  const adapter=new core.IndexedDbCheckpointStorage(databaseName),journal=new core.JournalStore(new core.CheckpointStore(adapter));
  const simulation=(await Simulation.fromJournal(journal,'city'))!;
  if(core.serializeSave(await simulation.snapshotAsync())!==expected)throw new Error('Fresh document recovery differs');
  simulation.dispose();await adapter.close();return true;
 },{...modules,expected:initial.expected});
 assert.equal(after,true);assert.deepEqual(errors,[]);
 const report={at:new Date().toISOString(),browser:await browser.version(),engineOnly:true,checks:['Actual IndexedDB journal commits deduplicate transaction IDs','Cold financial records leave operational history and hydrate without loss','Journal recovery preserves complete future world/RNG/scheduler','Consolidation and fresh document reload preserve all state and cold dependencies','Historical pagination respects cache budget without mutating simulation'],archivedTransactions:initial.archived,errors,limitations:['Chromium software rendering on desktop; no Android hardware or physical power-loss claim.']};
 await mkdir(resolve(output,'..'),{recursive:true});await writeFile(output,JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));
}finally{await browser.close();server?.kill('SIGTERM');}
