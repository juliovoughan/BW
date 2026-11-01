import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { finished } from 'node:stream/promises';
import { join } from 'node:path';

const split = process.argv.indexOf('--'), values = new Map<string,string>();
if (split < 0) throw new Error('Usage: command.ts --directory path --label name [--quiet true] -- executable arguments');
for(let i=2;i<split;i+=2){const key=process.argv[i], value=process.argv[i+1];if(!key?.startsWith('--')||value===undefined)throw new Error('Invalid recorder option');values.set(key.slice(2),value);}
const directory=values.get('directory'), label=values.get('label'), command=process.argv.slice(split+1);
if(!directory||!label||!/^[a-zA-Z0-9_-]+$/.test(label)||!command.length)throw new Error('Recorder requires directory, safe label and command');
await mkdir(directory,{recursive:true});const stdoutFile=`${label}.stdout.log`,stderrFile=`${label}.stderr.log`;
const stdout=createWriteStream(join(directory,stdoutFile),{flags:'wx'}),stderr=createWriteStream(join(directory,stderrFile),{flags:'wx'});
const startedAt=new Date().toISOString(),started=performance.now(),child=spawn(command[0]!,command.slice(1),{stdio:['ignore','pipe','pipe']});
child.stdout.pipe(stdout);child.stderr.pipe(stderr);if(values.get('quiet')!=='true'){child.stdout.on('data',b=>process.stdout.write(b));child.stderr.on('data',b=>process.stderr.write(b));}
const result=await new Promise<{exitCode:number|null;signal:NodeJS.Signals|null;error?:string}>(resolve=>{child.on('error',e=>resolve({exitCode:null,signal:null,error:String(e)}));child.on('close',(exitCode,signal)=>resolve({exitCode,signal}));});
await Promise.all([finished(stdout),finished(stderr)]);
const report={command:command.join(' '),argv:command,cwd:process.cwd(),startedAt,endedAt:new Date().toISOString(),durationMs:performance.now()-started,...result,stdoutFile,stderrFile};
await writeFile(join(directory,`${label}.command.json`),JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({label,exitCode:result.exitCode,signal:result.signal,durationMs:report.durationMs}));process.exitCode=result.exitCode??1;
