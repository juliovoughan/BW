#!/usr/bin/env python3
"""Sequential Phase09/10/11 resume controller; metadata only, never loads a world.

Requires a live process/environment. It does not promise automatic continuation
following environment shutdown. Existing checkpoints remain the recovery source.
"""
import argparse
import json
import math
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
import uuid
from datetime import datetime, timezone

NORMAL_LIMIT = 'Invocation block limit reached; explicit resume required'
ROOT = Path(__file__).resolve().parents[2]


def now():
    return datetime.now(timezone.utc).isoformat()


def read(path):
    return json.loads(Path(path).read_text())


def atomic(path, value):
    with tempfile.NamedTemporaryFile('w', dir=path.parent, delete=False) as stream:
        temporary = Path(stream.name)
        json.dump(value, stream, indent=2)
        stream.write('\n')
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temporary, path)
    descriptor = os.open(path.parent, os.O_RDONLY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def identity(manifest):
    return {key: manifest[key] for key in ('runId', 'config', 'source', 'startTime', 'targetTime', 'initialSha256')}


def owner(directory):
    path = directory / 'run.lock'
    if not path.exists():
        return None
    value = read(path)
    pid = value.get('pid')
    if type(pid) is not int or pid < 1 or not value.get('bootId') or not value.get('startTick'):
        raise ValueError('Unverifiable run.lock; manual investigation required; lock preserved')
    try:
        boot = Path('/proc/sys/kernel/random/boot_id').read_text().strip()
        stat = Path(f'/proc/{pid}/stat').read_text().rsplit(')', 1)[1].split()
        command = Path(f'/proc/{pid}/cmdline').read_bytes().decode().split('\0')
        args = dict(zip(command[command.index('--directory')::2], command[command.index('--directory') + 1::2]))
        valid = boot == value['bootId'] and stat[19] == value['startTick'] and stat[0] != 'Z'
        valid = valid and any(Path(arg).name in ('phase09-run.ts', 'phase10-run.ts', 'phase11-run.ts', 'phase12-run.ts') for arg in command) and Path(args['--directory']).resolve() == directory
        if not valid:
            raise ValueError('Stale or incompatible run.lock; lock preserved')
    except (OSError, KeyError, IndexError) as error:
        raise ValueError(f'Cannot verify live run.lock owner; lock preserved: {error}') from error
    return value


def admission(directory, manifest):
    end = read(directory / 'attempts' / manifest['lastAttemptId'] / 'ended.json')
    if 'PASSED' in (manifest['status'], end['status']):
        reached_target = manifest['boundary']['time'] == manifest['targetTime']
        if manifest['status'] == 'PASSED' and end['status'] == 'PASSED' and reached_target:
            return 'PASSED', 'Entire configured duration confirmed by the existing runner'
        if (manifest['status'] == 'INCOMPLETE' and end['status'] == 'PASSED'
                and manifest['boundary']['time'] < manifest['targetTime'] and (directory / 'fork.json').is_file()):
            return 'INCOMPLETE', 'The fork inherited a passed parent boundary. Resume the fork directly with the worker before using this controller.'
        return 'INCOMPLETE', 'Conflicting completion evidence: both records must pass at the configured target'
    if manifest['status'] != 'INCOMPLETE' or end['status'] != 'INCOMPLETE':
        status = end['status'] if end['status'] != 'INCOMPLETE' else manifest['status']
        return status, end.get('stopReason', 'Attempt did not end at a normal invocation limit')
    if end.get('stopReason') != NORMAL_LIMIT:
        return 'INCOMPLETE', 'Last attempt has no proven normal block-limit completion; not retried'
    return 'CONTINUE', NORMAL_LIMIT


def run(args):
    directory, output = Path(args.directory).resolve(), Path(args.output).absolute()
    # Resolve parents/files too, so symlink destinations cannot overwrite a run.
    if output.resolve().is_relative_to(directory) or output.parent.resolve().is_relative_to(directory):
        raise ValueError('Output must not modify input run evidence')
    for ancestor in [output.parent, *output.parent.parents, output.parent.resolve(), *output.parent.resolve().parents]:
        historical = ancestor / 'manifest.json'
        if historical.is_file() and {'phase', 'implementationCommit', 'reports'} <= read(historical).keys():
            raise ValueError(f'Phase evidence is immutable: {ancestor}')
    output.parent.mkdir(parents=True, exist_ok=True)
    if output.exists() or output.is_symlink():
        raise ValueError('Output already exists; choose a new report to preserve every controller attempt')
    # An exclusive adjacent lease prevents two controllers targeting this report.
    lease = output.with_name(output.name + '.lock')
    descriptor = os.open(lease, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    os.close(descriptor)
    report = {'format': 'blackwater-phase09-completion', 'version': 1, 'startedAt': now(), 'directory': str(directory), 'status': 'NOT_RUN', 'workers': [], 'waitedFor': None,
              'note': 'Metadata-only controller; no work continues when this process/environment ends. Stops on errors, cancellation, timeout and unexplained loss.'}
    child, cancelled = None, None

    def stop(signum, _frame):
        nonlocal cancelled
        cancelled = {'signal': signal.Signals(signum).name, 'at': now()}
        if child is not None and child.poll() is None:
            try:
                child.send_signal(signum)  # Exact owned supervisor PID; never signal wrappers.
            except ProcessLookupError:
                pass

    previous = {sig: signal.signal(sig, stop) for sig in (signal.SIGINT, signal.SIGTERM)}
    try:
        baseline = read(directory / 'progress.json')
        frozen = identity(baseline)
        audit = read(directory / 'audit09-config.json')
        workload = frozen['config']['workload']
        audit_drivers = {'phase09-audit-v1': ('phase09', ('phase09',)),
                         'phase10-audit-v1': ('phase10', ('phase09', 'phase10')),
                         'phase11-audit-v1': ('phase11', ('phase10', 'phase11')),
                         'phase12-audit-v1': ('phase12', ('phase11', 'phase12'))}
        driver, workloads = audit_drivers.get(audit.get('version', 'phase09-audit-v1'), ('', ()))
        if baseline.get('format') != 'blackwater-endurance' or baseline.get('version') != 1 or workload not in workloads:
            raise ValueError('Unsupported manifest; requires an existing Phase09/10/11/12 audit run')
        if driver != 'phase09':
            if audit.get('workload') != workload or audit.get('recovery') != frozen['config'].get('recovery'):
                raise ValueError(f'{driver} audit configuration differs from the workload')
            report.update(format=f'blackwater-{driver}-completion')
        report.update(identity=frozen, auditConfig=audit)
        environment = dict(os.environ, NODE_OPTIONS=audit['nodeOptions'])
        while True:
            manifest = read(directory / 'progress.json')
            if identity(manifest) != frozen or read(directory / 'audit09-config.json') != audit:
                raise ValueError('Source/configuration/run identity changed; refusing continuation')
            report.update(confirmedBoundary=manifest['boundary'], completedMinutes=manifest['boundary']['time'] - frozen['startTime'], completedDays=(manifest['boundary']['time'] - frozen['startTime']) / 1440, updatedAt=now())
            if cancelled:
                report.update(status='EXTERNALLY_INTERRUPTED', basis='Controller received an explicit signal', interruption=cancelled)
                break
            live = owner(directory)
            if live:
                if args.wait_existing != 'true':
                    raise ValueError('Known live worker exists; use --wait-existing true to wait without starting another world')
                if report['waitedFor'] is not None and live != report['waitedFor']:
                    raise ValueError('Existing worker owner changed unexpectedly; refusing competing continuation')
                report.update(waitedFor=live, status='INCOMPLETE', basis='Waiting for the verified existing worker')
                atomic(output, report)
                time.sleep(2)
                continue
            status, basis = admission(directory, manifest)
            report.update(status=status if status != 'CONTINUE' else 'INCOMPLETE', basis=basis)
            if status != 'CONTINUE':
                break
            remaining = manifest['targetTime'] - manifest['boundary']['time']
            if remaining <= 0:
                raise ValueError('Target reached without a PASSED attempt; manual investigation required')
            blocks = min(10, math.ceil(remaining / frozen['config']['blockMinutes']))
            token = uuid.uuid4().hex
            prefix = output.with_name(output.stem + '-' + token)
            command = ['node', '--import', 'tsx', 'tools/benchmark/phase07-endurance-supervisor.ts', '--worker-script', driver, '--directory', str(directory), '--resume', 'true', '--max-blocks', str(blocks), '--hard-timeout-ms', '7200000']
            record = {'command': command, 'cwd': str(ROOT), 'nodeOptions': environment['NODE_OPTIONS'], 'startedAt': now(), 'fromTime': manifest['boundary']['time'], 'maxBlocks': blocks, 'stdoutPath': str(prefix) + '.stdout.log', 'stderrPath': str(prefix) + '.stderr.log'}
            report['workers'].append(record)
            atomic(output, report)
            if cancelled:
                continue
            with open(record['stdoutPath'], 'xb') as stdout, open(record['stderrPath'], 'xb') as stderr:
                child = subprocess.Popen(command, cwd=ROOT, env=environment, stdout=stdout, stderr=stderr)
                record['pid'] = child.pid
                if cancelled and child.poll() is None:
                    child.send_signal(getattr(signal, cancelled['signal']))
                while child.poll() is None:
                    current = read(directory / 'progress.json')
                    if identity(current) == frozen:
                        report.update(confirmedBoundary=current['boundary'], completedMinutes=current['boundary']['time'] - frozen['startTime'], completedDays=(current['boundary']['time'] - frozen['startTime']) / 1440)
                    report['updatedAt'] = now()
                    atomic(output, report)
                    time.sleep(2)
                record.update(exitCode=child.wait(), endedAt=now())
                child = None
            if cancelled:
                report.update(status='EXTERNALLY_INTERRUPTED', basis='Controller signal forwarded to exact child PID; no restart', interruption=cancelled)
                break
            with open(record['stdoutPath'], 'rb') as stdout:
                stdout.seek(max(0, stdout.seek(0, 2) - 65536))
                last = json.loads(stdout.read().decode().splitlines()[-1])
            supervisor_path = Path(last['reportPath']).resolve()
            if supervisor_path.parent != directory / 'controllers':
                raise ValueError('Supervisor report path outside the configured run')
            supervisor = read(supervisor_path)
            record.update(supervisorReport=str(supervisor_path), status=supervisor['status'], basis=supervisor['basis'])
            if record['exitCode'] != 0 or supervisor['status'] not in ('INCOMPLETE', 'PASSED'):
                report.update(status=supervisor['status'] if supervisor['status'] != 'PASSED' else 'INCOMPLETE', basis=supervisor['basis'])
                break
            if supervisor.get('signal') or supervisor.get('forwarded') or supervisor.get('deadlineFiredAt'):
                raise ValueError('Supervisor reports interruption; no automatic retry')
            following = read(directory / 'progress.json')
            if following['boundary']['time'] <= record['fromTime']:
                raise ValueError('Worker made no confirmed progress; refusing retry loop')
            report['waitedFor'] = None
    except Exception as error:
        if child is not None and child.poll() is None:
            child.send_signal(signal.SIGTERM)
            child.wait()  # Existing supervisor preserves the worker's safe checkpoint.
        report.update(status='INCOMPLETE', basis=str(error), errorType=type(error).__name__)
    finally:
        try:
            current = read(directory / 'progress.json')
            if identity(current) == report.get('identity'):
                report.update(confirmedBoundary=current['boundary'], completedMinutes=current['boundary']['time'] - current['startTime'], completedDays=(current['boundary']['time'] - current['startTime']) / 1440)
        except (OSError, ValueError, KeyError):
            pass
        report.update(endedAt=now(), updatedAt=now())
        atomic(output, report)
        for sig, handler in previous.items():
            signal.signal(sig, handler)
        lease.unlink()
    print(json.dumps({'status': report['status'], 'basis': report.get('basis'), 'reportPath': str(output), 'completedDays': report.get('completedDays')}))
    return 0 if report['status'] == 'PASSED' else 1


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--directory', required=True)
    parser.add_argument('--output', required=True)
    parser.add_argument('--wait-existing', choices=('true', 'false'), default='false')
    sys.exit(run(parser.parse_args()))
