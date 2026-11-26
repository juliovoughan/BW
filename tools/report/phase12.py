#!/usr/bin/env python3
"""Summarize Action Foundation measurements from the confirmed endurance chain."""

import argparse
import csv
import io
import json
from pathlib import Path

from phase09 import atomic_text, collect, get, reports, stats
from phase10 import confirmed_hours, meal_summary, paired_hunger, proportion, write
from phase11 import sum_counters, travel_summary


DAILY_COLUMNS = (
    'runId', 'workload', 'day', 'from', 'to', 'hourSamples', 'residentsAtEnd', 'storedMeanHungerAtEnd',
    'criticalResidentsAtEnd', 'residentObservations', 'criticalResidentObservations', 'criticalHungerFraction',
    'hungryWithOwnedMeal', 'hungryWithoutRegionalRetailFood', 'hungryCanAffordOpenRegionalFood',
    'retailNoStockRefusals', 'retailExpiredStockRefusals', 'retailBudgetRefusals',
    'acceptedTripLegs', 'physicalTripStarts', 'completedTripLegs', 'cancelledTripLegs', 'consumedFoodUnits',
    'carriedMeals', 'pantryMeals', 'arpFailures', 'meanLiveQueue', 'maxObservedLiveQueue', 'intentsCreated',
    'intentsSuspended', 'dependencyWakeups', 'planningPasses', 'advanceCpuMs', 'advanceWallMs', 'advanceWallP95Ms',
    'checkpointPortableBytes', 'checkpointSha256',
)


def daily_observations(run):
    """Each row covers 24 observed hours wholly inside the confirmed chain."""
    manifest = run['manifest']
    start = manifest['startTime']
    completed_days = (manifest['boundary']['time'] - start) // 1440
    turns = {row['to']: row for row in run['turns']}
    if len(turns) != len(run['turns']):
        raise ValueError('Conflicting turn boundaries in confirmed chain')

    def total(hours, path):
        values = [get(row, path) for row in hours]
        return sum(values) if all(isinstance(value, (int, float)) for value in values) else None

    for day in range(1, completed_days + 1):
        end = start + day * 1440
        at = range(end - 1380, end + 1, 60)
        if any(point not in run['hours'] or point not in turns or turns[point]['from'] != point - 60 for point in at):
            raise ValueError(f'Expected 24 aligned hourly samples and turns in confirmed day {day}')
        hours = [run['hours'][point] for point in at]
        daily_turns = [turns[point] for point in at]
        checkpoint = get(run['blocks'].get(day, {}), 'boundary', {})
        resident_observations = total(hours, 'needs.storedHunger.count')
        critical_observations = total(hours, 'needs.storedHunger.atLeast90')
        queued = total(hours, 'household.actions.queues.pendingResidents')
        queue_residents = total(hours, 'household.actions.queues.residents')
        queues = [get(row, 'household.actions.queues.lengths.max') for row in hours]
        latest = hours[-1]
        prior = run['hours'].get(end - 1440, {})
        previous_failures = get(prior, 'recovery.canonical.failures')
        latest_failures = get(latest, 'recovery.canonical.failures')
        yield {
            'runId': manifest['runId'], 'workload': manifest['config']['workload'], 'day': day,
            'from': end - 1440, 'to': end, 'hourSamples': len(hours),
            'residentsAtEnd': get(latest, 'needs.storedHunger.count'),
            'storedMeanHungerAtEnd': get(latest, 'needs.storedHunger.mean'),
            'criticalResidentsAtEnd': get(latest, 'needs.storedHunger.atLeast90'),
            'residentObservations': resident_observations, 'criticalResidentObservations': critical_observations,
            'criticalHungerFraction': proportion(critical_observations, resident_observations) if critical_observations is not None and resident_observations else None,
            'hungryWithOwnedMeal': total(hours, 'conflicts.hungryWithOwnedMeal'),
            'hungryWithoutRegionalRetailFood': total(hours, 'conflicts.hungryWithoutRetailFood'),
            'hungryCanAffordOpenRegionalFood': total(hours, 'conflicts.hungryCanAffordOpenFood'),
            'retailNoStockRefusals': total(hours, 'household.planner.retailNoStock'),
            'retailExpiredStockRefusals': total(hours, 'household.planner.retailExpiredStock'),
            'retailBudgetRefusals': total(hours, 'household.planner.retailBudgetRefusals'),
            'acceptedTripLegs': total(hours, 'household.travel.canonical.started'),
            'physicalTripStarts': total(hours, 'household.movement.startedMovement'),
            'completedTripLegs': total(hours, 'household.travel.canonical.arrived'),
            'cancelledTripLegs': total(hours, 'household.travel.canonical.cancelled'),
            'consumedFoodUnits': total(hours, 'interval.consumedFoodUnits'),
            'carriedMeals': total(hours, 'food.interval.carriedMeals'), 'pantryMeals': total(hours, 'food.interval.pantryMeals'),
            'arpFailures': latest_failures - previous_failures if latest_failures is not None and previous_failures is not None else None,
            'meanLiveQueue': proportion(queued, queue_residents) if queued is not None and queue_residents else None,
            'maxObservedLiveQueue': max(value for value in queues if value is not None) if all(value is not None for value in queues) else None,
            'intentsCreated': total(hours, 'household.actions.counters.intentsCreated'),
            'intentsSuspended': total(hours, 'household.actions.counters.intentsSuspended'),
            'dependencyWakeups': total(hours, 'household.actions.counters.dependencyWakeups'),
            'planningPasses': total(hours, 'household.actions.counters.fullReplans'),
            'advanceCpuMs': total(daily_turns, 'cpu.totalMs'), 'advanceWallMs': total(daily_turns, 'wallMs'),
            'advanceWallP95Ms': stats([row.get('wallMs') for row in daily_turns])['p95'],
            'checkpointPortableBytes': checkpoint.get('portableBytes'), 'checkpointSha256': checkpoint.get('portableSha256'),
        }


def run_summary(run):
    manifest = run['manifest']
    hours = list(confirmed_hours(run))
    end = run['hours'].get(manifest['boundary']['time'], {})
    measured_queues = [row for row in hours if get(row, 'household.actions.queues') is not None]
    queue_timeline = [{'at': row['at'], **get(row, 'household.actions.queues')} for row in measured_queues]
    lifecycle, measured_actions = {}, 0
    movement = [get(row, 'household.movement.startedMovement') for row in hours]
    for row in measured_queues:
        counters = get(row, 'household.actions.counters')
        if counters is not None:
            sum_counters(lifecycle, counters)
            measured_actions += 1
    travel = travel_summary(run, hours)
    profile_memory = [get(row, 'profile.memory', {}) for row in run['profileWindows']]
    return {
        'runId': manifest['runId'], 'workload': manifest['config']['workload'], 'population': manifest['config']['population'],
        'status': manifest['status'], 'completedMinutes': manifest['completedMinutes'],
        'targetMinutes': manifest['config']['durationMinutes'], 'source': manifest['source'], 'manifestSha256': run['manifestSha256'],
        'confirmedBoundary': manifest['boundary'], 'confirmedCompleteHours': len(hours),
        'actionCounters': lifecycle if measured_actions else None, 'hoursWithActionCounters': measured_actions,
        'queueSnapshots': queue_timeline, 'meanPendingIntentsPerResidentObservation': proportion(
            sum(row['pendingResidents'] for row in queue_timeline), sum(row['residents'] for row in queue_timeline)),
        'maxObservedQueueLength': max((row['lengths']['max'] for row in queue_timeline), default=None),
        'checkpointQueueBytes': [{ 'at': row['at'], 'bytes': get(row, 'household.actions.queues.queueJsonBytes') }
                                 for row in run['profileWindows'] if get(row, 'household.actions.queues.queueJsonBytes') is not None],
        'confirmedProfileMemory': {
            'processLifetimeMaxRssBytes': stats(get(memory, 'processLifetimeMaxRssBytes') for memory in profile_memory)['max'],
            'sampledPeakHeapUsedBytes': stats(get(memory, 'sampledPeak.heapUsed') for memory in profile_memory)['max'],
        },
        'trips': {**(travel['CanonicalPersonalTravel'] or {}),
                  'tripsStartedMovement': sum(movement) if movement and None not in movement else None,
                  'physicalMovementCoverageHours': sum(value is not None for value in movement)},
        'recovery': get(end, 'recovery.canonical'), 'endpointHunger': get(end, 'needs.storedHunger'), 'meals': meal_summary(run),
        'limits': 'Queue percentiles are per sampled boundary across residents. Queue JSON bytes exclude resident records, outer keys and checkpoint deduplication. Movement counts the first positive progress of an accepted leg, including arrival if it is the first progress. Only confirmed full-hour rows credit additive counters.',
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--directory', action='append', type=Path, required=True)
    parser.add_argument('--output-directory', type=Path, required=True)
    args = parser.parse_args()
    output = args.output_directory.resolve()
    roots = [directory.resolve() for directory in args.directory]
    if len(set(roots)) != len(roots) or any(output.is_relative_to(root) for root in roots):
        raise ValueError('Choose distinct source runs and an output outside them.')
    for parent in [output, *output.parents]:
        manifest = parent / 'manifest.json'
        if manifest.is_file() and {'phase', 'implementationCommit', 'reports'} <= json.loads(manifest.read_bytes()).keys():
            raise ValueError(f'Existing phase evidence is immutable: {parent}')
    runs = [collect(directory) for directory in roots]
    if any(run['manifest']['config']['workload'] not in ('phase11', 'phase12') for run in runs):
        raise ValueError('The report accepts Phase11 and Phase12 workloads.')
    pairs = []
    for baseline in runs:
        left = baseline['manifest']['config']
        if left['workload'] != 'phase11':
            continue
        for candidate in runs:
            right = candidate['manifest']['config']
            if right['workload'] != 'phase12' or not all(left.get(key) == right.get(key) for key in ('population', 'seed', 'durationMinutes', 'blockMinutes', 'turnMinutes', 'recovery')):
                continue
            pair = paired_hunger(baseline, candidate)
            for outcome in ('Lower', 'Equal', 'Higher'):
                pair[f'phase12{outcome}CriticalHours'] = pair.pop(f'phase10{outcome}CriticalHours')
            pairs.append(pair)
    stream = io.StringIO(newline='')
    writer = csv.DictWriter(stream, fieldnames=DAILY_COLUMNS, lineterminator='\n')
    writer.writeheader()
    for run in runs:
        writer.writerows(daily_observations(run))
    data = reports(runs)
    queues = {'runs': [run_summary(run) for run in runs], 'pairedObservations': pairs}
    output.mkdir(parents=True, exist_ok=True)
    for name in ('daily-metrics', 'performance', 'memory', 'persistence', 'endurance'):
        write(output / f'{name}.json', data[name])
    atomic_text(output / 'endurance-daily-observations.csv', stream.getvalue())
    write(output / 'queue-metrics.json', queues)
    print(f'Summarized {len(runs)} runs and {len(pairs)} comparable pairs in {output}')


if __name__ == '__main__':
    main()
