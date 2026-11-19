#!/usr/bin/env python3
"""Report observed food sources and paired hunger using manifest-confirmed metadata."""

import argparse
import csv
import io
import json
import math
from pathlib import Path

from phase09 import atomic_text, collect, get, reports


COUNTERS = (
    'forecasts', 'raisedPriority', 'forecastsCancelled', 'purchases',
    'purchasedUnits', 'storedUnits', 'carriedMeals', 'pantryMeals', 'immediateMeals', 'recoveryMeals',
    'provisionFailures', 'householdStockouts', 'arpTriggers', 'blockedChecks',
    'forecastMs', 'provisionMs', 'pantryMs',
)
HOURS = ((7, 9), (11, 13), (17, 21), (21, 7))


def confirmed_hours(run):
    """Month starts at 07:00; exclude the initial point and any partial hour."""
    start = run['manifest']['startTime']
    finish = run['manifest']['boundary']['time']
    previous = start
    for at, row in sorted(run['hours'].items()):
        if start < at <= finish and (at - start) % 60 == 0 and at - previous == 60:
            yield row
        previous = at


def numeric(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def proportion(numerator, denominator):
    return numerator / denominator if denominator else None


def meal_summary(run):
    hours = list(confirmed_hours(run))
    totals = {counter: 0 for counter in COUNTERS}
    failures = {}
    measured_hours = 0
    for row in hours:
        measurement = get(row, 'food.interval')
        if measurement is None:
            continue
        measured_hours += 1
        for counter in COUNTERS:
            value = measurement.get(counter)
            if not numeric(value) or value < 0:
                raise ValueError(f'Invalid {counter} at {row["at"]}')
            totals[counter] += value
        for reason, value in measurement.get('failureReasons', {}).items():
            if not numeric(value) or value < 0 or value % 1 != 0:
                raise ValueError(f'Invalid failure count {reason} at {row["at"]}')
            failures[reason] = failures.get(reason, 0) + value
    own = totals['carriedMeals'] + totals['pantryMeals']
    tracked = own + totals['immediateMeals']
    final_reserve = get(run['hours'].get(run['manifest']['boundary']['time'], {}), 'food.reserve')
    return {
        'runId': run['manifest']['runId'],
        'workload': run['manifest']['config']['workload'],
        'fullHourIntervals': len(hours), 'intervalsWithFoodInstrumentation': measured_hours,
        'canonicalFoodUnitsConsumed': sum(row['interval']['consumedFoodUnits'] for row in hours),
        'totals': totals if measured_hours else None,
        'failureReasons': failures if measured_hours else None,
        'trackedRoutineMeals': tracked if measured_hours else None,
        'ownedRoutineMealShare': proportion(own, tracked),
        'finalReserves': final_reserve,
        'limits': 'Share uses classified completed routine meals (carried + pantry + immediate). recoveryMeals is a subset of these meals and records a completed meal that closed a recovery objective. Other canonical consumption is reported separately. Only complete hours on the confirmed checkpoint chain are counted. CPU attribution is not inferred from inclusive food wall times.',
    }


def consumption_by_window(hours):
    windows = {}
    for start, end in HOURS:
        duration = (end - start) % 24
        rows = [row for row in hours if 1 <= (row['at'] // 60 - start) % 24 <= duration]
        critical = sum(row['needs']['storedHunger']['atLeast90'] for row in rows)
        observed = sum(row['residents'] for row in rows)
        windows[f'{start:02d}h–{end:02d}h'] = {
            'hours': len(rows), 'units': sum(row['interval']['consumedFoodUnits'] for row in rows),
            'residentObservations': observed, 'criticalResidentObservations': critical,
            'criticalFraction': proportion(critical, observed),
            'observedRoutineFailures': sum(row['interval']['failedRoutineAttempts'] for row in rows),
        }
    return windows


def paired_hunger(a, b):
    baseline = {row['at']: row for row in confirmed_hours(a)}
    predictive = {row['at']: row for row in confirmed_hours(b)}
    common = sorted(baseline.keys() & predictive.keys())
    m0, m1 = a['manifest'], b['manifest']
    keys = ('seed', 'population', 'durationMinutes', 'blockMinutes', 'turnMinutes', 'recovery')
    config_equal = all(m0['config'].get(key) == m1['config'].get(key) for key in keys)
    first_a, first_b = a['hours'][m0['startTime']], b['hours'][m1['startTime']]
    hours_a, hours_b = [baseline[t] for t in common], [predictive[t] for t in common]

    def summarize(hours):
        residents = sum(row['residents'] for row in hours)
        needs = [row['needs']['storedHunger'] for row in hours]
        return {
            'residentObservations': residents,
            'criticalResidentObservations': sum(row['atLeast90'] for row in needs),
            'criticalFraction': proportion(sum(row['atLeast90'] for row in needs), residents),
            'residentWeightedMeanHunger': proportion(sum((row['mean'] or 0) * row['count'] for row in needs), residents),
            'maximumStoredHunger': max((row['max'] for row in needs if row['max'] is not None), default=None),
            'mealsByWindow': consumption_by_window(hours),
            'canonicalFoodUnits': sum(row['interval']['consumedFoodUnits'] for row in hours),
            'observedFoodPurchases': sum(row['interval']['foodPurchases'] for row in hours),
            'observedFoodPurchasedUnits': sum(row['interval']['foodPurchasedUnits'] for row in hours),
            'observedFoodPurchaseCents': sum(row['interval']['foodPurchaseCents'] for row in hours),
            'observedRoutineFailures': sum(row['interval']['failedRoutineAttempts'] for row in hours),
            'observedInterruptedMeals': sum(row['interval']['interruptedRoutineAttempts'] for row in hours),
            'criticalWithCarriedFoodObservations': sum(row['conflicts']['hungryWithOwnedMeal'] for row in hours),
            'criticalShelteringObservations': sum(row['conflicts']['hungrySheltering'] for row in hours),
        }

    def critical_share(row):
        return proportion(row['needs']['storedHunger']['atLeast90'], row['residents'])

    values = [(critical_share(x), critical_share(y)) for x, y in zip(hours_a, hours_b)]
    return {
        'baselineRun': m0['runId'], 'predictiveRun': m1['runId'], 'matchingConfirmedHours': len(common),
        'matchingInitialResources': m0['initialTotals'] == m1['initialTotals'],
        'matchingInputControls': config_equal and m0['startTime'] == m1['startTime'],
        'matchingInitialWeather': same_observation(first_a.get('weather'), first_b.get('weather')),
        'matchingInitialEconomy': same_observation(get(a['blocks'].get(0, {}), 'metrics'), get(b['blocks'].get(0, {}), 'metrics')),
        'matchingInitialMarketHours': same_observation(get(a['profiles'].get(0, {}), 'marketHours'), get(b['profiles'].get(0, {}), 'marketHours')),
        'initialPortableHashes': [m0['initialSha256'], m1['initialSha256']],
        'phase10LowerCriticalHours': sum(x is not None and y is not None and y < x for x, y in values),
        'phase10EqualCriticalHours': sum(x is not None and y is not None and y == x for x, y in values),
        'phase10HigherCriticalHours': sum(x is not None and y is not None and y > x for x, y in values),
        'baseline': summarize(hours_a), 'predictive': summarize(hours_b),
        'limits': 'Paired temporal observations from deterministic trajectories are not independent trials. Workload is encoded in portable saves. Compare observed performance only with the actual runner configuration and contention in view.',
    }


def same_observation(a, b):
    return a == b if a is not None and b is not None else None


def csv_text(rows, fields):
    stream = io.StringIO(newline='')
    writer = csv.DictWriter(stream, fields)
    writer.writeheader()
    writer.writerows(rows)
    return stream.getvalue()


def write(path, value):
    atomic_text(path, json.dumps(value, ensure_ascii=False, allow_nan=False, indent=2) + '\n')


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--directory', action='append', required=True)
    cli.add_argument('--output-directory', type=Path, required=True)
    args = cli.parse_args()
    roots = [Path(directory).resolve() for directory in args.directory]
    if len(set(roots)) != len(roots):
        raise ValueError('List each input run once')
    output = args.output_directory.resolve()
    if any(output.is_relative_to(root) for root in roots):
        raise ValueError('Output must not modify input runs')
    for candidate in [output, *output.parents]:
        manifest = candidate / 'manifest.json'
        if manifest.exists():
            value = json.loads(manifest.read_text())
            if {'phase', 'implementationCommit', 'reports'} <= value.keys():
                raise ValueError(f'Existing phase evidence is immutable: {candidate}')
    runs = [collect(root) for root in roots]
    output.mkdir(parents=True, exist_ok=True)
    for name, result in reports(runs).items():
        if name != 'hourly-needs':
            write(output / f'{name}.json', result)

    hunger = []
    for run in runs:
        for at, row in sorted(run['hours'].items()):
            needs, projected = row['needs']['storedHunger'], row['needs']['projectedHunger']
            hunger.append({
                'runId': run['manifest']['runId'], 'workload': run['manifest']['config']['workload'],
                'at': at, 'minuteOfDay': at % 1440, 'residents': row['residents'],
                'meanHunger': needs['mean'], 'p95Hunger': needs['p95'], 'maxHunger': needs['max'],
                'hungerAtLeast70': needs['atLeast70'], 'hungerAtLeast90': needs['atLeast90'],
                'projectedHungerAtLeast90': projected['atLeast90'],
                'foodUnitsConsumed': row['interval']['consumedFoodUnits'],
                'foodPurchases': row['interval']['foodPurchases'],
                'foodPurchasedUnits': row['interval']['foodPurchasedUnits'],
                'failedRoutineMeals': row['interval']['failedRoutineAttempts'],
                'hungryWithCarriedMeal': row['conflicts']['hungryWithOwnedMeal'],
                'hungrySheltering': row['conflicts']['hungrySheltering'],
            })
    atomic_text(output / 'hourly-hunger.csv', csv_text(hunger, list(hunger[0]) if hunger else ['runId', 'at']))
    meals = []
    for run in runs:
        for row in confirmed_hours(run):
            metrics = get(row, 'food.interval')
            if metrics is None:
                continue
            count = metrics['carriedMeals'] + metrics['pantryMeals'] + metrics['immediateMeals']
            meals.append({
                'runId': run['manifest']['runId'], 'at': row['at'],
                'carried': metrics['carriedMeals'], 'pantry': metrics['pantryMeals'], 'immediate': metrics['immediateMeals'],
                'completedRecoverySubset': metrics['recoveryMeals'],
                'ownedShare': proportion(metrics['carriedMeals'] + metrics['pantryMeals'], count),
                'canonicalFoodUnitsConsumed': row['interval']['consumedFoodUnits'],
            })
    atomic_text(output / 'meal-sources.csv', csv_text(meals, list(meals[0]) if meals else ['runId', 'at']))
    summaries = [meal_summary(run) for run in runs]
    write(output / 'household-food.json', summaries)
    write(output / 'predictive-needs.json', [
        {key: row[key] for key in ('runId', 'workload', 'fullHourIntervals', 'intervalsWithFoodInstrumentation', 'totals', 'failureReasons')}
        for row in summaries
    ])
    write(output / 'economy.json', [
        {'runId': run['manifest']['runId'], 'initialTotals': run['manifest']['initialTotals'], 'days': [
            {'day': day, 'metrics': point['metrics'], 'marketHours': get(run['profiles'].get(day, {}), 'marketHours'),
             'mobility': get(run['hours'].get(point['boundary']['time'], {}), 'canonicalCounters.mobility')}
            for day, point in sorted(run['blocks'].items())
        ]} for run in runs
    ])
    write(output / 'arp.json', [
        {'runId': run['manifest']['runId'], 'days': [
            {'day': day, 'recovery': get(run['hours'].get(point['boundary']['time'], {}), 'recovery')}
            for day, point in sorted(run['blocks'].items())
        ]} for run in runs
    ])
    matching = [
        paired_hunger(a, b)
        for a in runs if a['manifest']['config']['workload'] == 'phase09'
        for b in runs if b['manifest']['config']['workload'] == 'phase10'
        if all(a['manifest']['config'][key] == b['manifest']['config'][key] for key in ('seed', 'population'))
    ]
    write(output / 'comparison.json', matching)
    print(json.dumps({'status': 'GENERATED', 'runs': len(runs), 'output': str(output)}))


if __name__ == '__main__':
    main()
