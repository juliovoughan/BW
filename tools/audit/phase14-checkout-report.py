"""Compare the two checkpoint-conditional Phase 14.1 checkout arms."""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path


def read_json(path):
    return json.loads(path.read_bytes())


def confirmed_rows(directory, chain, name):
    positions = {}
    for item in chain:
        attempt = item['attemptId']
        limit = item['hourlyBytes' if name == 'hourly' else 'eventBytes']
        start = positions.get(attempt, 0)
        assert limit >= start, 'Invalid offset in intervention chain'
        if limit > start:
            path = directory / 'attempts' / attempt / f'{name}.jsonl'
            assert path.stat().st_size >= limit
            with path.open('rb') as source:
                source.seek(start)
                while source.tell() < limit:
                    line = source.readline()
                    assert line.endswith(b'\n') and source.tell() <= limit
                    row = json.loads(line)
                    assert row.get('observedAt', row.get('at')) <= item['boundary']['time']
                    yield row
        positions[attempt] = limit


def study(root, arm, expected_end, prepared_digest):
    directory = root / arm
    progress = read_json(directory / 'progress.json')
    assert progress['status'] == 'PASSED'
    assert progress['preparedSha256'] == prepared_digest
    assert progress['boundary']['time'] == expected_end
    chain = progress['chain']
    assert chain[-1]['boundary'] == progress['boundary']
    assert [x['boundary']['index'] for x in chain] == list(range(1, len(chain) + 1))
    hours = list(confirmed_rows(directory, chain, 'hourly'))
    assert [row['at'] for row in hours] == list(range(3300, expected_end + 60, 60))
    rows = hours[1:]
    days = {}
    for day in range(3, 1 + ((expected_end - 420) // 1440)):
        start = 420 + (day - 1) * 1440
        sample = [row for row in rows if start < row['at'] <= start + 1440]
        assert len(sample) == 24
        critical = sum(row['needs']['storedHunger']['atLeast90'] for row in sample)
        residents = sum(row['residents'] for row in sample)
        fixed = sum(row['checkpointInitialCohort']['remainingResidentCritical'] for row in sample)
        fixed_denominator = sum(row['checkpointInitialCohort']['count'] for row in sample)
        days[str(day)] = dict(
            residentHours=residents, storedCriticalHours=critical, rate=critical / residents,
            storedMean=sum(row['needs']['storedHunger']['mean'] for row in sample) / len(sample),
            endCritical=sample[-1]['needs']['storedHunger']['atLeast90'],
            initialCohortCriticalHours=fixed, fixedCohortDenominator=fixed_denominator,
            initialCohortRate=fixed / fixed_denominator,
            consumedFoodUnits=sum(row['interval']['consumedFoodUnits'] for row in sample),
            producedFoodUnits=sum(row['interval']['producedFoodUnits'] for row in sample),
            firstProgress=sum(row['travelAndFood']['counters'].get('legsFirstPositiveProgress', 0) for row in sample),
            arpFailures=sum(row['recovery']['canonicalDelta'].get('failures', 0) for row in sample),
            repeatedArp=sum(row['recovery']['canonicalDelta'].get('repeated', 0) for row in sample),
        )
    sample = []
    effects = []
    event_counts, journeys = Counter(), Counter()
    for event in confirmed_rows(directory, chain, 'events'):
        channel, at = event['channel'], event['observedAt']
        if at <= 3300:
            continue
        day = max(3, (at - 420 + 1439) // 1440)
        event_counts[(day, channel)] += 1
        if channel == 'checkout-shadow' and event['differs'] and len(sample) < 8:
            sample.append(event)
        if channel == 'travel' and event['stage'] == 'first-positive-progress':
            journeys[(day, event['purpose'] or 'unknown')] += 1
        if channel == 'food-purchase':
            if sample and event['actorId'] == sample[0]['actorId'] and event['intentId'] == sample[0]['intentId'] and len(effects) < 8:
                effects.append(event)
            days[str(day)]['acceptedPurchases'] = days[str(day)].get('acceptedPurchases', 0) + 1
            days[str(day)]['acceptedUnits'] = days[str(day)].get('acceptedUnits', 0) + event['quantity']
    for day, values in days.items():
        values['firstProgressByPurpose'] = {purpose: n for (key, purpose), n in sorted(journeys.items()) if key == int(day)}
        values['unitsPerPurchase'] = values.get('acceptedUnits', 0) / values['acceptedPurchases'] if values.get('acceptedPurchases') else None
    return dict(
        arm=arm, progressFile=str(directory / 'progress.json'), runtime=progress['runtimeSha256'],
        initial=progress['initial'], final=progress['boundary'], checkpoints=[row['boundary'] for row in chain],
        checkoutCounts=progress['checkoutCounts'], daily=days, firstChangedQuotes=sample, effectsAtFirstChangedIntent=effects,
        eventCounts={f'{day}|{channel}': n for (day, channel), n in sorted(event_counts.items())},
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--directory', required=True, type=Path)
    parser.add_argument('--official-manifest', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    args = parser.parse_args()
    prepared_path = args.directory / 'prepared.json'
    prepared = read_json(prepared_path)
    digest = hashlib.sha256(prepared_path.read_bytes()).hexdigest()
    control = study(args.directory, 'control', prepared['targetAt'], digest)
    forecast = study(args.directory, 'forecast', prepared['targetAt'], digest)
    assert control['initial'] == forecast['initial']
    assert control['initial']['sha256'] == prepared['checkpoint']['sha256']
    official = read_json(args.official_manifest)['pairedArms']['phase12']
    official_hash = next(x['portableSha256'] for x in official['boundaries'] if x['time'] == prepared['targetAt'])
    control_matches = control['final']['portableSha256'] == official_hash
    assert control_matches, 'Intervention control drifted from operational Phase12 at the matched endpoint'
    a, b = control['firstChangedQuotes'][0], forecast['firstChangedQuotes'][0]
    first_match = all(a[name] == b[name] for name in ('at', 'actorId', 'intentId', 'marketId', 'witness', 'normal', 'forecast'))
    assert first_match, 'The first differing counterfactual quote lacks a common prior state'
    for endpoint, branch, quote_key in ((a, control, 'normal'), (b, forecast, 'forecast')):
        paid = next((event for event in branch['effectsAtFirstChangedIntent'] if event['at'] == endpoint['at']), None)
        expected = endpoint[quote_key]
        assert expected['ok'] and paid, f"{branch['arm']} did not settle the first divergent quote"
        assert paid['quantity'] == expected['quantity'] and paid['actualCostCents'] == expected['costCents']
    delta = {day: {key: forecast['daily'][day][key] - control['daily'][day][key]
                   for key in ('storedCriticalHours', 'rate', 'storedMean', 'endCritical', 'consumedFoodUnits',
                               'producedFoodUnits', 'firstProgress', 'arpFailures', 'repeatedArp', 'acceptedPurchases', 'acceptedUnits')}
             for day in control['daily']}
    result = dict(status='PASSED', preparedSha256=digest, exactPatch=prepared['patch'],
                  sameRestoredInitial=True, controlMatchesOfficialEndHash=control_matches, firstChangedQuoteSamePriorState=first_match,
                  rawDirectory=str(args.directory), control=control, forecast=forecast, treatedMinusControl=delta,
                  scope='Current runtime, single PNS checkout switch from the same historical Phase12 day2 checkpoint. Other Phase13 changes are absent.')
    with args.output.open('x', encoding='utf-8') as handle:
        json.dump(result, handle, ensure_ascii=False, indent=2)
        handle.write('\n')


if __name__ == '__main__':
    main()
