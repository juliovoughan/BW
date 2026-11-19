import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

// Process protocol tests, without hydrating a world or consuming RNG.
const harness = String.raw`
import importlib.util, tempfile, pathlib, json, types, signal
from unittest.mock import patch
spec = importlib.util.spec_from_file_location('completion', 'tools/benchmark/phase09-complete.py')
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
def setup(root, day=7):
    directory = pathlib.Path(root) / 'run'; directory.mkdir()
    manifest = {'format':'blackwater-endurance','version':1,'runId':'frozen-world','config':{'seed':'same-seed','population':3000,'workload':'phase09','blockMinutes':1440,'durationMinutes':43200},'source':{'commit':'frozen-commit','runtimeSha256':'frozen-sha'},'startTime':420,'targetTime':43620,'initialSha256':'initial','boundary':{'time':420 + day*1440},'status':'INCOMPLETE','lastAttemptId':'previous'}
    save(directory/'progress.json', manifest)
    save(directory/'audit09-config.json', {'nodeOptions':'--max-old-space-size=5120'})
    save(directory/'attempts/previous/ended.json', {'status':'INCOMPLETE','stopReason':m.NORMAL_LIMIT})
    return directory, pathlib.Path(root)/'controller.json'
def save(path, value):
    path.parent.mkdir(parents=True,exist_ok=True); path.write_text(json.dumps(value))
def args(directory, output, wait='false'):
    return types.SimpleNamespace(directory=str(directory), output=str(output), wait_existing=wait)
def fake_worker(directory, modes=None, mutate=False, cancel=False):
    calls=[]; forwarded=[]
    class Fake:
        def __init__(self, command, **kwargs):
            self.pid=87654; self.returncode=None; self.signalled=False
            blocks=int(command[command.index('--max-blocks')+1]); calls.append(blocks)
            manifest=m.read(directory/'progress.json')
            status=(modes or [None])[min(len(calls)-1,len(modes or [None])-1)]
            at=min(manifest['targetTime'],manifest['boundary']['time']+blocks*1440)
            status=status or ('PASSED' if at==manifest['targetTime'] else 'INCOMPLETE')
            manifest.update(boundary={'time':at},status=status,lastAttemptId='attempt'+str(len(calls)))
            if mutate: manifest['source']['runtimeSha256']='changed'
            save(directory/'progress.json',manifest)
            save(directory/'attempts'/manifest['lastAttemptId']/'ended.json',{'status':status,'stopReason':m.NORMAL_LIMIT})
            report=directory/'controllers'/('controller'+str(len(calls))+'.json')
            save(report,{'status':status,'basis':'recorded mock supervisor result','signal':None})
            kwargs['stdout'].write((json.dumps({'reportPath':str(report)})+'\n').encode()); kwargs['stdout'].flush()
        def poll(self):
            if cancel and not self.signalled:
                self.signalled=True; signal.raise_signal(signal.SIGTERM)
            return 0 if not cancel or self.returncode is not None else None
        def wait(self): return 0
        def send_signal(self, signum): forwarded.append((self.pid,signum)); self.returncode=0
    return Fake,calls,forwarded
`;
function check(code: string) {
  const result = spawnSync('python3', ['-c', harness + '\n' + code], {
    encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  });
  expect(result.status, result.stderr || result.stdout).toBe(0);
}

describe('Phase09 metadata-only sequential completion controller', () => {
  it('selects the Phase11 worker for a matching versioned observer while preserving the manifest', () => check(String.raw`
with tempfile.TemporaryDirectory() as root:
    directory, output=setup(root,20)
    progress=m.read(directory/'progress.json')
    progress['config'].update(workload='phase11',recovery=True)
    save(directory/'progress.json',progress)
    save(directory/'audit09-config.json',{'version':'phase11-audit-v1','workload':'phase11','recovery':True,'nodeOptions':'--max-old-space-size=5120'})
    Fake,calls,_=fake_worker(directory)
    def worker(command,**kwargs):
        assert command[command.index('--worker-script')+1]=='phase11'
        return Fake(command,**kwargs)
    with patch.object(m.subprocess,'Popen',worker): assert m.run(args(directory,output))==0
    assert calls==[10] and m.read(output)['format']=='blackwater-phase11-completion'
    assert m.read(directory/'progress.json')['config']==progress['config']
`));
  it('chains bounded workers and confirms the real target without rounding partial days', () => check(String.raw`
with tempfile.TemporaryDirectory() as root:
    directory, output=setup(root,7.25)
    Fake,calls,_=fake_worker(directory)
    with patch.object(m.subprocess,'Popen',Fake): assert m.run(args(directory,output))==0
    report=m.read(output)
    assert calls==[10,10,3], calls
    assert report['status']=='PASSED' and report['completedDays']==30
    assert report['workers'][0]['fromTime']==420+7.25*1440
    assert all(pathlib.Path(row['stdoutPath']).exists() and pathlib.Path(row['stderrPath']).exists() for row in report['workers'])
    assert m.read(directory/'progress.json')['source']['runtimeSha256']=='frozen-sha'
`));
  it('requires a direct worker resume after a finished parent is forked to a longer target', () => check(String.raw`
with tempfile.TemporaryDirectory() as root:
    directory,output=setup(root,30)
    manifest=m.read(directory/'progress.json')
    manifest['config'].update(workload='phase11', recovery=True, durationMinutes=86400)
    manifest.update(targetTime=86820)
    save(directory/'progress.json',manifest)
    save(directory/'audit09-config.json',{'version':'phase11-audit-v1','workload':'phase11','recovery':True,'nodeOptions':'--max-old-space-size=5120'})
    save(directory/'fork.json',{'parentRunId':'passed-month','forkRunId':manifest['runId']})
    save(directory/'attempts/previous/ended.json',{'status':'PASSED'})
    frozen=(directory/'progress.json').read_bytes()
    with patch.object(m.subprocess,'Popen') as spawn:
        assert m.run(args(directory,output))==1; spawn.assert_not_called()
    report=m.read(output)
    assert report['status']=='INCOMPLETE' and report['completedDays']==30 and 'Resume the fork directly' in report['basis']
    assert (directory/'progress.json').read_bytes()==frozen
`));
  it('keeps inconsistent pass records incomplete', () => check(String.raw`
for manifest_status, attempt_status, day in [('PASSED','PASSED',29),('PASSED','INCOMPLETE',30),('INCOMPLETE','PASSED',30)]:
    with tempfile.TemporaryDirectory() as root:
        directory,output=setup(root,day)
        manifest=m.read(directory/'progress.json'); manifest['status']=manifest_status
        save(directory/'progress.json',manifest)
        save(directory/'attempts/previous/ended.json',{'status':attempt_status})
        with patch.object(m.subprocess,'Popen') as spawn:
            assert m.run(args(directory,output))==1; spawn.assert_not_called()
        assert m.read(output)['status']=='INCOMPLETE'
`));
  it('stops on timeout, failed outcomes and external interruption without retrying', () => check(String.raw`
for status in ['TIMED_OUT','FAILED_INTEGRITY','FAILED_RUNTIME','FAILED_OOM','EXTERNALLY_INTERRUPTED','NOT_RUN']:
    with tempfile.TemporaryDirectory() as root:
        directory,output=setup(root); Fake,calls,_=fake_worker(directory,[status])
        with patch.object(m.subprocess,'Popen',Fake): assert m.run(args(directory,output))==1
        assert calls==[10] and m.read(output)['status']==status
`));
  it('refuses changed configuration/source and unexplained prior termination', () => check(String.raw`
with tempfile.TemporaryDirectory() as root:
    directory,output=setup(root); Fake,calls,_=fake_worker(directory,mutate=True)
    with patch.object(m.subprocess,'Popen',Fake): assert m.run(args(directory,output))==1
    assert calls==[10] and 'identity changed' in m.read(output)['basis']
with tempfile.TemporaryDirectory() as root:
    directory,output=setup(root)
    save(directory/'attempts/previous/ended.json',{'status':'INCOMPLETE','stopReason':'Unexplained worker loss'})
    with patch.object(m.subprocess,'Popen') as spawn:
        assert m.run(args(directory,output))==1; spawn.assert_not_called()
`));
  it('waits for the verified existing owner before starting one bounded worker', () => check(String.raw`
with tempfile.TemporaryDirectory() as root:
    directory,output=setup(root,20); Fake,calls,_=fake_worker(directory)
    owners=iter([{'pid':42,'bootId':'boot','startTick':'100'},None,None])
    with patch.object(m,'owner',lambda _:next(owners)), patch.object(m.time,'sleep'), patch.object(m.subprocess,'Popen',Fake):
        assert m.run(args(directory,output,'true'))==0
    assert calls==[10]
`));
  it('preserves unverifiable locks, refuses input writes, and forwards cancellation to its exact child', () => check(String.raw`
with tempfile.TemporaryDirectory() as root:
    directory,output=setup(root); save(directory/'run.lock',{'pid':99999999,'bootId':'unknown','startTick':'0'})
    with patch.object(m.subprocess,'Popen') as spawn:
        assert m.run(args(directory,output,'true'))==1; spawn.assert_not_called()
    assert (directory/'run.lock').exists()
    try: m.run(args(directory,directory/'bad.json')); assert False
    except ValueError as error: assert 'input run evidence' in str(error)
with tempfile.TemporaryDirectory() as root:
    directory,output=setup(root); Fake,calls,forwarded=fake_worker(directory,cancel=True)
    with patch.object(m.subprocess,'Popen',Fake): assert m.run(args(directory,output))==1
    assert len(calls)==1 and forwarded==[(87654,signal.SIGTERM)]
    assert m.read(output)['status']=='EXTERNALLY_INTERRUPTED'
`));
});
