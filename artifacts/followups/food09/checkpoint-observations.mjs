/** Run from the Phase09 operational revision: node --import tsx PATH/TO/checkpoint-observations.mjs RUN_DIRECTORY DAY FRESH_OUTPUT */
import { readFile,writeFile } from 'node:fs/promises';
import { join,resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const load = file => import(pathToFileURL(resolve(file)));
const { CheckpointStore,isInTransit } = await load('packages/core/src/index.ts');
const { mayRetryRecoveryAction } = await load('packages/core/src/recovery/planning.ts');
const { createRecoveryContext } = await load('packages/simulation/src/recovery/context.ts');
const { planMeal } = await load('packages/simulation/src/economy/planning.ts');
const { selectHistoricalBoundary09 } = await load('tools/benchmark/phase09-historical.ts');
const { NodeCheckpointStorage,nodeSha256 } = await load('tools/storage/node.ts');
const [directory,day,output] = process.argv.slice(2);
const { boundary,manifest } = await selectHistoricalBoundary09(directory,{prefixDay:Number(day)});
const store = new CheckpointStore(new NodeCheckpointStorage(join(directory,'checkpoints')),nodeSha256,{cacheBytes:0,maxSegmentBytes:manifest.config.segmentBytes});
assert.equal(await store.storage.active(boundary.slot),boundary.commitId);
const world = {};
for (const path of ['time','player','citizens','accounts','buildings','regions','recovery','life.goods','life.inventories','life.markets','life.jobs','life.profiles','life.activeActions','life.development.actors','economics.businesses','society.settings','society.actors','demography.residency','mobility.journeys']) {
  const keys=path.split('.');
  const field=await store.readPath(boundary.slot,['world',...keys],{commitId:boundary.commitId});
  assert(field); assert.equal(field.epoch.time,boundary.time);
  let target=world;
  for(const key of keys.slice(0,-1)) target=target[key]??={};
  target[keys.at(-1)]=field.value;
}
const buckets={}, examples=[];
for(const [id,actor] of Object.entries(world.recovery.actors)) {
  const c=world.citizens[id];
  if(!c?.alive||c.needs.hunger<90||isInTransit(world,id)||world.life.activeActions[id])continue;
  if(actor.subgoals.length && actor.subgoals.every(g=>['completed','abandoned'].includes(g.status)))continue;
  const latest=[...actor.failures].reverse().find(f=>f.action==='eat')??(actor.objective?.action==='eat'?actor.objective:undefined);
  if(!latest)continue;
  const region=world.regions[c.position.regionId];
  if(region.flood>=.6||region.fire>=.25||region.weather.condition==='storm')continue;
  const ctx=createRecoveryContext(world,id,undefined,{rememberedOptions:actor.subgoals.flatMap(g=>g.route?[g.route]:[]),maxOptions:world.recovery.settings.maxOptions});
  if(!ctx||ctx.ownedFood.length)continue;
  const meal=planMeal(world,id,Object.keys(world.life.markets).filter(key=>world.buildings[key].position.regionId===region.id).sort());
  if(!meal.fed)continue;
  const buy=meal.commands.find(command=>command.type==='economic.purchase');
  if(!buy)continue;
  const pos=world.buildings[buy.businessId].position;
  const distance=Math.hypot(pos.x-c.position.x,pos.y-c.position.y);
  const key=[latest.reason,latest.retryAt>world.time?'timer-future':'timer-due',mayRetryRecoveryAction(actor,ctx,'eat')?'allowed':'blocked',distance>world.society.settings.interactionRadius?'outside-radius':'within-radius',c.activity.kind].join('/');
  buckets[key]=(buckets[key]??0)+1;
  if(key.includes('/blocked/') && (examples.length<5||id==='npc-01047')) examples.push({id,region:region.id,distance,cash:ctx.cashCents,hunger:c.needs.hunger,now:world.time,nextDecision:c.nextDecisionAt,activity:c.activity,latestReason:latest.reason,retryAt:latest.retryAt,purchase:buy});
}
const sourceSha256={};
for(const path of ['packages/core/src/recovery/planning.ts','packages/simulation/src/recovery/context.ts','packages/simulation/src/economy/planning.ts']) sourceSha256[path]=createHash('sha256').update(await readFile(path)).digest('hex');
await writeFile(output,JSON.stringify({boundary,sourceSha256,selected:'Living resident, hunger at least 90, active recovery with prior meal failure, no owned food, calm local conditions, no transit or active object action, physical planMeal would return a paid meal now. Normal routine activity still in progress is recorded; a feasible snapshot does not prove the brain was due at that instant. Gate is evaluated with actual Phase09 implementation including fingerprint, target and affordability handling.',buckets,examples},null,2)+'\n',{flag:'wx'});
