#!/usr/bin/env python3
"""Archive Phase 13 benchmark evidence and verify the three-day matrix."""

import argparse
import csv
import json
import shutil
from collections import defaultdict
from hashlib import sha256
from pathlib import Path
from statistics import median


VARIANTS = ('phase12', 'depth1', 'depth3', 'depth5')
CACHE_MODES = ('reset', 'disabled')
POPULATION, DAYS, TURN_MINUTES, RESET_MINUTES = 300, 3, 60, 120
TURNS = DAYS * 1440 // TURN_MINUTES


def load(path):
    return json.loads(path.read_text())


def save(path, report):
    path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')


def file_info(path):
    return {'bytes': path.stat().st_size, 'sha256': sha256(path.read_bytes()).hexdigest()}


def archive(source, destination):
    if destination.exists():
        assert file_info(source) == file_info(destination), f'Existing evidence differs: {destination}'
    else:
        shutil.copyfile(source, destination)
    return file_info(destination)


def stats(values):
    return {'min': min(values), 'median': median(values), 'max': max(values), 'sum': sum(values)}


def main_case(row):
    attribution = row['save']['attribution']
    assert sum(attribution['bytes'].values()) == attribution['totalBytes'] == row['save']['bytes']
    cache = row['cache']
    totals = row['totals']
    assert row['arpDiagnostics']['observedFailures'] + row['arpDiagnostics']['unattributedFailures'] == row['arp']['failures']
    return {
        'seed': row['seed'], 'variant': row['variant'], 'sourceDriver': 'planning-depth-comparison',
        'cpuMs': totals['cpuMs'], 'wallMs': totals['wallMs'], 'turnP95Ms': totals['turnP95Ms'],
        'turnMaxMs': totals['turnMaxMs'], 'peakRssBytes': row['memory']['processMaxRssBytes'],
        'sampledPeakHeapUsedBytes': row['memory']['sampled']['heapUsed'],
        'saveBytes': row['save']['bytes'], 'saveSha256': row['save']['sha256'],
        'saveIntentsTerminalBytes': attribution['bytes']['terminalIntents'],
        'saveIntentsLiveBytes': attribution['bytes']['liveIntents'],
        'saveExecutionBytes': attribution['bytes']['currentExecution'],
        'saveQueueAllBytes': attribution['queue']['fullSerializedContributionBytes'],
        'endpointQueueMeanPendingPerResident': row['queues']['lengths']['mean'],
        'endpointQueueMaxPendingPerResident': row['queues']['lengths']['max'],
        'endpointQueueStoredIntents': row['queues']['storedIntents'],
        'fullBrainEvaluations': row['actions']['fullReplans'], 'intentCompletions': row['actions']['intentsCompleted'],
        'plannedTrips': row['actions']['tripsPlanned'], 'acceptedTrips': row['actions']['tripsAccepted'],
        'physicalStarts': totals['physicalStarts'], 'residentHourObservations': totals['residentHours'],
        'criticalHungerHourObservations': totals['criticalHours'],
        'routineMeals': sum(row['food'][key] for key in ('pantryMeals', 'carriedMeals', 'immediateMeals')),
        'arpFailures': row['arp']['failures'], 'arpObservedFailures': row['arpDiagnostics']['observedFailures'],
        'cacheHits': cache['hits'] if cache else None, 'cacheMisses': cache['misses'] if cache else None,
        'cachePeakPayloadBytes': cache['peakResidentBytes'] if cache else None,
        'cacheEvictions': cache['evictions'] if cache else None,
        'cacheInvalidations': cache['invalidations'] if cache else None,
        'queueRebuilds': row['planner']['queueRebuilds'] if cache else None,
        'rebuildWallMs': row['planner']['rebuildMs'] if cache else None,
        'cacheDiskBytes': 0 if cache is not None else None,
    }


def cache_case(row):
    final = row['final']
    cache = final['cache']
    timing = row['timing']
    first = timing['firstTurnAfterBoundary']
    return {
        'seed': row['seed'], 'variant': row['mode'], 'sourceDriver': 'phase13-cache-reset',
        'cpuMs': timing['advanceCpuUs'] / 1000, 'wallMs': timing['advanceWallMs'],
        'turnP95Ms': timing['p95TurnMs'], 'turnMaxMs': timing['maxTurnMs'],
        'peakRssBytes': row['memory']['processMaxRss'], 'sampledPeakHeapUsedBytes': row['memory']['observedPeakHeap'],
        'saveBytes': final['bytes'], 'saveSha256': final['sha256'], 'physicalStarts': final['physicalStarts'],
        'residentHourObservations': final['residentObservations'],
        'criticalHungerHourObservations': final['criticalObservations'], 'arpFailures': final['arpFailures'],
        'cacheHits': cache['hits'], 'cacheMisses': cache['misses'], 'cachePeakPayloadBytes': cache['peakResidentBytes'],
        'cacheEvictions': cache['evictions'], 'cacheInvalidations': cache['invalidations'],
        'queueRebuilds': final['planning']['queueRebuilds'], 'rebuildWallMs': final['planning']['rebuildMs'],
        'cacheDiskBytes': 0, 'firstHourAfterBoundaryQueueRebuilds': first['queueRebuilds'],
        'firstHourAfterBoundaryRebuildWallMs': first['rebuildMs'],
        'rebuildsPerLogicalHourAfterBoundary': timing['rebuildsPerLogicalHourAfterBoundary'],
    }


def hourly_observations(row):
    observations = [(turn['elapsedMinutes'], turn['residents'], turn['critical']) for turn in row['turns']]
    assert [time for time, _, _ in observations] == list(range(TURN_MINUTES, DAYS * 1440 + 1, TURN_MINUTES))
    return observations


def verify(main, cache_reports, initial):
    identity = main['identity']
    seeds = identity['seeds']
    fingerprint = identity['runtimeSha256']
    assert len(set(seeds)) == len(seeds) == 5
    assert (identity['population'], identity['days'], identity['turnMinutes']) == (POPULATION, DAYS, TURN_MINUTES)
    assert main['status'] == initial['status'] == 'PASSED'
    assert all(report['source']['runtimeSha256'] == fingerprint for report in (main, *cache_reports, initial))
    assert len(main['rows']) == len(seeds) * len(VARIANTS)
    cases = {(row['seed'], row['variant']): row for row in main['rows']}
    assert set(cases) == {(seed, variant) for seed in seeds for variant in VARIANTS}
    assert all(row['status'] == 'PASSED' and row['population'] == POPULATION and row['days'] == DAYS and len(row['turns']) == TURNS for row in main['rows'])
    assert {row['seed'] for row in initial['cases']} == set(seeds)
    assert all(row['equal'] and row['hashes']['phase12'] == row['hashes']['phase13'] for row in initial['cases'])
    startup = {row['seed']: row['hashes']['phase13'] for row in initial['cases']}

    cache_cases = []
    for mode, report in zip(CACHE_MODES, cache_reports, strict=True):
        assert report['parameters'] == {'population': POPULATION, 'minutes': DAYS * 1440,
            'turnMinutes': TURN_MINUTES, 'resetAfterMinutes': RESET_MINUTES, 'planningLimit': 3}
        assert {row['seed'] for row in report['rows']} == set(seeds)
        assert len(report['rows']) == len(seeds) and all(len(row['runs']) == 1 for row in report['rows'])
        assert all(case['status'] == 'PASSED' and case['mode'] == mode and len(case['turns']) == TURNS
                   for group in report['rows'] for case in group['runs'])
        cache_cases.append({row['seed']: row['runs'][0] for row in report['rows']})

    results = []
    for seed in seeds:
        before = cases[seed, 'phase12']
        after = {variant: cases[seed, variant] for variant in VARIANTS[1:]}
        assert all(case['initial'] == before['initial'] for case in after.values())
        reset, disabled = (group[seed] for group in cache_cases)
        assert reset['initial'] == disabled['initial'] and reset['resetBoundary']['save'] == disabled['resetBoundary']['save']
        assert reset['resetBoundary']['at'] == disabled['resetBoundary']['at'] == 540
        assert reset['resetBoundary']['before']['entries'] > 0 and reset['resetBoundary']['after']['entries'] == 0
        assert reset['final']['cache']['resets'] == 1 and disabled['final']['cache']['hits'] == disabled['final']['cache']['writes'] == 0
        final = {variant: {key: case['save'][key] for key in ('sha256', 'bytes')} for variant, case in after.items()}
        final.update({case['mode']: {key: case['final'][key] for key in ('sha256', 'bytes')} for case in (reset, disabled)})
        assert len({(case['sha256'], case['bytes']) for case in final.values()}) == 1, seed
        depth3 = after['depth3']
        observations = hourly_observations(depth3)
        assert all(hourly_observations(case) == observations for case in (*after.values(), reset, disabled)), seed
        for case in (reset, disabled):
            assert case['final']['at'] == depth3['turns'][-1]['at'] == 4740
            assert case['final']['physicalStarts'] == depth3['totals']['physicalStarts']
            assert case['final']['residentObservations'] == depth3['totals']['residentHours']
            assert case['final']['criticalObservations'] == depth3['totals']['criticalHours']
            assert case['final']['arpFailures'] == depth3['arp']['failures']
        results.append({'seed': seed, 'initialNormalizedPhase12And13Sha256': startup[seed],
            'initialResetAndDisabledSave': reset['initial'], 'beforeResetAndDisabledSave': reset['resetBoundary']['save'],
            'sharedHourlyHungerAndResidentsSha256': sha256(json.dumps(observations, separators=(',', ':')).encode()).hexdigest(),
            'finalLogicalMinute': 4740, 'finalSaves': final, 'equal': True})
    return results


def aggregate(compact, full, keys):
    report = {}
    for variant in (*VARIANTS, *CACHE_MODES):
        rows = [case for case in compact if case['variant'] == variant]
        values = {key: stats([row[key] for row in rows]) for key in keys if all(isinstance(row.get(key), (int, float)) for row in rows)}
        hits = values.get('cacheHits', {}).get('sum', 0)
        misses = values.get('cacheMisses', {}).get('sum', 0)
        values['weightedCacheHitRate'] = hits / (hits + misses) if hits + misses else None
        values['criticalShareOfResidentHourObservations'] = values['criticalHungerHourObservations']['sum'] / values['residentHourObservations']['sum']
        if variant in VARIANTS:
            cases = [case for case in full if case['variant'] == variant]
            attributed = [case['save']['attribution']['bytes'] for case in cases]
            values['saveBytesByExclusiveCategory'] = {key: stats([case[key] for case in attributed]) for key in attributed[0]}
            reasons = defaultdict(lambda: defaultdict(float))
            for case in cases:
                for reason, counters in case['arpDiagnostics']['byReason'].items():
                    for key, value in counters.items():
                        if key != 'failurePercent':
                            reasons[reason][key] += value
            values['arpObservedByReason'] = {reason: dict(counts) for reason, counts in reasons.items()}
        report[variant] = values
    return report


def paired(main_rows, seeds):
    cases = {(row['seed'], row['variant']): row for row in main_rows}
    results = []
    for seed in seeds:
        before, after = (cases[seed, variant] for variant in ('phase12', 'depth3'))
        savings = before['save']['bytes'] - after['save']['bytes']
        results.append({'seed': seed, 'saveBytesRecovered': savings, 'saveReductionFraction': savings / before['save']['bytes'],
            'cpuChangeMs': after['totals']['cpuMs'] - before['totals']['cpuMs'],
            'physicalStartsChange': after['totals']['physicalStarts'] - before['totals']['physicalStarts']})
    return {'cases': results, 'medianSaveBytesRecovered': median(row['saveBytesRecovered'] for row in results),
        'medianSaveReductionFraction': median(row['saveReductionFraction'] for row in results)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--runs', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--initial', required=True, type=Path)
    parser.add_argument('--matrix-filename', default='planning-depth-comparison.json')
    parser.add_argument('--reset-filename', default='cache-reset-300-3d.json')
    parser.add_argument('--disabled-filename', default='cache-disabled-300-3d.json')
    parser.add_argument('--benchmark-log', default='bench.stdout.log')
    parser.add_argument('--pre-hardening-equivalence', type=Path)
    args = parser.parse_args()
    paths = [args.runs / name for name in (args.matrix_filename, args.reset_filename, args.disabled_filename)]
    matrix, reset, disabled = map(load, paths)
    equal = verify(matrix, (reset, disabled), load(args.initial))
    previous_evidence = None
    if args.pre_hardening_equivalence:
        previous = load(args.pre_hardening_equivalence)
        assert (previous['population'], previous['logicalDays']) == (POPULATION, DAYS)
        assert {row['seed']: row['finalSaves'] for row in previous['seeds']} == {row['seed']: row['finalSaves'] for row in equal}
        previous_evidence = {'sha256': file_info(args.pre_hardening_equivalence)['sha256'], 'equalFinalPhase13Runs': 25}
    journals = [path.with_name(path.name + '.cases.jsonl') for path in paths]
    for journal, executor in zip(journals, (matrix, reset, disabled), strict=True):
        header, *rows = [json.loads(line) for line in journal.read_text().splitlines()]
        if 'identity' in executor:
            assert header == executor['identity']
        else:
            assert header['driverSha256'] == executor['driverSha256'] and header['options'] == executor['parameters']
        assert rows == executor['rows']

    out = args.output
    out.mkdir(parents=True, exist_ok=True)
    names = ('planning-depth-comparison.json', 'cache-reset-300-3d.json', 'cache-disabled-300-3d.json')
    raw = {name: archive(path, out / name) for name, path in zip(names, paths, strict=True)}
    for name, journal in zip(names, journals, strict=True):
        filename = name + '.cases.jsonl'
        raw[filename] = archive(journal, out / filename)
    raw['benchmark.stdout.log'] = archive(args.runs / args.benchmark_log, out / 'benchmark.stdout.log')
    raw['matched-initial-state.json'] = archive(args.initial, out / 'matched-initial-state.json')

    compact = [main_case(row) for row in matrix['rows']]
    compact.extend(cache_case(case) for report in (reset, disabled) for group in report['rows'] for case in group['runs'])
    keys = list(dict.fromkeys(field for row in compact for field in row))
    with (out / 'comparison.csv').open('w', newline='') as stream:
        writer = csv.DictWriter(stream, fieldnames=keys, lineterminator='\n')
        writer.writeheader()
        writer.writerows(compact)
    identity = matrix['identity']
    save(out / 'cache-equivalence.json', {'status': 'PASSED', 'format': 'blackwater-phase13-cache-equivalence', 'version': 1,
        'runtimeSha256': identity['runtimeSha256'], 'population': POPULATION, 'logicalDays': DAYS, 'seeds': equal,
        'assertions': {'completePhase13Runs': 25, 'equalPairsAgainstDepth3': 20, 'seedsWithIdenticalFinalPortableSave': 5,
            'seedsWithIdenticalHourlyHungerAndResidents': 5, 'seedsMatchingAtStartupAndBeforeReset': 5}, 'sources': raw,
        **({'preHardeningComparison': previous_evidence} if previous_evidence else {}),
        'scope': 'Equivalência entre profundidades, limpeza em RAM com continuação e operação com orçamento zero. O armazenamento persistente tem testes de integração próprios.'})
    save(out / 'performance.json', {'format': 'blackwater-phase13-performance-summary', 'version': 1,
        'runtimeSha256': identity['runtimeSha256'],
        'scope': {'population': POPULATION, 'logicalDays': DAYS, 'uniqueSeeds': identity['seeds'], 'runs': len(compact),
            'mainVariants': VARIANTS, 'cacheVariants': CACHE_MODES, 'turnMinutes': TURN_MINUTES},
        'method': [
            'Um processo Node independente por variante e seed, amostrado em 72 avanços de uma hora lógica.',
            'Comparação pareada por seed. A mediana resume cinco cenários com uma medição por variante em cada cenário.',
            'CPU do processo medida durante os avanços, com custo dos observadores. O pico RSS inclui exportação e amostragem quando utilizadas pelo respetivo driver.',
            'O p95 de cada execução é calculado pelo driver sobre os 72 avanços. O agregado usa a mediana dos p95.',
            'As sondas de escala usam armazenamento de cache apenas em RAM. Bytes do cache contam a carga JSON. Disco, corrupção e reinício são exercitados em cenários de integração.',
            'O SHA final cobre o save portátil completo, incluindo o calendário e RNG. O ensaio de reset limpa o cache aos 120 minutos e continua no mesmo processo.',
            'A fome crítica é amostrada por residente ao fim de cada hora lógica. A viagem conta quando há primeiro progresso físico positivo.',
            'O limite solicitado termina antes do pico alimentar histórico do dia 4. A avaliação desse pico requer observações desse dia.',
        ], 'environment': {'main': matrix['environment'], 'reset': reset['environment'], 'disabled': disabled['environment']},
        'rawSources': raw, 'byVariant': aggregate(compact, matrix['rows'], keys),
        'phase12VsPhase13Depth3Paired': paired(matrix['rows'], identity['seeds'])})
    print(f'{len(compact)} cases and {len(equal)} exact hash groups verified.')


if __name__ == '__main__':
    main()
