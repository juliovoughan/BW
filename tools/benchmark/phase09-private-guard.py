#!/usr/bin/env python3
"""Paired actual checkpoint continuations; one world per fresh process."""
import argparse, datetime as dt, json, os, statistics, subprocess, time
from pathlib import Path

p=argparse.ArgumentParser()
p.add_argument('--reference-root',required=True)
p.add_argument('--candidate-root',required=True)
p.add_argument('--input-directory',required=True)
p.add_argument('--directory',required=True)
p.add_argument('--output',required=True)
p.add_argument('--prefix-day',type=int,default=4)
p.add_argument('--minutes',type=int,default=60)
p.add_argument('--repetitions',type=int,default=3)
p.add_argument('--timeout-seconds',type=int,default=180)
a=p.parse_args()
assert a.minutes>0 and a.repetitions>0
roots={'reference':Path(a.reference_root).resolve(),'candidate':Path(a.candidate_root).resolve()}
directory=Path(a.directory).resolve();directory.mkdir(parents=True,exist_ok=False)
output=Path(a.output).resolve();assert not output.exists()
report={'status':'INCOMPLETE','version':'phase09-private-guard-v1','startedAt':dt.datetime.now(dt.timezone.utc).isoformat(),'config':vars(a),'runs':[],'rows':[],'limitations':[
'Exact same immutable Phase09-v1 day-four checkpoint and sixty logical minutes; original and candidate are frozen da2b19c worktrees with one private-prerequisite guarded-context difference; all other rules are unchanged.',
'Three fresh independent measured processes per mode, alternating order; one original cold-probe process precedes these and is retained but excluded.',
'No forced GC. Cold load, hashing and final validation are reported separately; advance CPU includes JIT/GC within the measured actual advance.',
'The candidate checks only actual own edible inventory and zero personal cash before building perception, retaining full fallback for zero-price beliefs, positive cash, other failures, inactive actors and clock guards.',
'No resident world remains in this controller; every worker releases its only restored world. No future-world copies or canonical RNG changes.',
'OS peak RSS covers cold load/hash/advance/export, not steady state. Small sample and shared-host variance prevent a whole-engine speed or general memory claim.',
'Root coordinates large jobs; external contention is possible and unfavorable samples are retained.']}

def save():
 Path(str(output)+'.progress.json').write_text(json.dumps(report,indent=2)+'\n')

def run(mode,label,warmup=False):
 root=roots[mode];dest=directory/(label+'.json')
 command=['node','--import','tsx','tools/benchmark/phase09-historical.ts','--directory',str(Path(a.input_directory).resolve()),'--prefix-day',str(a.prefix_day),'--minutes',str(a.minutes),'--recovery','true','--output',str(dest)]
 record={'mode':mode,'label':label,'warmup':warmup,'command':command,'cwd':str(root),'startedAt':dt.datetime.now(dt.timezone.utc).isoformat(),'nodeOptions':'--max-old-space-size=5120'}
 at=time.monotonic()
 with open(str(dest)+'.stdout.log','w') as out,open(str(dest)+'.stderr.log','w') as err:
  try:
   done=subprocess.run(command,cwd=root,stdout=out,stderr=err,timeout=a.timeout_seconds,env={**os.environ,'NODE_OPTIONS':'--max-old-space-size=5120'})
   record['returnCode']=done.returncode;record['status']='PASSED' if done.returncode==0 else 'FAILED_RUNTIME'
  except subprocess.TimeoutExpired:record['status']='TIMED_OUT'
 record['wallMs']=(time.monotonic()-at)*1000;report['runs'].append(record);save()
 assert record['status']=='PASSED',record
 data=json.loads(dest.read_text());assert data['status']=='PASSED',data.get('failure')
 assert data['completedMinutes']==a.minutes and data['operationalWorldReleased'] is True
 costs=data['turns'];cpu=sum(t['cpuUserMs']+t['cpuSystemMs'] for t in costs);wall=sum(t['wallMs'] for t in costs)
 row={'mode':mode,'label':label,'warmup':warmup,'path':str(dest),'initialHash':data['initialHash'],'finalHash':data['finalHash'],'source':data['source'],'advanceCpuMs':cpu,'advanceWallMs':wall,'processCpuMs':data['processCpu']['totalMs'],'processWallMs':data['wallMs'],'processMaxRssBytes':data['processMaxRssBytes'],'gc':data['gc'],'measurements':data['measurements'],'recovery':data['final']['recovery'],'finalCity':data['final']['city'],'finalAt':data['final']['at']}
 report['rows'].append(row);save();print(json.dumps({'label':label,'advanceCpuMs':cpu,'advanceWallMs':wall,'finalHash':row['finalHash']}),flush=True)
 return row

def stats(values):
 med=statistics.median(values)
 return {'n':len(values),'median':med,'min':min(values),'max':max(values),'mad':statistics.median(abs(x-med) for x in values),'values':values}

try:
 run('reference','reference-cold-probe',True)
 for rep in range(a.repetitions):
  pair=[run(mode,f'{mode}-rep{rep+1}') for mode in (['reference','candidate'] if rep%2==0 else ['candidate','reference'])]
  assert pair[0]['initialHash']==pair[1]['initialHash'],'Initial canonical source differs'
  assert pair[0]['finalHash']==pair[1]['finalHash'],'Confirmed complete result differs'
  assert pair[0]['finalCity']==pair[1]['finalCity'],'Real consequences differ'
  # Full portable hash includes confirmed RNG, scheduler, all canonical counters and resources.
 report['status']='PASSED'
except BaseException as error:
 report['failure']=repr(error);save();raise
finally:
 report['endedAt']=dt.datetime.now(dt.timezone.utc).isoformat()
 report['summaries']=[]
 for mode in roots:
  rows=[r for r in report['rows'] if r['mode']==mode and not r['warmup']]
  report['summaries'].append({'mode':mode,'n':len(rows),**{key:stats([r[key] for r in rows]) for key in ['advanceCpuMs','advanceWallMs','processCpuMs','processWallMs','processMaxRssBytes']} } if rows else {'mode':mode,'n':0})
 output.write_text(json.dumps(report,indent=2)+'\n')
