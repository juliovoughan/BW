#!/usr/bin/env python3
"""Archive Phase 09/10 endurance records without checkpoint or observer payloads."""

import argparse
import hashlib
import json
from pathlib import Path
import re
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from phase09 import collect


ATTEMPT_ID = re.compile(r'[a-f0-9-]{36}\Z')
RUN_GROUPS = ('attempts', 'audit09', 'controllers')
CHUNK_BYTES = 1024 * 1024


def stream_hash(stream, destination=None):
    digest = hashlib.sha256()
    size = 0
    while chunk := stream.read(CHUNK_BYTES):
        digest.update(chunk)
        size += len(chunk)
        if destination is not None:
            destination.write(chunk)
    return {'bytes': size, 'sha256': digest.hexdigest()}


def run_files(directory, include_incomplete):
    if (directory / 'run.lock').exists():
        raise ValueError(f'Run still has an ownership lock: {directory}')
    data = collect(directory)
    manifest = data['manifest']
    passed = manifest['status'] == 'PASSED' and manifest['boundary']['time'] == manifest['targetTime']
    if not passed and not include_incomplete:
        raise ValueError(f'Unfinished source requires --include-incomplete: {directory}')
    selected = [directory / 'progress.json', directory / 'audit09-config.json']
    for group in RUN_GROUPS:
        base = directory / group
        # Only immediate controller logs and records inside actual attempt trees.
        # In particular this never traverses checkpoints or observer-*.json.
        if group == 'controllers':
            selected += [path for path in base.iterdir() if path.is_file()] if base.exists() else []
        elif base.exists():
            for attempt in base.iterdir():
                if ATTEMPT_ID.fullmatch(attempt.name) and attempt.is_dir():
                    selected += [path for path in attempt.iterdir() if path.is_file()]
    provenance = {
        'directory': str(directory),
        'runId': manifest['runId'],
        'status': manifest['status'],
        'config': manifest['config'],
        'source': manifest['source'],
        'manifestSha256': data['manifestSha256'],
        'startTime': manifest['startTime'],
        'targetTime': manifest['targetTime'],
        'boundary': manifest['boundary'],
        'admittedAttempts': data['admitted'],
    }
    return selected, provenance


def zip_item(name):
    item = ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
    item.create_system = 3
    item.external_attr = 0o100644 << 16
    item.compress_type = ZIP_DEFLATED
    return item


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--directory', type=Path, action='append', required=True)
    cli.add_argument('--output', type=Path, required=True, help='New .zip path')
    cli.add_argument('--controller', type=Path, action='append', default=[], help='Optional external completion report or log')
    cli.add_argument('--include-incomplete', action='store_true', help='Include stopped, unfinished runs with a confirmed boundary')
    args = cli.parse_args()
    directories = sorted({path.resolve() for path in args.directory})
    if len(directories) != len(args.directory) or len({path.name for path in directories}) != len(directories):
        raise ValueError('Run directories must be distinct and have distinct names')
    output = args.output.resolve()
    sidecar = output.with_name(output.name + '.sha256')
    if any(output.is_relative_to(directory) for directory in directories):
        raise ValueError('Output must not modify input runs')
    for ancestor in output.parents:
        marker = ancestor / 'manifest.json'
        if marker.is_file() and {'phase', 'implementationCommit', 'reports'} <= json.loads(marker.read_bytes()).keys():
            raise ValueError(f'Existing phase evidence is immutable: {ancestor}')
    if output.exists() or sidecar.exists():
        raise FileExistsError('Choose a new ZIP path')
    sources, runs = {}, []
    for directory in directories:
        files, provenance = run_files(directory, args.include_incomplete)
        sources.update({f'{directory.name}/{path.relative_to(directory).as_posix()}': path for path in files})
        runs.append(provenance)
    for path in args.controller:
        if path.suffix not in ('.log', '.json') or path.name in {'progress.json', 'run.lock.json'}:
            raise ValueError(f'Expected a separate controller log or report: {path}')
        name = f'completion/{path.name}'
        if name in sources:
            raise ValueError(f'Duplicate controller archive name: {name}')
        sources[name] = path.absolute()
    for path in sources.values():
        if not path.is_file() or path.resolve() != path:
            raise ValueError(f'Expected a regular input without symlinks: {path}')
        if 'checkpoints' in path.parts or path.name.startswith('observer-'):
            raise ValueError(f'Checkpoint or observer payload supplied: {path}')

    output.parent.mkdir(parents=True, exist_ok=True)
    records = {}
    with ZipFile(output, 'x') as archive:
        try:
            for name, path in sorted(sources.items()):
                with path.open('rb') as source, archive.open(zip_item(name), 'w') as member:
                    records[name] = stream_hash(source, member)
            archive.writestr(zip_item('index.json'), json.dumps({
                'format': 'phase10-raw-endurance-v1',
                'runs': runs,
                'members': records,
                'notes': 'Raw logs may include unconfirmed tails and failed attempts. Only the manifest chain certifies progress. Checkpoints and observer resume state remain in the source directory.',
            }, indent=2) + '\n')
        except Exception:
            archive.close()
            output.unlink()
            raise
    with ZipFile(output) as archive:
        if archive.namelist() != [*records, 'index.json']:
            raise ValueError('Unexpected archive membership')
        for name, expected in records.items():
            with archive.open(name) as stored, sources[name].open('rb') as current:
                if stream_hash(stored) != expected or stream_hash(current) != expected:
                    raise ValueError(f'Archive or source changed: {name}')
    for directory, recorded in zip(directories, runs, strict=True):
        if (directory / 'run.lock').exists() or records[f'{directory.name}/progress.json']['sha256'] != recorded['manifestSha256']:
            raise ValueError(f'Run changed during archiving: {directory}')
    with output.open('rb') as archive, sidecar.open('x') as checksum:
        metadata = stream_hash(archive)
        checksum.write(f"{metadata['sha256']}  {output.name}\n")
    print(json.dumps({'archive': str(output), 'files': len(records), **metadata}))


if __name__ == '__main__':
    main()
