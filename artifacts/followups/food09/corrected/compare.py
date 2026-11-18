#!/usr/bin/env python3
"""Compare the original and repaired phase 09 using confirmed metadata only."""
import argparse
import json
from pathlib import Path
import sys

REPO = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(REPO / 'tools/report'))
from phase09 import collect, reports  # noqa: E402


def paired_difference(original, corrected):
    return (
        corrected['needs']['storedHunger']['atLeast90'] * original['residents']
        - original['needs']['storedHunger']['atLeast90'] * corrected['residents']
    )


def hourly(row):
    return {
        'residents': row['residents'],
        'hungerAtLeast90': row['needs']['storedHunger']['atLeast90'],
        'meanStoredHunger': row['needs']['storedHunger']['mean'],
        'consumedUnitsSincePreviousHour': row['interval']['consumedFoodUnits'],
        'failedRoutineNotificationsSincePreviousHour': row['interval']['failedRoutineAttempts'],
    }


def daily(row, previous_consumed):
    metrics = row['metrics']
    return {
        'residents': metrics['residents'],
        'hungerAtLeast90': metrics['needs']['hungerAtLeast90'],
        'meanStoredHunger': metrics['needs']['meanHunger'],
        'cumulativeConsumedUnits': metrics['life']['consumed'],
        'cumulativeProducedUnits': metrics['life']['produced'],
        'consumedUnitsSincePreviousDay': metrics['life']['consumed'] - previous_consumed,
        'portableSha256': row['boundary']['portableSha256'],
        'evidence': row['evidence'],
    }


def timing(rows):
    def hour_in_cycle(row):
        hour = row['minuteOfDay'] // 60
        return hour + 24 if hour <= 7 else hour

    windows = [(7, 9), (11, 13), (17, 21), (21, 31)]
    return {
        f'{start % 24:02d}–{end % 24:02d}': sum(
            row['interval']['consumedFoodUnits']
            for row in rows
            if start < hour_in_cycle(row) <= end
        )
        for start, end in windows
    }


def run_summary(run, hours, report):
    manifest = run['manifest']
    final = hours[-1]
    counters = final['cumulative']
    residents = sum(row['residents'] for row in hours)
    severe = sum(row['needs']['storedHunger']['atLeast90'] for row in hours)
    return {
        'status': manifest['status'],
        'directory': run['directory'],
        'manifestSha256': run['manifestSha256'],
        'source': manifest['source'],
        'initialSha256': manifest['initialSha256'],
        'boundary': manifest['boundary'],
        'sampleSizeForIndividualTraces': run['auditConfig']['sampleSize'],
        'hourlyResidentSamples': residents,
        'hourlySevereSamples': severe,
        'residentWeightedHourlySevereShare': severe / residents,
        'residentWeightedHourlyMeanHunger': sum(
            row['needs']['storedHunger']['mean'] * row['residents'] for row in hours
        ) / residents,
        'finalHour': hourly(final),
        'finalCumulativeConsumedUnits': final['canonicalCounters']['life']['consumed'],
        'finalCumulativeProducedUnits': final['canonicalCounters']['life']['produced'],
        'consumedUnitsBySelectedWindow': timing(hours),
        'lastDayConsumedUnitsBySelectedWindow': timing(hours[-24:]),
        'routineNotifications': {
            k: counters[k] for k in (
                'completedRoutineAttempts', 'failedRoutineAttempts',
                'attributedRoutineConsumeNotifications', 'ambiguousConsumeNotifications',
            )
        },
        'canonicalRecoveryCounters': final['recovery']['canonical'],
        'travelCommands': counters['commandCounts']['mobility.travel'],
        'confirmedAdvanceCpuMs': report['confirmedTurnCpuMs'],
        'confirmedAdvanceWallMs': sum(turn['wallMs'] for turn in run['turns']),
        'confirmedAdvanceWallDistribution': report['confirmedTurnWall'],
        'allReportedEndedAttemptCpuMs': report['allEndedAttemptCpuMs'],
        'allReportedEndedAttemptWallMs': report['allEndedAttemptWallMs'],
        'reportedProcessLifetimeMaxRssBytes': report['observedLifetimeMaxRss'],
        'attemptsWithoutFinalTiming': sum(
            attempt.get('processCpu') is None for attempt in run['attempts']
        ),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--original', required=True, type=Path)
    parser.add_argument('--corrected', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    args = parser.parse_args()
    paths = (args.original.resolve(), args.corrected.resolve())
    output = args.output.resolve()
    if any(output.is_relative_to(path) for path in paths):
        raise ValueError('Output must not modify either input')
    original, corrected = [collect(path) for path in paths]
    mo, mc = original['manifest'], corrected['manifest']
    assert mo['config'] == mc['config']
    assert mo['initialSha256'] == mc['initialSha256']
    assert mo['startTime'] == mc['startTime'] and mo['targetTime'] == mc['targetTime']
    assert mo['status'] == mc['status'] == 'PASSED'
    for run, manifest in ((original, mo), (corrected, mc)):
        assert manifest['completedDays'] == 30 and manifest['boundary']['time'] == manifest['targetTime']
        assert len(run['blocks']) == 31 and len(run['hours']) == 721 and len(run['turns']) == 720
    for key in ('instrumentation', 'recovery', 'ctsEnabled', 'computationalCachesInstantiated',
                'journalInstantiated', 'nodeOptions', 'hourMinutes', 'memorySampleIntervalMs'):
        assert original['auditConfig'][key] == corrected['auditConfig'][key], key
    times = range(mo['startTime'] + 60, mo['targetTime'] + 1, 60)
    before, after = [[run['hours'][t] for t in times] for run in (original, corrected)]
    hourly_delta = [paired_difference(a, b) for a, b in zip(before, after, strict=True)]
    run_reports = reports([original, corrected])['endurance']['runs']
    data = {
        'config': mo['config'],
        'summary': {
            label: run_summary(run, hours, report) for label, run, hours, report in zip(
                ('original', 'corrected'), (original, corrected), (before, after), run_reports, strict=True
            )
        },
        'pairedHours': {
            'count': len(hourly_delta),
            'correctedSevereShareLower': sum(delta < 0 for delta in hourly_delta),
            'correctedSevereShareUnchanged': sum(delta == 0 for delta in hourly_delta),
            'correctedSevereShareHigher': sum(delta > 0 for delta in hourly_delta),
        },
        'daily': [],
        'hourly': [
            {'at': a['at'], 'minuteOfDay': a['minuteOfDay'], 'original': hourly(a), 'corrected': hourly(b)}
            for a, b in zip(before, after, strict=True)
        ],
        'notes': [
            'Single matched-seed trajectory per runtime; no uncertainty interval or multi-seed claim.',
            'Includes all valid 60-minute endpoints after the initial world; ratios use the actual number of residents at each endpoint.',
            'Consumption uses canonical life.consumed/interval units. Observer routine counts are diagnostic notifications, not certified unique actions.',
            'Clock windows describe open-left closed-right hourly intervals, e.g. 17–21 excludes the hour ending at 17:00.',
            'Performance is descriptive: processing epochs, contention and the size of the sampled actor panel differ. Wall-clock excludes the long gap between invocations.',
        ],
    }
    previous = [0, 0]
    for day in range(31):
        a, b = [daily(run['blocks'][day], previous[i]) for i, run in enumerate((original, corrected))]
        data['daily'].append({'day': day, 'original': a, 'corrected': b})
        previous = [r['cumulativeConsumedUnits'] for r in (a, b)]
    for label in ('original', 'corrected'):
        interval_sum = sum(row[label]['consumedUnitsSincePreviousHour'] for row in data['hourly'])
        daily_sum = sum(row[label]['consumedUnitsSincePreviousDay'] for row in data['daily'])
        assert interval_sum == daily_sum == data['summary'][label]['finalCumulativeConsumedUnits']
    with output.open('x') as stream:
        json.dump(data, stream, indent=2, ensure_ascii=False)
        stream.write('\n')


if __name__ == '__main__':
    main()
