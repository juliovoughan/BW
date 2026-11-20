#!/usr/bin/env python3
"""Compare the three confirmed versions of one matched Phase 11 experiment."""

import argparse
import json
from pathlib import Path

from phase09 import atomic_text, collect, get, reports
from phase10 import confirmed_hours, csv_text, meal_summary, paired_hunger, write
from phase11 import sum_counters, travel_summary, waste_summary


def region_window(hours, start, end):
    totals = {}
    for row in hours:
        if not start < row['at'] <= end:
            continue
        for region, value in row['regions'].items():
            count = totals.setdefault(region, {'residentObservations': 0, 'criticalObservations': 0})
            count['residentObservations'] += value['residents']
            count['criticalObservations'] += value['hungerAtLeast90']
    return {region: {**count, 'criticalFraction': count['criticalObservations'] / count['residentObservations']
                     if count['residentObservations'] else None} for region, count in sorted(totals.items())}


def summarize(role, run, hours, reported, target):
    manifest = run['manifest']
    start = manifest['startTime']
    day = (target - start) // 1440
    endpoint = run['blocks'][day]
    hourly = run['hours'][target]
    profile = run['profiles'][day]
    planner, expiry, daily_observations = {}, {}, {}
    for row in hours:
        sum_counters(planner, get(row, 'household.planner') or {})
        sum_counters(expiry, get(row, 'household.expiry') or {})
        day_index = (row['at'] - start - 1) // 1440 + 1
        count = daily_observations.setdefault(day_index, {'residentHours': 0, 'criticalResidentHours': 0})
        count['residentHours'] += row['residents']
        count['criticalResidentHours'] += row['needs']['storedHunger']['atLeast90']
    daily = []
    for boundary_day, block in sorted(run['blocks'].items()):
        if boundary_day > day:
            break
        boundary, metrics = block['boundary'], block['metrics']
        at = boundary['time']
        waste = waste_summary(get(run['profiles'].get(boundary_day, {}), 'household.shelfLife'))
        daily_hours = daily_observations.get(boundary_day)
        fraction = daily_hours['criticalResidentHours'] / daily_hours['residentHours'] if daily_hours and daily_hours['residentHours'] else None
        daily.append({'role': role, 'day': int(boundary_day), 'at': at, 'residents': metrics['residents'],
                      'hungerMean': metrics['needs']['meanHunger'], 'hungerP95': metrics['needs']['hungerP95'],
                      'criticalAt07h': metrics['needs']['hungerAtLeast90'],
                      'criticalHourlyFraction': fraction,
                      'expiredUnits': waste['expiredUnits'] if waste else None,
                      'producedUnits': get(metrics, 'life.produced'), 'consumedUnits': get(metrics, 'life.consumed'),
                      'journeysStarted': get(run['hours'][at], 'canonicalCounters.mobility.journeysStarted'),
                      'arpFailures': get(run['hours'][at], 'recovery.canonical.failures'),
                      'portableBytes': boundary['portableBytes'], 'sha256': boundary['portableSha256']})
    return {
        'source': manifest['source'], 'status': manifest['status'], 'config': manifest['config'],
        'initialTotals': manifest['initialTotals'], 'initialSha256': manifest['initialSha256'],
        'boundary': endpoint['boundary'], 'endpointHunger': get(hourly, 'needs.storedHunger'),
        'endpointEconomy': get(endpoint['metrics'], 'economy'), 'endpointFoodLedger': get(endpoint['metrics'], 'life'),
        'endpointMobility': get(hourly, 'canonicalCounters.mobility'), 'endpointRecovery': get(hourly, 'recovery.canonical'),
        'regionalFirstEightDays': region_window(hours, start, start + 8 * 1440),
        'regionalWholeWindow': region_window(hours, start, target),
        'waste': waste_summary(get(profile, 'household.shelfLife')), 'serializedFoodComponents': get(profile, 'household.componentsJsonBytes'),
        'planner': planner or None, 'expiryEngine': expiry or None,
        'food': meal_summary(run) if target == manifest['boundary']['time'] else None,
        'travel': travel_summary(run, hours) if target == manifest['boundary']['time'] else None,
        'runPerformance': reported if target == manifest['boundary']['time'] else None,
        'lastCheckpointCosts': endpoint['stages'],
    }, daily


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for label in ('phase10', 'previous', 'candidate'):
        parser.add_argument(f'--{label}', required=True, type=Path)
    parser.add_argument('--output-directory', required=True, type=Path)
    parser.add_argument('--allow-partial', action='store_true')
    args = parser.parse_args()
    roots = dict(phase10=args.phase10.resolve(), previous=args.previous.resolve(), candidate=args.candidate.resolve())
    output = args.output_directory.resolve()
    if len(set(roots.values())) != 3 or any(output.is_relative_to(root) for root in roots.values()):
        raise ValueError('Use three distinct runs and a separate output directory')
    for parent in [output, *output.parents]:
        manifest = parent / 'manifest.json'
        if manifest.is_file() and {'phase', 'implementationCommit', 'reports'} <= json.loads(manifest.read_bytes()).keys():
            raise ValueError(f'Existing phase evidence is immutable: {parent}')
    runs = {label: collect(path) for label, path in roots.items()}
    manifests = [run['manifest'] for run in runs.values()]
    if [manifest['config']['workload'] for manifest in manifests] != ['phase10', 'phase11', 'phase11']:
        raise ValueError('Expected Phase10, previous Phase11 and candidate Phase11 runs')
    starts, horizons = {m['startTime'] for m in manifests}, {m['targetTime'] for m in manifests}
    if len(starts) != 1 or len(horizons) != 1:
        raise ValueError('Comparison requires the same logical start and target')
    start, target = starts.pop(), min(m['boundary']['time'] for m in manifests)
    complete = all(m['status'] == 'PASSED' and m['boundary']['time'] == m['targetTime'] for m in manifests)
    if not complete and not args.allow_partial:
        raise ValueError('Complete each run before publishing the whole interval')
    whole_day = start + ((target - start) // 1440) * 1440
    if target != whole_day:
        raise ValueError('The common checkpoint must be a full day boundary')
    pair10, pair11 = (paired_hunger(runs[label], runs['candidate']) for label in ('phase10', 'previous'))
    for pair in (pair10, pair11):
        if not all(pair[key] for key in ('matchingInputControls', 'matchingInitialResources', 'matchingInitialWeather',
                                         'matchingInitialEconomy', 'matchingInitialMarketHours')):
            raise ValueError('Compared runs differ in initial control conditions')
        if pair['matchingConfirmedHours'] != (target - start) // 60:
            raise ValueError('Missing confirmed hourly observations')
    performance = {r['runId']: r for r in reports(list(runs.values()))['endurance']['runs']}
    summaries, daily = {}, []
    for role, run in runs.items():
        common = [h for h in confirmed_hours(run) if h['at'] <= target]
        summaries[role], rows = summarize(role, run, common, performance[run['manifest']['runId']], target)
        daily.extend(rows)
    output.mkdir(parents=True, exist_ok=True)
    write(output / 'comparison.json', {'complete': complete, 'matchedHours': (target - start) // 60,
             'phase10VsCandidate': pair10, 'earlierPhase11VsCandidate': pair11, 'runs': summaries})
    atomic_text(output / 'daily-comparison.csv', csv_text(daily, list(daily[0])))
    print(f'Published {len(daily)} confirmed boundaries across {len(summaries)} trajectories')


if __name__ == '__main__':
    main()
