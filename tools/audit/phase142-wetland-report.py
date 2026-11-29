"""Render the verified Wetland focal replay without loading a simulation."""

import csv
import hashlib
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path


source, output, *continuation = (Path(arg) for arg in sys.argv[1:])
output.mkdir(parents=True, exist_ok=True)
assert len(continuation) <= 1


def read_trial(path):
    with path.open(encoding='utf-8') as file:
        rows = [json.loads(line) for line in file]
    header = rows[0]
    assert header['kind'] == 'source' and header.get('observation', 'observe') == 'observe'
    regional = [row for row in rows if row['kind'] == 'regional']
    focal = [row for row in rows if row['kind'] == 'wetland-hour']
    checks = [row for row in rows if row['kind'] == 'boundary-verified']
    errors = [row for row in rows if row['kind'] == 'boundary-mismatch']
    finish = next((row for row in rows if row['kind'] == 'completion'), None)
    assert len(regional) == 120 and checks[0]['at'] == header['start']['time']
    assert [row['at'] for row in checks] == list(range(header['start']['time'], checks[-1]['at'] + 1, 1440))
    if finish:
        assert finish['status'] == 'PASSED' and finish['at'] == checks[-1]['at'] and len(focal) == finish['hours']
    assert [row['at'] for row in focal] == list(range(header['start']['time'] + 60, focal[-1]['at'] + 1, 60))
    for row in focal:
        assert sum(row['categories'].values()) == row['critical']
    return dict(header=header, finish=finish, regional=regional, focal=focal, checks=checks, errors=errors,
                rawFile={'path': str(path), 'sha256': hashlib.sha256(path.read_bytes()).hexdigest(), 'bytes': path.stat().st_size})


trials = [read_trial(path) for path in [source, *continuation]]
header = trials[0]['header']
regional = trials[0]['regional']
checks = {}
verified_by_time = {}
provisional_by_time = {}
for trial in trials:
    assert trial['regional'] == regional and trial['header']['manifest'] == header['manifest']
    for check in trial['checks']:
        assert check['sha256'] == checks.get(check['at'], check)['sha256']
        checks[check['at']] = check
    for row in trial['focal']:
        if row['at'] <= trial['checks'][-1]['at']:
            verified_by_time[row['at']] = row
        else:
            provisional_by_time[row['at']] = row
focal = [row for _, row in sorted((provisional_by_time | verified_by_time).items())]
for row in focal:
    row['checkpointVerification'] = 'CONFIRMED' if row['at'] in verified_by_time else 'PROVISIONAL_HASH_NOT_MATCHED'
assert [row['at'] for row in focal] == list(range(header['start']['time'] + 60, focal[-1]['at'] + 1, 60))


def recovery(series):
    """Earliest peak endpoint, then a full 24 endpoints strictly after it."""
    peak = max(range(len(series)), key=lambda index: series[index]['rate'])
    peak_at = series[peak]['at']
    for first in range(peak + 1, len(series) - 23):
        window = series[first:first + 24]
        critical = sum(row['critical'] for row in window)
        residents = sum(row['residents'] for row in window)
        assert window[-1]['at'] - window[0]['at'] == 23 * 60
        if 10 * critical < residents:
            return dict(status='REACHED', peakAt=peak_at, windowStartAt=window[0]['at'], windowEndAt=window[-1]['at'],
                        hoursSincePeak=(window[-1]['at'] - peak_at) // 60, critical=critical, residentHours=residents)
    return dict(status='NOT_REACHED', peakAt=peak_at, peakRate=series[peak]['rate'], observedUntil=series[-1]['at'])


all_regions = []
regional_by_id = defaultdict(list)
for row in regional:
    weather = {weather['id']: weather for weather in row['weather']}
    for region, counts in sorted(row['regions'].items()):
        record = dict(day=row['day'], at=row['at'], region=region, residents=counts['residents'],
                      critical=counts['hungerAtLeast90'], rate=counts['hungerAtLeast90'] / counts['residents'],
                      meanHunger=counts['meanHunger'], householdNutrition=counts['householdNutrition'],
                      flood=weather[region]['flood'], weather=weather[region]['condition'])
        all_regions.append(record)
        regional_by_id[region].append(record)
with (output / 'regional-hourly.csv').open('x', encoding='utf-8', newline='') as file:
    writer = csv.DictWriter(file, all_regions[0].keys(), lineterminator='\n')
    writer.writeheader()
    writer.writerows(all_regions)


def classify_window(window):
    n = sum(row['critical'] for row in window)
    households = sum(row['residents'] for row in window)
    exclusive = Counter()
    flags = Counter()
    suspensions = Counter()
    live_suspensions = Counter()
    activities = Counter()
    freight_flows = Counter()
    counters = Counter()
    for row in window:
        exclusive.update(row['categories'])
        flags.update(row['flags'])
        suspensions.update(row['acceptedSuspensionsInPastHour'])
        live_suspensions.update(row['suspendedIntents'])
        activities.update(row['activity'])
        freight_flows.update({key: n for key, n in row['freight'].items() if key.endswith(('departedUnits', 'deliveredUnits'))})
        counters['floodAtLeastPoint60Hours'] += row['flood'] >= .6
        counters['floodAtLeastPoint65Hours'] += row['flood'] >= .65
        counters['stormHours'] += row['weather'] == 'storm'
        counters['noFreshLocalShelfStockHours'] += not any(good['fresh'] > 0 for shop in row['localStores'] for good in shop['goods'])
        counters['noFreshOpenLocalShelfStockHours'] += not any(shop['open'] and any(good['fresh'] > 0 for good in shop['goods']) for shop in row['localStores'])
        counters['noOpenFefoViableLocalShelfStockHours'] += not any(shop['open'] and shop['viableOffers'] for shop in row['localStores'])
        if row['externalLinks'] and all(link['blocked'] for link in row['externalLinks']):
            counters['allOutboundLinksBlockedHours'] += 1
            counters['someOutboundLinkRestoredByFloodOnlyProbeHours'] += any(not link['blockedWithoutLocalFlood'] for link in row['externalLinks'])
        if row['foreignSupplyAccess'] and not any(shop['routeFromRegionCentre'] for shop in row['foreignSupplyAccess']):
            counters['openViableStockOutsideButNoPhysicalRouteHours'] += 1
            counters['foreignStockAccessibleInFloodOnlyProbeHours'] += any(shop['routeWithoutLocalFlood'] for shop in row['foreignSupplyAccess'])
    assert sum(exclusive.values()) == n
    unresolved = exclusive['UNKNOWN_OR_MULTIPLE'] + exclusive['owned-food-execution-unresolved']
    return dict(hours=len(window), confirmedHours=sum(row['checkpointVerification'] == 'CONFIRMED' for row in window), critical=n, residentHours=households, rate=n / households,
                exclusive=dict(exclusive), classifiedEndpoints=n - unresolved, coverage=(n - unresolved) / n if n else None,
                unresolvedEndpoints=unresolved, overlappingFlags=dict(flags), activity=dict(activities),
                acceptedSuspensionInvocations=dict(suspensions), suspendedIntentHourEndpoints=dict(live_suspensions),
                freightFlowsCumulative=dict(freight_flows), hourlyConditionCounts=dict(counters))


category_fields = sorted(set().union(*(row['categories'] for row in focal)))
flag_fields = sorted(set().union(*(row['flags'] for row in focal)))
with (output / 'wetland-hourly-barriers.csv').open('x', encoding='utf-8', newline='') as file:
    fixed = ('day', 'at', 'residents', 'critical', 'flood', 'weather', 'checkpointVerification', 'physicalShelfFood', 'freshShelfFood', 'mealViableFefoShelfFood', 'physicalOutboundLinksOpen')
    writer = csv.DictWriter(file, fixed + tuple(f'category.{field}' for field in category_fields) + tuple(f'flag.{field}' for field in flag_fields), lineterminator='\n')
    writer.writeheader()
    for item in focal:
        writer.writerow({**{key: item[key] for key in fixed[:7]},
                         'physicalShelfFood': sum(good['physical'] for shop in item['localStores'] for good in shop['goods']),
                         'freshShelfFood': sum(good['fresh'] for shop in item['localStores'] for good in shop['goods']),
                         'mealViableFefoShelfFood': sum(good['validForMeal'] for shop in item['localStores'] for good in shop['viableOffers']),
                         'physicalOutboundLinksOpen': sum(not link['blocked'] for link in item['externalLinks']),
                         **{f'category.{field}': item['categories'].get(field, 0) for field in category_fields},
                         **{f'flag.{field}': item['flags'].get(field, 0) for field in flag_fields}})


def case_for(key):
    for row in focal:
        if key not in row['examples']:
            continue
        return {field: row[field] for field in ('at', 'day', 'checkpointVerification', 'flood', 'weather', 'localStores', 'externalLinks', 'freight')} | {'actor': row['examples'][key]}
    return None


wetland = regional_by_id['wetland']
flood_cleared = next((row['at'] for row in focal if row['day'] >= 4 and row['flood'] < .60), None)
reopened = next((row['at'] for row in focal if flood_cleared is not None and row['at'] >= flood_cleared
                 and any(shop['open'] and shop['viableOffers'] for shop in row['localStores'])
                 and any(not link['blocked'] for link in row['externalLinks'])), None)
summary = dict(status='PASSED' if len(verified_by_time) == len(focal) else 'PARTIAL', source=header,
               checkpointHashes=[row for _, row in sorted(checks.items())],
               attempts=[{key: trial[key] for key in ('header', 'finish', 'errors', 'rawFile')} for trial in trials],
               units={'regionalCoverage': 'all 120 official post-origin endpoints, region at canonical actor position',
                      'diagnosticCoverage': 'all critical Wetland endpoints in reported focal window',
                      'classificationCoverage': 'fraction of critical endpoints with an observed barrier or hazard at the endpoint; causal attribution of past hunger is NOT_VERIFIED',
                      'suspensions': 'unique accepted hook invocations within the hours and separate counts of still pending food/shop intentions at census time'},
               overall=classify_window(focal), days={str(day): classify_window([row for row in focal if row['day'] == day]) for day in sorted({row['day'] for row in focal})},
               recovery={'method': 'First complete 24-hour resident-weighted window strictly below 10% after earliest maximum hourly endpoint',
                         'regions': {name: recovery(series) for name, series in sorted(regional_by_id.items()) if len(series) == 120},
                         'localFloodBelowPoint60': flood_cleared, 'firstOpenFefoStockAndOutboundLinkAfterFlood': reopened,
                         'wetlandCriticalEndpointAfterFlood': next((row for row in wetland if row['at'] == flood_cleared), None)},
               selectedCases={key: case_for(key) for key in category_fields + ['observed-action-suspension']})
with (output / 'wetland-diagnosis.json').open('x', encoding='utf-8') as file:
    json.dump(summary, file, indent=2, ensure_ascii=False)
    file.write('\n')
print(json.dumps({'status': summary['status'], 'focalHours': len(focal), 'classified': summary['overall']['classifiedEndpoints'],
                  'critical': summary['overall']['critical'], 'report': str(output)}, ensure_ascii=False))
