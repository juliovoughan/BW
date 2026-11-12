#!/usr/bin/env python3
"""Isolated matched-day validation; one operational world per fresh Node process.

The reference and candidate roots are frozen ef6cc74 worktrees.  The sole runtime
change in the candidate is performance-property-candidate.patch.  This controller
never hydrates a world.  All attempts, including negative results, are preserved.
"""
import argparse
import datetime as dt
import json
import os
from pathlib import Path
import statistics
import subprocess
import time

p=argparse.ArgumentParser()
p.add_argument('--reference-root',required=True)
p.add_argument('--candidate-root',required=True)
p.add_argument('--directory',required=True)
p.add_argument('--output',required=True)
p.add_argument('--populations',default='100,1000,3000')
p.add_argument('--repetitions',type=int,default=5)
p.add_argument('--timeout-seconds',type=int,default=180)
p.add_argument('--start-with',choices=['reference','candidate'],default='reference')
a=p.parse_args()
roots={'reference':Path(a.reference_root).resolve(),'candidate':Path(a.candidate_root).resolve()}
directory=Path(a.directory).resolve(); directory.mkdir(parents=True,exist_ok=False)
output=Path(a.output).resolve(); assert not output.exists()
populations=[int(x) for x in a.populations.split(',')]
assert a.repetitions>0 and all(x>0 for x in populations)
report={'status':'INCOMPLETE','version':'phase09-property-day-v1','startedAt':dt.datetime.now(dt.timezone.utc).isoformat(),
'config':vars(a),'runs':[], 'rows':[], 'limitations':[f'{a.repetitions} fresh independent workers per mode/population, with identical same-process 100NPC/240min warmup before each measured world.','Alternating reference/candidate order; fixed phase06 seed and full one-day workload; CTS off. Profiler07 hooks enabled identically.','No outlier discarded; whole-worker OS maxRSS includes initialization, warmup, export and readback. CPU engine/harness reported separately.','The frozen candidate only reduces pair-array allocations in full property validation; no checks, tasks, economic rules or history are skipped.','Shared host outside this controller may add noise; root coordinates large jobs serially.','Full initial/final portable SHA256, byte length and checkpoint restoration equivalence required.']}

def save():
 Path(str(output)+'.progress.json').write_text(json.dumps(report,indent=2)+'\n')

def stats(v):
 if not v:return None
 med=statistics.median(v)
 return {'n':len(v),'median':med,'min':min(v),'max':max(v),'mad':statistics.median(abs(x-med) for x in v),'values':v}

try:
 for n in populations:
  for rep in range(a.repetitions):
   pair=[]
   for mode in (['reference','candidate'] if (rep + int(a.start_with=='candidate'))%2==0 else ['candidate','reference']):
    root=roots[mode]; label=f'{mode}-{n}-rep{rep+1}'
    dest=directory/(label+'.json')
    command=['node','--import','tsx','tools/benchmark/phase07-profile.ts','--population',str(n),'--minutes','1440','--step','60','--workload','phase06','--seed','phase06-endurance-v1','--instrument','true','--warmup-minutes','240','--output',str(dest),'--checkpoint',str(directory/(label+'-checkpoint')),'--environment-note','Frozen matched worktrees; sequential workers; root coordinated no other large simulations. Shared container CPU quota 2.']
    run={'mode':mode,'population':n,'repetition':rep+1,'command':command,'cwd':str(root),'nodeOptions':'--max-old-space-size=5120','startedAt':dt.datetime.now(dt.timezone.utc).isoformat()}
    at=time.monotonic()
    with open(str(dest)+'.stdout.log','w') as out,open(str(dest)+'.stderr.log','w') as err:
     try:
      done=subprocess.run(command,cwd=root,stdout=out,stderr=err,timeout=a.timeout_seconds,env={**os.environ,'NODE_OPTIONS':'--max-old-space-size=5120'})
      run['returnCode']=done.returncode; run['status']='PASSED' if done.returncode==0 else 'FAILED_RUNTIME'
      if done.returncode<0:run['status']='INCOMPLETE'
     except subprocess.TimeoutExpired:
      run['status']='TIMED_OUT';run['deadlineSeconds']=a.timeout_seconds
    run['wallMs']=(time.monotonic()-at)*1000;report['runs'].append(run); save()
    assert run['status']=='PASSED',run
    data=json.loads(dest.read_text())
    assert data['status']=='PASSED' and data['checkpoint']['equivalent'] is True
    report['rows'].append({'mode':mode,'population':n,'repetition':rep+1,'path':str(dest),'data':data});pair.append(data);save()
    print(json.dumps({'label':label,'cpuMs':data['engine']['cpuMs'],'wallMs':data['engine']['wallMs'],'hash':data['finalHash']}),flush=True)
   assert pair[0]['config']==pair[1]['config']
   assert pair[0]['initialHash']==pair[1]['initialHash']
   assert pair[0]['finalHash']==pair[1]['finalHash']
   assert pair[0]['saveBytes']==pair[1]['saveBytes']
 report['status']='PASSED'
except BaseException as e:
 report['error']=repr(e);save();raise
finally:
 report['endedAt']=dt.datetime.now(dt.timezone.utc).isoformat()
 summaries=[]
 for n in populations:
  for mode in roots:
   rows=[x['data'] for x in report['rows'] if x['population']==n and x['mode']==mode]
   summaries.append({'population':n,'mode':mode,'n':len(rows),'engineCpuMs':stats([x['engine']['cpuMs'] for x in rows]),'engineWallMs':stats([x['engine']['wallMs'] for x in rows]),'turnP95Ms':stats([x['engine']['turnP95Ms'] for x in rows]),'processMaxRssBytes':stats([x['memory']['processMaxRssBytes'] for x in rows]),'checkpointMs':stats([x['checkpoint']['writeMs'] for x in rows]),'loadMs':stats([x['checkpoint']['loadMs'] for x in rows]),'exportMs':stats([x['harness']['exportMs'] for x in rows]),'gcCount':stats([x['gc']['count'] for x in rows]),'gcDurationMs':stats([x['gc']['durationMs'] for x in rows])})
 report['summaries']=summaries
 with output.open('x') as f:f.write(json.dumps(report,indent=2)+'\n')
