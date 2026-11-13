#!/usr/bin/env python3
"""Aggregate confirmed Phase09 metadata. Never read checkpoint payloads or run worlds."""
import argparse
import csv
import hashlib
import json
import math
import os
import io
import tempfile
from pathlib import Path
from datetime import datetime, timezone

V1_METADATA_RUNTIME = '987fc8aba10ce96e98c08cc02b3205bef6b1c112e1edf9221f33d9e03f16dfa4'


def read(path, optional=False):
    try:
        return json.loads(path.read_text())
    except FileNotFoundError:
        if optional:
            return None
        raise


def get(value, path, default=None):
    for key in path.split('.'):
        if not isinstance(value, dict) or key not in value:
            return default
        value = value[key]
    return value


def stats(values):
    values = sorted(x for x in values if isinstance(x, (int, float)) and math.isfinite(x))
    if not values:
        return {'count': 0, 'mean': None, 'median': None, 'p95': None, 'p99': None, 'max': None}
    size = len(values)
    return {'count': size, 'mean': sum(values) / size,
            'median': (values[(size - 1) // 2] + values[size // 2]) / 2,
            'p95': values[min(size - 1, math.floor(size * .95))],
            'p99': values[min(size - 1, math.floor(size * .99))] if size >= 100 else None,
            'max': values[-1]}


def jsonl(path, tails=None):
    if path.exists():
        with path.open() as stream:
            while line := stream.readline():
                if not line.strip():
                    continue
                try:
                    yield json.loads(line)
                except json.JSONDecodeError:
                    if not line.endswith('\n') and not stream.read(1) and tails is not None:
                        tails.append(str(path)); break
                    raise


def collect(directory):
    directory = directory.resolve()
    manifest_path = directory / 'progress.json'
    original = manifest_path.read_bytes()
    manifest = json.loads(original)
    if manifest.get('format') != 'blackwater-endurance' or manifest.get('version') != 1:
        raise ValueError('Unsupported confirmed endurance manifest')
    attempts = directory / 'attempts'
    records = [(path.parent.name, path, read(path)) for path in sorted(attempts.glob('*/block-*.json'))]
    identity = ('commitId', 'slot', 'time', 'index', 'revision', 'portableBytes', 'portableSha256')
    boundary, seen, admitted, blocks = manifest['boundary'], set(), {}, {}
    while boundary:
        commit = boundary['commitId']
        if commit in seen:
            raise ValueError('Confirmed predecessor cycle')
        seen.add(commit)
        matches = [(owner, path, row) for owner, path, row in records
                   if all(row.get('boundary', {}).get(key) == boundary.get(key) for key in identity)]
        if not matches or len({owner for owner, _, _ in matches}) != 1:
            raise ValueError('Cannot identify a unique confirmed checkpoint owner')
        owner = matches[0][0]
        previous = get(read(attempts / owner / 'load.json', True) or {}, 'boundary')
        if previous is None and not any(candidate_owner == owner and row['boundary'].get('index') == 0 and row['boundary'].get('time') == manifest['startTime'] for candidate_owner, _, row in records):
            raise ValueError('Missing predecessor metadata for an attempt without its own initial boundary')
        start = previous['time'] if previous else manifest['startTime']
        end = boundary['time']
        if start > end:
            raise ValueError('Invalid confirmed attempt interval')
        admitted[owner] = {'from': start, 'to': end, 'includeStart': not previous}
        for candidate_owner, path, row in records:
            point = row['boundary']
            if candidate_owner != owner or not start <= point['time'] <= end or point['index'] > boundary['index']:
                continue
            day = (point['time'] - manifest['startTime']) / 1440
            if day.is_integer():
                if day in blocks and blocks[day]['boundary']['portableSha256'] != point['portableSha256']:
                    raise ValueError(f'Conflicting confirmed daily hashes at day {day}')
                blocks[day] = dict(row, attemptId=owner, evidence=str(path.relative_to(directory)))
        boundary = previous

    def accepts(owner, at):
        window = admitted.get(owner)
        return window and (at is None or at <= window['to'] and (at > window['from'] or window['includeStart'] and at == window['from']))

    hours, profiles, profile_windows, turns, memory, ignored, tails = {}, {}, [], [], [], 0, []
    for owner in sorted(admitted):
        audit = directory / 'audit09' / owner
        for row in jsonl(audit / 'hourly.jsonl', tails):
            if not accepts(owner, row.get('at')):
                ignored += 1
                continue
            at = row['at']
            key = [row.get('needs'), row.get('activity'), row.get('canonicalCounters'), get(row, 'recovery.canonical')]
            if at in hours:
                old = hours[at]
                if key != [old.get('needs'), old.get('activity'), old.get('canonicalCounters'), get(old, 'recovery.canonical')]:
                    raise ValueError(f'Conflicting confirmed hourly endpoint at {at}')
            else:
                hours[at] = row
        previous_profile_at = admitted[owner]['from']
        for row in jsonl(audit / 'performance.jsonl', tails):
            if accepts(owner, row.get('at')):
                if row['at'] < previous_profile_at:
                    raise ValueError('Profile windows are not monotonic within an attempt')
                window = dict(row, attemptId=owner, windowFrom=previous_profile_at, windowTo=row['at'], windowMinutes=row['at'] - previous_profile_at)
                profile_windows.append(window); previous_profile_at = row['at']
                if row.get('day') in blocks and row['boundary']['commitId'] == blocks[row['day']]['boundary']['commitId']:
                    profiles[row['day']] = window
        for row in jsonl(audit / 'turns.jsonl', tails):
            if accepts(owner, row.get('to')):
                turns.append(dict(row, attemptId=owner))
        for row in jsonl(audit / 'memory.jsonl', tails):
            for sample in row.get('samples', []):
                if accepts(owner, sample.get('logicalAt')):
                    memory.append(dict(sample, attemptId=owner))
    all_attempts = []
    for path in sorted(attempts.glob('*')):
        if path.is_dir() and not path.is_symlink():
            ended = read(path / 'ended.json', True)
            all_attempts.append(dict(ended or {'status': 'INCOMPLETE', 'note': 'No ended record; interruption cause unknown.'},
                                     attemptId=path.name, onConfirmedChain=path.name in admitted))
    if manifest_path.read_bytes() != original:
        raise ValueError('Progress changed during aggregation; rerun at a confirmed boundary')
    return {'directory': str(directory), 'manifest': manifest, 'manifestSha256': hashlib.sha256(original).hexdigest(),
            'admitted': admitted, 'blocks': blocks, 'hours': hours, 'profiles': profiles, 'turns': turns,
            'profileWindows': profile_windows, 'memory': memory, 'attempts': all_attempts, 'ignoredRows': ignored, 'incompleteDiagnosticTails': tails,
            'auditConfig': read(directory / 'audit09-config.json', True) or {},
            'controllers': [read(path) for path in sorted((directory / 'controllers').glob('*.json'))]}


def reports(collections):
    daily, hourly, persistence, performance, windows, memories, runs = [], [], [], [], [], [], []
    for data in collections:
        manifest = data['manifest']; run = manifest['runId']; population = manifest['config']['population']
        runtime = manifest.get('source', {}).get('runtimeSha256')
        legacy_attribution = runtime == V1_METADATA_RUNTIME
        common = {'runId': run, 'population': population, 'runtimeSha256': runtime}
        previous_produced, previous_consumed = None, None
        for day, block in sorted(data['blocks'].items()):
            boundary, metrics = block['boundary'], block.get('metrics', {})
            profile_record = data['profiles'].get(day, {})
            profile = profile_record.get('profile', {})
            covered_minutes = profile_record.get('windowMinutes')
            full_window = covered_minutes == (0 if day == 0 else 1440)
            observed = data['hours'].get(boundary['time'], {})
            produced, consumed = get(metrics, 'life.produced'), get(metrics, 'life.consumed')
            daily.append(dict(common, day=day, at=boundary['time'], attemptId=block['attemptId'], residents=metrics.get('residents'), jobs=metrics.get('jobs'),
                              meanHunger=get(metrics, 'needs.meanHunger'), hungerAtLeast90=get(metrics, 'needs.hungerAtLeast90'),
                              foodProducedDelta=produced - previous_produced if produced is not None and previous_produced is not None else None,
                              foodConsumedDelta=consumed - previous_consumed if consumed is not None and previous_consumed is not None else None,
                              retailBreadUnits=sum(m.get('bread', 0) for m in metrics.get('markets', [])), activeBusinesses=get(metrics, 'economy.statuses.operating'),
                              profileWindowMinutes=covered_minutes, profileCoversWholeDay=full_window,
                              cpuAdvanceMs=get(profile.get('phases', {}).get('engine.advance', {}), 'cpuMs') if full_window else None, wallAdvanceMs=get(profile.get('phases', {}).get('engine.advance', {}), 'wallMs') if full_window else None,
                              cpuCheckpointMs=get(profile, 'phases.checkpointMs.cpuMs') if full_window else None, cpuExportMs=get(profile, 'phases.hashAndExportMs.cpuMs') if full_window else None,
                              sampledPeakRss=get(profile, 'memory.sampledPeak.rss') if full_window else None, lifetimeMaxRss=get(profile, 'memory.processLifetimeMaxRssBytes'), endpointRss=get(block, 'memory.rss'),
                              portableBytes=boundary['portableBytes'], schedulerPending=block.get('schedulerPending'),
                              recovery=get(observed, 'recovery.canonical'), sha256=boundary['portableSha256']))
            previous_produced, previous_consumed = produced, consumed
            persistence.append(dict(common, day=day, boundary=boundary, checkpoint=block.get('checkpoint'),
                                    phaseCosts={key: value for key, value in profile.get('phases', {}).items() if key != 'engine.advance'},
                                    journal={'active': data['auditConfig'].get('journalInstantiated'), 'cost': None}, computationalCaches={'active': data['auditConfig'].get('computationalCachesInstantiated'), 'cost': None}))
            performance.append(dict(common, day=day, profile=profile))
        windows.extend(dict(common, **window) for window in data['profileWindows'])
        for at, row in sorted(data['hours'].items()):
            hourly.append(dict(common, at=at, elapsedMinutes=at - manifest['startTime'], day=(at - manifest['startTime']) / 1440,
                               residents=row.get('residents'), needs=row.get('needs'), activity=row.get('activity'), brains=row.get('brains'),
                               conflicts=row.get('conflicts'), interval=row.get('interval'), cumulative=row.get('cumulative'), recovery=row.get('recovery'),
                               canonicalConsumption={'intervalUnits': get(row, 'interval.consumedFoodUnits'), 'lifeTotalUnits': get(row, 'canonicalCounters.life.consumed')},
                               routineAttributionKnownMetadataBug=legacy_attribution,
                               routineAttribution='Heuristic notifications; canonical consumption is authoritative. ' + ('Known v1 defect: merchant-building IDs can misattribute paid consumes.' if legacy_attribution else 'This source is not the known v1 metadata-defect runtime; notification counts are still not certified unique actions.')))
        complete = manifest['boundary']['time'] == manifest['targetTime']
        if manifest['status'] == 'PASSED' and not complete:
            raise ValueError('PASSED manifest does not cover its target time')
        def total(path):
            values = [get(attempt, path) for attempt in data['attempts']]
            known = [value for value in values if isinstance(value, (int, float))]
            return sum(known) if known else None
        runs.append(dict(common, status=manifest['status'], complete=complete, completedDays=manifest['completedDays'],
                         targetDays=manifest['config']['durationMinutes'] / 1440, startTime=manifest['startTime'], targetTime=manifest['targetTime'], config=manifest['config'], source=manifest['source'],
                         directory=data['directory'], manifestSha256=data['manifestSha256'], boundary=manifest['boundary'],
                         dailyRows=len(data['blocks']), hourlyRows=len(data['hours']), ignoredRows=data['ignoredRows'],
                         admittedAttempts=data['admitted'], attempts=data['attempts'], controllers=data['controllers'], auditConfig=data['auditConfig'], incompleteDiagnosticTails=data['incompleteDiagnosticTails'],
                         allEndedAttemptCpuMs=total('processCpu.totalMs'), allEndedAttemptWallMs=total('elapsedMs'),
                         confirmedTurnCpuMs=sum(get(turn, 'cpu.totalMs', 0) for turn in data['turns']),
                         confirmedTurnWall=stats([turn.get('wallMs') for turn in data['turns']]),
                         confirmedTurnSummaryScope='All admitted turns of this one run; may include multiple process/executor epochs. Descriptive trajectory statistics, not a pooled benchmark.',
                         observedLifetimeMaxRss=stats([attempt.get('processMaxRssBytes') for attempt in data['attempts']])['max']))
        memories.append(dict(common, sampledStats={key: stats([sample.get(key) for sample in data['memory']]) for key in ['rss', 'heapUsed', 'heapTotal', 'external', 'arrayBuffers']},
                             lifetimeMaxRss=runs[-1]['observedLifetimeMaxRss'], endedAttemptGc=[{'attemptId': item['attemptId'], 'gc': item.get('gc')} for item in data['attempts']]))
    affected_runs = [data['manifest']['runId'] for data in collections if data['manifest'].get('source', {}).get('runtimeSha256') == V1_METADATA_RUNTIME]
    return {'endurance': {'runs': runs, 'diagnosticAnomalies': [{'id': 'ARP09-TELEMETRY-001', 'severity': 'MEDIUM',
            'status': 'CONFIRMED_V1_METADATA_CARDINALITY_BUG',
            'applicability': 'Known Phase09 v1 source limitation; not proof that every row is affected. Raw city-wide routine attribution differs from the independently verified focal hunger-delta helper.',
            'affectedRuntimeSha256': V1_METADATA_RUNTIME,
            'affectedRunIds': affected_runs,
            'evidence': ['artifacts/phases/phase-09/checks/observer-final.stdout.log', 'artifacts/phases/phase-09/checks/vitest-observer-final.json'],
            'subsystem': 'Frozen Phase08Observer single-actor attribution versus expanded Phase09 v1 metadata',
            'symptom': 'A paid meal emits NPC and merchant-building IDs; the frozen observer requires actorIds.length == 1, so it marks a real consume ambiguous/failed. EventBus FIFO ordering is preserved.',
            'authoritativeMetrics': ['interval.consumedFoodUnits', 'canonicalCounters.life.consumed', 'recovery.canonical.failures (all structured eligible action types combined)'],
            'unreliableAsUniqueActions': ['attributedRoutineConsumeNotifications', 'failedRoutineAttempts', 'completedRoutineAttempts', 'mealStoredHungerReductionTotal'],
            'scope': 'Diagnostic counter limitation; no inference of canonical resource loss, broken world integrity or global failed-action improvement.'}] if affected_runs else []}, 'daily-metrics': {'rows': daily}, 'hourly-needs': {'rows': hourly},
            'performance': {'rows': performance, 'profileWindows': windows}, 'memory': {'runs': memories}, 'persistence': {'rows': persistence}}


def atomic_text(destination, value):
    handle, temporary = tempfile.mkstemp(prefix='.phase09-', dir=destination.parent)
    try:
        with os.fdopen(handle, 'w') as stream:
            stream.write(value); stream.flush(); os.fsync(stream.fileno())
        os.replace(temporary, destination)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--directory', action='append', required=True)
    parser.add_argument('--output-directory', required=True)
    parser.add_argument('--scenarios')
    args = parser.parse_args()
    output = Path(args.output_directory).resolve()
    roots = [Path(path).resolve() for path in args.directory]
    if any(output.is_relative_to(root) for root in roots) or any(p.name in {f'phase-{n:02d}' for n in range(1, 9)} for p in [output, *output.parents]):
        raise ValueError('Output must not modify input runs or historical phase evidence')
    result = reports([collect(root) for root in roots])
    if args.scenarios:
        source = Path(args.scenarios)
        result['scenarios-summary'] = {'source': str(source), 'sourceSha256': hashlib.sha256(source.read_bytes()).hexdigest(),
            'rows': [{key: get(row, path) for key, path in {'population': 'population', 'scenario': 'scenario', 'recovery': 'recoveryEnabled', 'status': 'status',
                      'minutes': 'minutes', 'focalFailedMealAttempts': 'focal.failedMealAttempts', 'focalSuccessfulMeals': 'focal.successfulMeals', 'hunger': 'focal.hunger', 'cashCents': 'focal.cashCents', 'workplaceId': 'focal.workplaceId'}.items()} for row in read(source)['results']],
            'limitation': 'Controlled focal cases, not identical-workload CPU benchmarks; poverty can persist. The focal helper uses actual hunger changes and was independently verified for paid meals; it differs from the frozen city-wide single-actor attribution heuristic. These cases do not establish a general city-wide failure-rate improvement.'}
    notes = ['Metadata only: no checkpoint payload, world hydration, RNG or simulation calls.',
             'Daily/hourly endpoints use only the manifest-selected predecessor chain; unconfirmed tails and orphan branches are excluded.',
             'Day zero retains initialization persistence costs separately. Block stage/scheduler totals are cumulative and are not summed as daily costs.',
             'Partial profile windows are retained explicitly. Daily CPU and sampled peaks are unknown when the endpoint profile covers less than the whole logical day; no missing hours are interpolated.',
             'Scheduler/resolver/population attribution is overlapping wall time, not exclusive subsystem CPU. Raw turn quantiles use admitted samples.',
             ('MEDIUM ARP09-TELEMETRY-001 applies only to listed v1 run IDs: merchant buildings in actorIds violate the frozen observer single-actor assumption for paid meals; FIFO is intact.' if result['endurance']['diagnosticAnomalies'] else 'No input run has the known v1 metadata-cardinality runtime; that historical anomaly is not reported as an active defect in these runs.'),
             'Actual consumption uses canonical deltas. Raw city-wide attributed/failed notifications are not certified unique actions; the focal hunger-delta helper is separate and verified.',
             'All ended-attempt costs include failed/unselected work; process maxRSS includes initialization/load and possible unconfirmed tails.',
             'Memory samples may miss short synchronous peaks. Activation follows each run configuration; absent journal/CTS/BCCS costs are not zero-cost benchmarks.',
             'Hourly elapsedMinutes is computed from canonical time minus startTime; observer interval fields are not cumulative elapsed time.',
             'Unterminated diagnostic tails are retained as warnings; malformed complete lines reject aggregation. Run sources remain separate. Actual run costs sum all attempts; trajectory turn quantiles may span process/executor epochs and are not benchmark medians.']
    output.mkdir(parents=True, exist_ok=True)
    for name, value in result.items():
        atomic_text(output / (name + '.json'), json.dumps(dict(value, generatedAt=datetime.now(timezone.utc).isoformat(), toolSha256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(), methodology=notes), indent=2) + '\n')
    rows = result['daily-metrics']['rows']
    stream = io.StringIO()
    writer = csv.DictWriter(stream, fieldnames=list(rows[0]) if rows else ['runId', 'day'], lineterminator='\n')
    writer.writeheader(); writer.writerows({key: json.dumps(value, sort_keys=True) if isinstance(value, (dict, list)) else value for key, value in row.items()} for row in rows)
    atomic_text(output / 'daily-metrics.csv', stream.getvalue())
    lines = ['# Phase09 confirmed run data', '', *['- ' + note for note in notes], '', '| Population | Confirmed / target days | Status | Hourly points | Ended-attempt CPU ms | Max RSS bytes |', '|---:|---:|---|---:|---:|---:|']
    for run in result['endurance']['runs']:
        lines.append(f"| {run['population']} | {run['completedDays']} / {run['targetDays']} | {run['status']} | {run['hourlyRows']} | {run['allEndedAttemptCpuMs']} | {run['observedLifetimeMaxRss']} |")
    atomic_text(output / 'report-data.md', '\n'.join(lines) + '\n')
    print(json.dumps({'status': 'GENERATED', 'runs': len(roots), 'dailyRows': len(rows), 'output': str(output)}))


if __name__ == '__main__':
    main()
