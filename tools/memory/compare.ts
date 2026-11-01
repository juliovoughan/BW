import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';

const args = argumentsMap(), repository = resolve(args.get('repository') ?? '.'), reference = resolve(args.get('reference') ?? '/tmp/blackwater-phase05-reference');
const output = resolve(args.get('output') ?? 'artifacts/memory-comparison.json'), repetitions = integerArgument(args, 'repetitions', 5), warmups = integerArgument(args, 'warmups', 1);
if (repetitions < 1) throw new RangeError('At least one measured sample is required.');
const scenarios = (args.get('scenarios') ?? '300:8:full,3000:1:full,300:8:compaction').split(',').map(spec => {
  const [population, days, operation = 'full'] = spec.split(':');
  if (!population || !days || !Number.isSafeInteger(Number(population)) || Number(population) < 1 || !Number.isSafeInteger(Number(days)) || Number(days) < 0 || !['full','compaction'].includes(operation)) throw new Error('Scenarios use population:days:full|compaction.');
  return { population: Number(population), days: Number(days), operation };
});
const reportsDirectory = output.replace(/\.json$/, '.samples');
if (repository === reference) throw new Error('Reference and candidate repositories must differ.');
await mkdir(reportsDirectory, { recursive: true });
// Identical diagnostic code on both repositories. The reference engine sources remain unchanged.
for (const file of ['tools/memory/worker.ts','tools/memory/sampler.ts','packages/core/src/memory/json-size.ts','packages/core/src/memory/index.ts','packages/core/src/storage/stream.ts']) {
  const destination = resolve(reference, file); await mkdir(dirname(destination), { recursive: true }); await cp(resolve(repository, file), destination);
}
function commit(path: string): string | null { try { return execFileSync('git', ['-C', path, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore','pipe','ignore'] }).trim(); } catch { return null; } }
const sourceFiles = ['packages/core/src/persistence.ts','packages/core/src/compaction/save.ts','packages/simulation/src/runtime.ts'];
const sourceFingerprints = Object.fromEntries(await Promise.all([['reference',reference],['candidate',repository]].map(async ([name,path])=>[name,Object.fromEntries(await Promise.all(sourceFiles.map(async file=>[file,createHash('sha256').update(await readFile(resolve(path!,file))).digest('hex')])))])));
interface Profile { population: number; days: number; operation: string; saveSha256: string; saveBytes: number; observedPeak: Record<string,number>; stages:{name:string;durationMs:number}[]; garbageCollectionDurationMs:number }
const samples: { variant:string; measured:boolean; iteration:number; report:string; startedAt:string; endedAt:string; durationMs:number; exitCode:number; profile?:Profile }[] = [];
for (const scenario of scenarios) {
  for (let iteration = 0; iteration < warmups + repetitions; iteration++) {
    const variants = iteration % 2 ? [['candidate', repository],['reference',reference]] : [['reference',reference],['candidate',repository]];
    for (const [variant, path] of variants) {
      const name = `${scenario.population}-${scenario.days}d-${scenario.operation}-${variant}-${iteration}`, destination = resolve(reportsDirectory, `${name}.json`);
      const command = [fileURLToPath(new URL('../../node_modules/tsx/dist/loader.mjs', import.meta.url)),resolve(path!,'tools/memory/worker.ts'),'--population',String(scenario.population),'--days',String(scenario.days),'--operation',scenario.operation,'--workload','phase04','--mode','legacy','--warmup','--output',destination];
      const startedAt = new Date().toISOString(), started = performance.now(), child = spawn(process.execPath,['--import',...command],{cwd:path});
      let stdout='',stderr='';child.stdout.on('data',data=>stdout+=data);child.stderr.on('data',data=>stderr+=data);
      const exitCode = await new Promise<number>((done,reject)=>{child.on('error',reject);child.on('close',code=>done(code??1));});
      await writeFile(destination.replace(/\.json$/,'.stdout.log'),stdout);await writeFile(destination.replace(/\.json$/,'.stderr.log'),stderr);
      const record:typeof samples[number]={variant:variant!,measured:iteration>=warmups,iteration,report:destination,startedAt,endedAt:new Date().toISOString(),durationMs:performance.now()-started,exitCode};
      if (!exitCode) record.profile=JSON.parse(await readFile(destination,'utf8')) as Profile;
      samples.push(record); await writeFile(output,JSON.stringify({status:'running',at:new Date().toISOString(),referenceCommit:commit(reference),candidateCommit:commit(repository),sourceFingerprints,samples},null,2)+'\n');
      console.log(JSON.stringify({name,exitCode,saveSha256:record.profile?.saveSha256,processMaxRss:record.profile?.observedPeak.processMaxRss}));
      if (exitCode) throw new Error(`Memory sample failed (${name}); output and logs retained.`);
    }
  }
}
const median = (values:number[]) => { const sorted=[...values].sort((a,b)=>a-b); return sorted.length%2? sorted[Math.floor(sorted.length/2)]!: (sorted[sorted.length/2-1]!+sorted[sorted.length/2]!)/2; };
const spread = (values:number[]) => ({median:median(values),min:Math.min(...values),max:Math.max(...values),all:values});
const comparisons = scenarios.map(scenario=>{
  const matching=samples.filter(s=>s.profile?.population===scenario.population&&s.profile.days===scenario.days&&s.profile.operation===scenario.operation);
  assert.equal(new Set(matching.map(s=>s.profile!.saveSha256)).size,1,'Equivalent workload complete save hashes differ.');
  assert.equal(new Set(matching.map(s=>s.profile!.saveBytes)).size,1,'Equivalent save byte sizes differ.');
  const variants=Object.fromEntries(['reference','candidate'].map(variant=>{
    const profiles=matching.filter(s=>s.measured&&s.variant===variant).map(s=>s.profile!);
    const stageNames=[...new Set(profiles.flatMap(p=>p.stages.map(s=>s.name)))];
    return [variant,{samples:profiles.length,peaks:Object.fromEntries(Object.keys(profiles[0]!.observedPeak).map(key=>[key,spread(profiles.map(p=>p.observedPeak[key]!))])),gcDurationMs:spread(profiles.map(p=>p.garbageCollectionDurationMs)),stages:Object.fromEntries(stageNames.map(name=>[name,spread(profiles.map(p=>p.stages.find(s=>s.name===name)!.durationMs))]))}];
  }));
  return {...scenario,saveSha256:matching[0]!.profile!.saveSha256,saveBytes:matching[0]!.profile!.saveBytes,equivalent:true,variants};
});
await writeFile(output,JSON.stringify({status:'complete',at:new Date().toISOString(),command:['tsx tools/memory/compare.ts',...process.argv.slice(2)].join(' '),referenceCommit:commit(reference),candidateCommit:commit(repository),sourceFingerprints,repetitions,warmups,scenarios,comparisons,samples,
  methodology:['Separate processes for every variant/sample; same seed/workload/duration/commands and diagnostic files.','One separate small world warms each process; additional scenario warmup samples are retained and excluded only from medians.','Variant order alternates per repetition; no unfavorable sample removed.','No forced GC or increased Node heap. Synchronous stage endpoints complement OS high-water RSS; sampled heap peaks remain lower bounds.','Save hashes/bytes include complete state and must match across all samples, including warmups.','Reported memory includes tool audits/hashing and process runtime; it is not the isolated byte size of live world data.']},null,2)+'\n');
console.log(JSON.stringify({output,comparisons:comparisons.map(c=>({population:c.population,days:c.days,operation:c.operation,equivalent:c.equivalent}))}));
