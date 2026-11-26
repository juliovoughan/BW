#!/usr/bin/env python3
"""Fork a complete audit run to a longer target without reopening its parent."""

import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import uuid


def demand(value, reason):
    if not value:
        raise ValueError(reason)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def write_new_json(path, value):
    with path.open('x', encoding='utf-8') as destination:
        json.dump(value, destination, indent=2)
        destination.write('\n')
        destination.flush()
        os.fsync(destination.fileno())


def stable_tree(path):
    demand(path.is_dir() and not path.is_symlink(), f'Missing or linked audit directory: {path}')
    for child in path.rglob('*'):
        demand(not child.is_symlink() and (child.is_dir() or child.is_file()), f'Unverifiable audit path: {child}')


def extend(source, target, days):
    demand(source.is_dir() and not target.is_relative_to(source), 'Choose a distinct output outside the parent run')
    for candidate in [target, *target.parents]:
        marker = candidate / 'manifest.json'
        if marker.is_file():
            demand(not {'phase', 'implementationCommit', 'reports'} <= json.loads(marker.read_bytes()).keys(),
                   f'Existing phase evidence is immutable: {candidate}')
    locks = tuple(source.glob('run.lock*'))
    demand(not locks, 'The parent must have no worker or recovery lock')
    progress = source / 'progress.json'
    audit_path = source / 'audit09-config.json'
    demand(all(path.is_file() and not path.is_symlink() for path in (progress, audit_path)), 'Linked or absent run metadata')
    raw = progress.read_bytes()
    audit_raw = audit_path.read_bytes()
    parent, audit = json.loads(raw), json.loads(audit_raw)
    config, source_provenance, point = parent['config'], parent['source'], parent['boundary']
    workloads = {'phase11-audit-v1': ('phase10', 'phase11'), 'phase12-audit-v1': ('phase11', 'phase12')}
    demand(audit.get('workload') == config['workload']
           and config['workload'] in workloads.get(audit.get('version'), ()) and config['recovery'] == audit['recovery'],
           'Fork requires the Phase11 or Phase12 audit driver and a matched configuration')
    demand(parent.get('format') == 'blackwater-endurance' and parent.get('version') == 1 and parent['status'] == 'PASSED'
           and point['time'] == parent['targetTime'] == parent['startTime'] + config['durationMinutes']
           and parent['completedMinutes'] == config['durationMinutes'],
           'Fork requires a passed parent at its confirmed target')
    demand(days > parent['completedDays'] and days * 1440 + parent['startTime'] <= 2**53 - 1, 'Choose a later safe target day')
    demand(re.fullmatch(r'[0-9a-f-]{36}', parent['lastAttemptId']) and re.fullmatch(r'[0-9a-f-]{36}', parent['runId'])
           and re.fullmatch(r'[0-9a-f]{64}', source_provenance['runtimeSha256'])
           and re.fullmatch(r'[0-9a-f]{64}', point['commitId']) and re.fullmatch(r'[0-9a-f]{64}', point['portableSha256'])
           and re.fullmatch(r'[a-zA-Z0-9_-]{1,80}', point['slot']),
           'Invalid parent identity or checkpoint references')

    audit_dir, attempts_dir, checkpoints = (source / name for name in ('audit09', 'attempts', 'checkpoints'))
    for directory in (audit_dir, attempts_dir, checkpoints):
        stable_tree(directory)
    if (source / 'controllers').exists():
        stable_tree(source / 'controllers')
    ending = json.loads((attempts_dir / parent['lastAttemptId'] / 'ended.json').read_bytes())
    demand(ending['status'] == 'PASSED', 'Parent attempt has no matching passed record')
    slots = checkpoints / 'slots'
    active = slots / (point['slot'] + '.active')
    demand(active.read_text().strip() == point['commitId'], 'Parent checkpoint is no longer active')
    checkpoint = checkpoints / 'manifests' / point['commitId']
    demand(digest(checkpoint.read_bytes()) == point['commitId'], 'Parent checkpoint manifest hash differs')
    sidecar = json.loads((audit_dir / f"observer-{point['commitId']}.json").read_bytes())
    demand(sidecar['boundary'] == point and sidecar['state']['at'] == point['time'], 'Missing matching observer epoch')

    # Content-addressed blobs and manifests are only read or inserted by the
    # adapter. Copy pointers and logs to keep both runs independently writable.
    target.mkdir(parents=True, exist_ok=False)
    try:
        for name in ('audit09', 'attempts', 'controllers'):
            if (source / name).exists():
                shutil.copytree(source / name, target / name)
        (target / 'audit09-config.json').write_bytes(audit_raw)
        for name in ('blobs', 'manifests'):
            try:
                shutil.copytree(checkpoints / name, target / 'checkpoints' / name, copy_function=os.link)
            except shutil.Error as error:
                raise ValueError('Checkpoint directories must share a filesystem for immutable hard links') from error
        new_slots = target / 'checkpoints' / 'slots'
        new_slots.mkdir()
        for pointer in slots.glob('*.active'):
            shutil.copy2(pointer, new_slots / pointer.name)
        demand(not tuple(source.glob('run.lock*')) and progress.read_bytes() == raw and audit_path.read_bytes() == audit_raw
               and active.read_text().strip() == point['commitId'], 'Parent evidence changed during the fork')
        (target / 'fork-parent-progress.json').write_bytes(raw)
        at = datetime.now(timezone.utc).isoformat()
        resumed = {**parent, 'runId': str(uuid.uuid4()), 'updatedAt': at, 'status': 'INCOMPLETE',
                   'targetTime': parent['startTime'] + days * 1440,
                   'config': {**config, 'durationMinutes': days * 1440}}
        write_new_json(target / 'fork.json', {
            'version': 1, 'at': at, 'parentDirectory': str(source), 'parentRunId': parent['runId'],
            'parentManifestSha256': digest(raw), 'parentConfirmedBoundary': point,
            'forkRunId': resumed['runId'], 'targetDays': days, 'config': resumed['config'],
            'source': source_provenance, 'notes': 'Only the duration changes. The runner must reverify canonical bytes, RNG and scheduler when it resumes.',
        })
        write_new_json(target / 'progress.json', resumed)
        descriptor = os.open(target, os.O_RDONLY)
        try:
            os.fsync(descriptor)
        finally:
            os.close(descriptor)
    except BaseException:
        shutil.rmtree(target)
        raise
    return resumed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--directory', type=Path, required=True)
    parser.add_argument('--output-directory', type=Path, required=True)
    parser.add_argument('--days', type=int, required=True)
    args = parser.parse_args()
    source, target = args.directory.resolve(), args.output_directory.resolve()
    progress = extend(source, target, args.days)
    print(json.dumps({'status': progress['status'], 'runId': progress['runId'], 'directory': str(target),
                      'completedDays': progress['completedDays'], 'targetDays': args.days}))


if __name__ == '__main__':
    main()
