import {it,expect} from 'vitest';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {archiveManifest,renderConsolidated} from '../tools/report/library';
const metadata={phase:1,title:'Phase',kind:'current' as const,implementationCommit:'a'.repeat(40),implementationAt:'2026-01-01T00:00:00Z',recordedAt:'2026-01-01T00:00:00Z',changelog:['Real change'],limitations:[]};
it('preserves numbered phase evidence while rendering all immutable supplement data',async()=>{
 const root=await mkdtemp(join(tmpdir(),'report-supplement-'));
 try{const phases=join(root,'phases'),phase=join(phases,'phase-01'),supplement=join(root,'followups','completion');await mkdir(phase,{recursive:true});await mkdir(supplement,{recursive:true});
  const log=' Test Files  1 passed (1)\n      Tests  1 passed (1)\n';await writeFile(join(phase,'checks.log'),log);await archiveManifest(phase,metadata);const before=await readFile(join(phase,'manifest.json'),'utf8');
  await writeFile(join(supplement,'checks.log'),log);await writeFile(join(supplement,'data.json'),' {"proof":"not truncated"}\n');await archiveManifest(supplement,{...metadata,title:'Completion'});
  const output=await renderConsolidated(phases);expect(output).toContain('COMPLEMENTO DA FASE 1: Completion');expect(output).toContain('{"proof":"not truncated"}');expect(await readFile(join(phase,'manifest.json'),'utf8')).toBe(before);expect(await renderConsolidated(phases)).toBe(output);
 }finally{await rm(root,{recursive:true,force:true});}
});
it('rejects modified supplement evidence instead of silently rewriting its report',async()=>{
 const root=await mkdtemp(join(tmpdir(),'report-supplement-'));
 try{const phases=join(root,'phases'),phase=join(phases,'phase-01'),supplement=join(root,'followups','completion');await mkdir(phase,{recursive:true});await mkdir(supplement,{recursive:true});const log=' Tests  1 passed (1)\n';
  for(const path of [phase,supplement]){await writeFile(join(path,'checks.log'),log);await archiveManifest(path,metadata);}
  await writeFile(join(supplement,'checks.log'),'altered');await expect(renderConsolidated(phases)).rejects.toThrow();
 }finally{await rm(root,{recursive:true,force:true});}
});
