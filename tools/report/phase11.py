#!/usr/bin/env python3
"""Compare confirmed Phase10/11 runs using checkpoint metadata and hourly observations."""

import argparse
from pathlib import Path

from phase09 import atomic_text, collect, get, reports
from phase10 import confirmed_hours, csv_text, meal_summary, numeric, paired_hunger, write


def identity(run):
    manifest = run['manifest']
    return {'runId': manifest['runId'], 'workload': manifest['config']['workload'],
            'population': manifest['config']['population'], 'completedDays': manifest['completedDays'],
            'status': manifest['status']}


def records(run):
    return [
        {'day': day, 'at': block['boundary']['time'], **(get(run['profiles'].get(day, {}), 'household') or {})}
        for day, block in sorted(run['blocks'].items())
    ]


def sum_counters(target, values):
    for key, value in values.items():
        if not numeric(value) or value < 0:
            raise ValueError(f'Invalid additive counter {key}: {value}')
        target[key] = target.get(key, 0) + value


def travel_summary(run, hours):
    manifest = run['manifest']
    mobility = 'canonicalCounters.mobility'
    initial = get(run['hours'].get(manifest['startTime'], {}), mobility)
    endpoint = get(run['hours'].get(manifest['boundary']['time'], {}), mobility)
    canonical = ({key: endpoint[key] - initial[key] for key in ('journeysStarted', 'journeysArrived', 'journeysCancelled')}
                 if initial is not None and endpoint is not None else None)
    attributed_hours = [row for row in hours if get(row, 'household.travel') is not None]
    attribution = None
    if attributed_hours:
        purposes, starts, observed, covered = {}, {}, {}, {}
        for row in attributed_hours:
            trip = row['household']['travel']
            sum_counters(observed, trip['observed'])
            sum_counters(covered, trip['canonical'])
            sum_counters(starts, {key: trip[key] for key in ('dedicatedFoodStarts', 'consolidatedShopStarts', 'otherOrUnknownShopStarts')})
            for purpose, data in trip['byPurpose'].items():
                sum_counters(purposes.setdefault(purpose, {}), data)
        coverage = {key: all(row['household']['travel']['observed'][key] == row['household']['travel']['canonical'][key]
                             for row in attributed_hours) for key in ('started', 'arrived', 'cancelled')}
        attribution = {'hours': len(attributed_hours),
                       'wholeConfirmedRun': len(attributed_hours) * 60 == manifest['completedMinutes'],
                       'canonicalCountsDuringHours': covered, 'observedCounts': observed,
                       'exactCoverageAcrossHours': coverage,
                       'mismatchHours': [row['at'] for row in attributed_hours if not row['household']['travel']['exactCountCoverage']],
                       'byPurpose': purposes, **starts}
    return {**identity(run), 'CanonicalPersonalTravel': canonical, 'attribution': attribution,
            'limits': 'The canonical started counter records accepted person legs that enter transit, before the first position update. '
                      'Quotes, options, and rejected or discarded proposals never enter it. A leg cancelled before movement remains counted as accepted. '
                      'Attribution uses accepted person-journey notifications only. A consolidated trip may have two physical legs. '
                      'Dedicated food starts are shop legs from population and recovery without a food stop. Other shop sources are separate, '
                      'including markets used as job or training destinations. Historic data may have canonical totals only. '
                      'Arrived distances and elapsed times describe terminal legs, with cancellation progress separately. '
                      'Planned metres/minutes belong to accepted legs and may include journeys that remain open. '
                      'pendingStopsByDay counts retained stop metadata, including records that may no longer be executable.'}


def hunger_details(run, hours):
    manifest = run['manifest']
    boundary = manifest['boundary']['time']
    stats = get(run['hours'].get(boundary, {}), 'needs.storedHunger')
    return {**identity(run), 'endpoint': {'at': boundary, 'minuteOfDay': boundary % 1440, 'storedHunger': stats},
            'hours': [{'at': row['at'], 'minuteOfDay': row['at'] % 1440, 'residents': row['residents'],
                       'meanHunger': row['needs']['storedHunger']['mean'], 'p95Hunger': row['needs']['storedHunger']['p95'],
                       'hungerAtLeast90': row['needs']['storedHunger']['atLeast90'],
                       'foodConsumed': row['interval']['consumedFoodUnits'],
                       'foodPurchased': row['interval']['foodPurchasedUnits']}
                      for row in hours]}


def waste_summary(snapshot):
    if snapshot is None:
        return None
    waste = snapshot['wasteByGood']
    consumed = snapshot['consumed']
    return {'expiredUnits': sum(row['units'] for row in waste.values()),
            'expiredBookValueCents': sum(row['valueCents'] for row in waste.values()),
            'meanTrackedConsumedAgeMinutes': consumed['ageMinutes'] / consumed['units'] if consumed['units'] else None,
            **snapshot}


def paired(control, candidate, trips):
    result = paired_hunger(control, candidate)
    left = result['baselineRun']
    right = result['predictiveRun']
    for label in ('Lower', 'Equal', 'Higher'):
        result[f'phase11{label}CriticalHours'] = result.pop(f'phase10{label}CriticalHours')
    left_total = trips[left]['CanonicalPersonalTravel']
    right_total = trips[right]['CanonicalPersonalTravel']
    same_confirmed_endpoint = control['manifest']['boundary']['time'] == candidate['manifest']['boundary']['time']
    result['travel'] = {'matchedConfirmedEndpoint': same_confirmed_endpoint,
                        'baselineJourneysStarted': left_total['journeysStarted'] if left_total is not None else None,
                        'phase11JourneysStarted': right_total['journeysStarted'] if right_total is not None else None}
    result['travel']['changeInJourneyStarts'] = (right_total['journeysStarted'] - left_total['journeysStarted']
                                                   if same_confirmed_endpoint and left_total is not None and right_total is not None else None)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--directory', action='append', type=Path, required=True)
    parser.add_argument('--output-directory', type=Path, required=True)
    args = parser.parse_args()
    output = args.output_directory.resolve()
    roots = [path.resolve() for path in args.directory]
    if len(set(roots)) != len(roots):
        raise ValueError('List each input run once')
    if any(output.is_relative_to(root) for root in roots):
        raise ValueError('Output must not modify input runs')
    for parent in [output, *output.parents]:
        manifest = parent / 'manifest.json'
        if manifest.is_file():
            import json
            if {'phase', 'implementationCommit', 'reports'} <= json.loads(manifest.read_bytes()).keys():
                raise ValueError(f'Existing phase evidence is immutable: {parent}')
    runs = [collect(path) for path in roots]
    if any(run['manifest']['config']['workload'] not in ('phase10', 'phase11') for run in runs):
        raise ValueError('The report requires Phase10 or Phase11 workloads')

    output.mkdir(parents=True, exist_ok=True)
    for name, value in reports(runs).items():
        if name != 'hourly-needs':
            write(output / f'{name}.json', value)

    budgets, strategies, perishability, travel, hunger, economy, household, planners = [], [], [], [], [], [], [], []
    for run in runs:
        common = identity(run)
        hours, daily = list(confirmed_hours(run)), records(run)
        budgets.append({**common, 'days': [{'day': r['day'], 'budget': r.get('budgets')} for r in daily],
                        'actualObservedFoodPurchaseCents': sum(row['interval']['foodPurchaseCents'] for row in hours),
                        'limits': 'Checkpoint distribution of last evaluated plans. Some actors have not planned and some records may be stale. '
                                  'Projections are not transfers, current liquid cash or guaranteed payments.'})
        strategies.append({**common, 'days': [{'day': r['day'], 'strategy': r.get('strategies')} for r in daily],
                           'limits': 'Checkpoint distribution of last retained strategy, grouped by account balance in cents '
                                     'and employment at observation. Purchases are observed separately.'})
        perishability.append({**common, 'days': [{'day': r['day'], 'cumulative': waste_summary(r.get('shelfLife')),
                                                  'serializedComponentBytes': r.get('componentsJsonBytes')} for r in daily],
                              'limits': 'Book value follows lot acquisition/production bookkeeping. Destruction does not refund money. '
                                        'Actor detail and standalone JSON sizes are sampled only at the configured target. '
                                        'JSON size omits surrounding keys and checkpoint deduplication and is not heap attribution.'})
        travel.append({**travel_summary(run, hours), 'pendingStopsByDay': [
            {'day': r['day'], 'pendingStopRecords': get(r, 'trips.pendingStopRecords')} for r in daily]})
        hunger.append(hunger_details(run, hours))
        household.append({**common, **meal_summary(run)})
        economy.append({**common, 'initialTotals': run['manifest']['initialTotals'], 'days': [
            {'day': day, 'metrics': block['metrics'], 'marketHours': get(run['profiles'].get(day, {}), 'marketHours'),
             'mobility': get(run['hours'].get(block['boundary']['time'], {}), 'canonicalCounters.mobility'),
             'recovery': get(run['hours'].get(block['boundary']['time'], {}), 'recovery.canonical')}
            for day, block in sorted(run['blocks'].items())]})
        planner_totals, expiry_totals, measured = {}, {}, 0
        for row in hours:
            planner = get(row, 'household.planner')
            expiry = get(row, 'household.expiry')
            if planner is not None and expiry is not None:
                measured += 1
                sum_counters(planner_totals, planner)
                sum_counters(expiry_totals, expiry)
        planners.append({**common, 'measuredHours': measured, 'planner': planner_totals if measured else None,
                         'expiry': expiry_totals if measured else None,
                         'limits': 'In-runtime planner and expiry timings are elapsed wall time and may overlap other profiling. '
                                   'Process CPU and full-runtime latencies are reported independently.'})

    travel_by_run = {row['runId']: row for row in travel}
    pairs = [paired(a, b, travel_by_run) for a in runs if a['manifest']['config']['workload'] == 'phase10'
             for b in runs if b['manifest']['config']['workload'] == 'phase11'
             if all(a['manifest']['config'][key] == b['manifest']['config'][key]
                    for key in ('seed', 'population', 'durationMinutes'))
             and a['manifest']['startTime'] == b['manifest']['startTime']]
    for name, value in {
        'budgets': budgets, 'strategies': strategies, 'perishability': perishability,
        'travel-consolidation': travel, 'hunger': {'runs': hunger, 'comparisons': pairs},
        'economy': economy, 'household-food': household, 'planner-timings': planners,
    }.items():
        write(output / f'{name}.json', value)

    hunger_rows = [{'runId': run['runId'], 'workload': run['workload'], **hour}
                   for run in hunger for hour in run['hours']]
    atomic_text(output / 'hourly-hunger.csv', csv_text(hunger_rows, list(hunger_rows[0]) if hunger_rows else ['runId', 'at']))
    print(f'Reports generated for {len(runs)} confirmed trajectories and {len(pairs)} pairs in {output}')


if __name__ == '__main__':
    main()
