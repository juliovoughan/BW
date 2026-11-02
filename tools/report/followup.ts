import {resolve,join} from 'node:path';
import {readFile} from 'node:fs/promises';
import {argumentsMap,integerArgument} from '../../apps/tools/src/arguments';
import {archiveManifest,verifyManifest,writeConsolidated} from './library';
import {commitMetadata,git} from './history';
const args=argumentsMap(),id=args.get('id'),phase=integerArgument(args,'phase',5);
if(!id||!/^[a-z0-9-]+$/.test(id)||!args.get('source-commit'))throw new Error('Supply --id and --source-commit');
const repository=resolve('.'),root=join(repository,'artifacts','followups',id),source=commitMetadata(repository,args.get('source-commit')!);
const previous=await verifyManifest(join(repository,'artifacts','phases',`phase-${String(phase).padStart(2,'0')}`));
let existing=false;try{await readFile(join(root,'manifest.json'));existing=true;}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
if(existing){const manifest=await verifyManifest(root);if(manifest.implementationCommit!==source.hash||manifest.phase!==phase)throw new Error('Immutable supplement/source differs');}
else{const metadata=JSON.parse(await readFile(join(root,'commands.json'),'utf8')) as {recordedAt:string};await archiveManifest(root,{phase,title:args.get('title')??id,kind:'current',implementationCommit:source.hash,implementationAt:source.at,recordedAt:metadata.recordedAt,changelog:git(repository,['log','--reverse','--format=%h %s',`${args.get('base-commit')??previous.implementationCommit}..${source.hash}`]).trim().split('\n'),limitations:['Supplement archived separately; original phase reports remain immutable.','Complete original textual evidence is retained, including failures and measurement limitations.']});}
await writeConsolidated(join(repository,'artifacts','phases'),join(repository,'CHANGELOG_E_TESTES.txt'));console.log(`Supplement registered: ${id}`);
