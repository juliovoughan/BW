#!/usr/bin/env python3
"""Read confirmed Phase14 evidence only; never load or advance an engine."""
import argparse
import collections
import csv
import hashlib
import json
import math
import os
import re
import tempfile
from datetime import datetime, timezone
from pathlib import Path

VERSION = 'phase14-food-analysis-v1'
REPO = Path(__file__).resolve().parents[2]
NUMERIC = (int, float)


def read(path):
    return json.loads(Path(path).read_bytes())


def sha(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def number(value):
    return value if isinstance(value, NUMERIC) and not isinstance(value, bool) and math.isfinite(value) else None


def stats(values):
    data = sorted(x for x in values if number(x) is not None)
    if not data:
        return dict(count=0, minimum=None, median=None, mean=None, p95=None, maximum=None)
    n = len(data)
    return dict(count=n, minimum=data[0], median=(data[(n-1)//2] + data[n//2])/2,
                mean=sum(data)/n, p95=data[min(n-1, math.floor(n*.95))], maximum=data[-1])


def get(value, path, default=None):
    for key in path.split('.'):
        if not isinstance(value, dict) or key not in value:
            return default
        value = value[key]
    return value


class Confirmed:
    """Equivalent sidecar/byte-offset contract to confirmedPhase14Evidence in TS."""
    def __init__(self, directory):
        self.directory = Path(directory).resolve()
        self.manifest_path = self.directory/'progress.json'
        self.manifest = read(self.manifest_path)
        m = self.manifest
        assert m['format'] == 'blackwater-endurance' and m['version'] == 1
        chain, seen, commit = [], set(), m['boundary']['commitId']
        while commit:
            assert re.fullmatch('[a-f0-9]{64}', commit), 'Invalid evidence commit'
            assert commit not in seen, 'Evidence predecessor cycle'
            seen.add(commit)
            path = self.directory/'diagnostics'/f'observer-{commit}.json'
            row = read(path)
            assert row['boundary']['commitId'] == commit
            assert row['sha256'] == row['boundary']['portableSha256']
            assert row['rowsThrough'] == row['boundary']['time']
            assert row['boundary']['index'] == m['boundary']['index']-len(chain)
            assert re.fullmatch('[a-f0-9-]{36}', row['attemptId'])
            assert all(isinstance(row[k], int) and row[k] >= 0 for k in ['hourlyBytes', 'eventBytes'])
            chain.append({k: row[k] for k in ['attemptId', 'boundary', 'sha256', 'rowsThrough', 'previousCommitId', 'hourlyBytes', 'eventBytes']}
                         | {'sidecarPath': str(path), 'sidecarSha256': sha(path)})
            commit = row['previousCommitId']
        assert len(chain) == m['boundary']['index']+1 and chain[0]['boundary'] == m['boundary']
        assert chain[-1]['boundary']['time'] == m['startTime']
        self.chain = list(reversed(chain))
        self.segments = []

    def rows(self, channel):
        assert channel in ['hourly', 'events']
        attempt, written, previous_time = None, 0, self.manifest['startTime']-1
        for boundary in self.chain:
            if attempt != boundary['attemptId']:
                attempt, written = boundary['attemptId'], 0
            limit = boundary['hourlyBytes' if channel == 'hourly' else 'eventBytes']
            assert limit >= written
            if limit == written:
                continue
            path = self.directory/'diagnostics'/attempt/f'{channel}.jsonl'
            assert path.stat().st_size >= limit, 'Confirmed evidence is truncated'
            digest, segment_start = hashlib.sha256(), written
            with path.open('rb') as source:
                source.seek(written)
                while source.tell() < limit:
                    offset = source.tell()
                    line = source.readline(limit-source.tell())
                    assert line and line.endswith(b'\n'), 'Confirmed evidence ends inside a row'
                    digest.update(line)
                    row = json.loads(line)
                    at = row.get('at') if channel == 'hourly' else row.get('observedAt')
                    assert isinstance(at, int) and previous_time <= at <= boundary['rowsThrough'], 'Evidence clock exceeds selected checkpoint'
                    previous_time = at
                    yield row, dict(attemptId=attempt, path=str(path), byteOffset=offset,
                                    eventSequence=row.get('eventSequence'), observedAt=at)
                assert source.tell() == limit
            self.segments.append(dict(path=str(path), start=segment_start, end=limit, sha256=digest.hexdigest()))
            written = limit

    def provenance(self):
        first = self.chain[0]
        initial = read(self.directory/'diagnostics'/first['attemptId']/'started.json')
        return dict(directory=str(self.directory), manifestSha256=sha(self.manifest_path),
                    runId=self.manifest['runId'], source=self.manifest['source'], configuration=self.manifest['config'],
                    initialNormalizedSha256=initial.get('normalizedInitialSha256'),
                    initialCanonicalSha256=self.manifest['initialSha256'], finalBoundary=self.manifest['boundary'],
                    diagnosticsConfig=read(self.directory/'diagnostics-config.json'),
                    confirmedBoundaries=[dict(boundary=x['boundary'], sidecarSha256=x['sidecarSha256']) for x in self.chain],
                    consumedEvidenceSegments=self.segments)


def day_of(at, start):
    # An event at the initial clock is executed by the first advance, after
    # the origin sample; it belongs to day1, not an invented pre-run day.
    return max(1, math.ceil((at-start)/1440))


def counter_add(target, values):
    for key, value in values.items():
        if number(value) is not None:
            target[key] += value


def compact_ref(ref, row):
    return dict(attemptId=ref['attemptId'], eventSequence=row.get('eventSequence'),
                observedAt=row.get('observedAt'), channel=row.get('channel'), stage=row.get('stage'),
                path=ref['path'], byteOffset=ref['byteOffset'])


def json_safe(value):
    if isinstance(value, collections.Counter):
        return dict(sorted(value.items(), key=lambda x: str(x[0])))
    if isinstance(value, dict):
        return {str(k): json_safe(v) for k, v in value.items()}
    if isinstance(value, (tuple, list)):
        return [json_safe(v) for v in value]
    return value


def analyse_arm(directory):
    source = Confirmed(directory)
    m, start = source.manifest, source.manifest['startTime']
    assert m['status'] == 'PASSED', f'{directory}: official report requires a completed arm'
    hours = list(source.rows('hourly'))
    expected = list(range(start, m['targetTime']+1, 60))
    assert [x['at'] for x, _ in hours] == expected, 'Hourly evidence must cover every endpoint once, including origin'
    days = int(m['config']['durationMinutes']/1440)
    assert days*1440 == m['config']['durationMinutes']
    daily = {day: dict(day=day, fromExclusive=start+(day-1)*1440, throughInclusive=start+day*1440,
                        residentHours=0, criticalResidentHours=0, weightedHunger=0.0, hourlySamples=0,
                        counters=collections.Counter(), conflicts=collections.Counter(), events=collections.Counter(),
                        purchaseQuantities=collections.Counter(), consumeByGood=collections.Counter(), purchaseByGood=collections.Counter(),
                        purchaseCostsCents=0, purchases=0, consumedUnits=0, productionUnits=0,
                        quoteQuantities=collections.Counter(), suspensionReasons=collections.Counter(),
                        observedMeals=0, storedHungerReductionSum=0.0, measuredHungerReductions=0)
             for day in range(1, days+1)}
    sampled = collections.defaultdict(list)
    for row, ref in hours:
        at = row['at']
        for actor in row.get('sampled', []):
            if actor.get('present'):
                sampled[actor['id']].append(dict(at=at, day=0 if at == start else day_of(at, start),
                    regionId=actor.get('regionId'), brain=actor.get('brain'), activity=actor.get('activity'),
                    needs=actor.get('needs'), carriedNutrition=actor.get('ownedNutrition'), cashCents=actor.get('cashCents'),
                    job=actor.get('job'), inTransit=actor.get('inTransit'), journey=actor.get('journey'),
                    observed=actor.get('observed'), evidence=dict(path=ref['path'], byteOffset=ref['byteOffset'])))
        if at == start:
            continue
        target = daily[day_of(at, start)]
        hunger = row['needs']['storedHunger']
        target['hourlySamples'] += 1
        target['residentHours'] += row['residents']
        target['criticalResidentHours'] += hunger['atLeast90']
        target['weightedHunger'] += hunger['mean'] * row['residents']
        counter_add(target['counters'], row['travelAndFood']['counters'])
        counter_add(target['conflicts'], row['conflicts'])
        target['productionUnits'] += row.get('interval', {}).get('producedFoodUnits', 0)
        if at == target['throughInclusive']:
            target['criticalResidentsAtEnd'] = hunger['atLeast90']
            target['residentCountAtEnd'] = row['residents']
            target['hungerMeanAtEnd'] = hunger['mean']
            target['lifeCountersAtEnd'] = row['canonicalCounters']['life']
            target['regionRowsAtEnd'] = row['regions']

    scores = []
    for actor_id, timeline in sampled.items():
        period = [r for r in timeline if r['day'] == min(4, days)]
        scores.append((sum(get(r, 'needs.hunger', 0) >= 90 for r in period),
                       max([get(r, 'observed.maximumMealGapMinutes', 0) for r in timeline] or [0]), actor_id))
    # Deterministic longitudinal diagnostic cases; this is not a random survey.
    chosen = [row[2] for row in sorted(scores, key=lambda x: (-x[0], -x[1], x[2]))[:8]]
    actor_events = {key: [] for key in chosen}
    actor_event_drops = collections.Counter()
    active = {}
    global_counts, reconciliation = collections.Counter(), collections.Counter()
    purchase_ids, receipt_payload = set(), {}
    receipts = dict(uniqueTransactions=0, uniqueCostCents=0, duplicateObservations=0, conflictingPayloads=[])
    budget_values = collections.defaultdict(list)
    checkout_context = collections.Counter()
    operation_cases = []
    operations_dropped = 0
    orphan_purchases = 0

    def finish_operation(key, op, summary):
        nonlocal operations_dropped
        at = summary['observedAt']; day = day_of(at, start); target = daily[day]
        q = summary.get('quotedQuantity')
        if number(q) is not None:
            target['quoteQuantities'][str(q)] += 1
        reason = summary.get('suspensionReason')
        if reason:
            target['suspensionReasons'][reason] += 1
        purchases = op.get('purchases', [])
        if summary.get('acceptedPurchases', 0) != len(purchases):
            reconciliation['summaryVsPurchaseNotificationMismatch'] += 1
        if purchases and number(q) is not None:
            quantity = sum(p['quantity'] for p in purchases)
            reconciliation['quoteAndAcceptedQuantityComparisons'] += 1
            if quantity != q:
                reconciliation['quoteAndAcceptedQuantityMismatch'] += 1
        before = op.get('before', {})
        evidence = before.get('evidence', {})
        market = evidence.get('market') or {}
        owned = evidence.get('ownedFood') or {}
        if before:
            checkout_context['sampledCheckoutContexts'] += 1
            if get(evidence, 'planningEvidence.knownMarket') is True:
                checkout_context['knownMarketAtCheckout'] += 1
            if get(evidence, 'planningEvidence.locallyObservedOffers', []):
                checkout_context['withExplicitObservedOffers'] += 1
            if get(evidence, 'planningEvidence.receivedMarketReports', []):
                checkout_context['withReceivedMarketReports'] += 1
            if get(evidence, 'planningEvidence.plannedPurchases', []):
                checkout_context['withPendingPurchaseIntents'] += 1
            for location in ['carried', 'pantry']:
                for lot in owned.get(location, []):
                    if number(lot.get('freshUnits')) is not None and lot['freshUnits'] > 0:
                        checkout_context[f'{location}FreshFoodContexts'] += 1
                        if number(lot.get('firstExpiryAt')) is not None:
                            budget_values[f'{location}FirstExpiryRemainingMinutes'].append(lot['firstExpiryAt']-at)
            for good in market.get('goods', []):
                if number(good.get('freshUnits')) is not None and good['freshUnits'] > 0:
                    budget_values['marketFreshUnitsPerObservedOffer'].append(good['freshUnits'])
                    if number(good.get('firstExpiryAt')) is not None:
                        budget_values['marketFirstExpiryRemainingMinutes'].append(good['firstExpiryAt']-at)
        interest = before and (day == 4 or summary.get('suspensionReason') or any(p.get('quantity', 0) >= 3 for p in purchases))
        if interest and len(operation_cases) < 48:
            operation_cases.append(dict(key=key, day=day, actorId=summary['actorId'], intentId=summary.get('intentId'),
                operationId=summary['operationId'], marketId=summary.get('marketId'), before=before or None,
                budgetCalls=op.get('budgets', []), quotes=op.get('quotes', []), purchases=purchases,
                summary=summary, evidence=op.get('refs', [])))
        elif interest:
            operations_dropped += 1

    for row, ref in source.rows('events'):
        at, channel = row['observedAt'], row.get('channel')
        assert start <= at <= m['boundary']['time']
        day = day_of(at, start); target = daily[day]
        global_counts[channel] += 1; target['events'][channel] += 1
        actor_id = row.get('actorId')
        if actor_id in actor_events and channel.startswith('food-'):
            if len(actor_events[actor_id]) < 256:
                actor_events[actor_id].append(dict(event=row, evidence=compact_ref(ref, row)))
            else:
                actor_event_drops[actor_id] += 1
        operation_id = row.get('operationId')
        key = f"{ref['attemptId']}:{operation_id}" if operation_id else None
        if key and operation_id.startswith('checkout:'):
            op = active.setdefault(key, dict(purchases=[], budgets=[], quotes=[], refs=[]))
            if len(op['refs']) < 12:
                op['refs'].append(compact_ref(ref, row))
        else:
            op = None
        if channel == 'food-checkout' and row.get('stage') == 'before' and op is not None:
            op['before'] = row
        elif channel == 'food-checkout' and row.get('stage') == 'quote-before-resolution' and op is not None:
            op['quotes'].append(row)
        elif channel == 'food-budget':
            budget = row.get('actualBudgetResult') or {}
            for name in ['currentCashCents', 'obligationsCents', 'essentialReserveCents', 'disposableCents', 'foodBudgetCents', 'anticipatedFoodDeficitCents', 'horizonMinutes']:
                if number(budget.get(name)) is not None:
                    budget_values[name].append(budget[name])
            owned = get(row, 'actualInput.ownedNutrition')
            if number(owned) is not None:
                budget_values['actualBudgetInputOwnedNutrition'].append(owned)
            if op is not None and len(op['budgets']) < 8:
                op['budgets'].append(row)
        elif channel == 'food-purchase':
            target['purchases'] += 1
            target['purchaseQuantities'][str(row['quantity'])] += 1
            target['purchaseByGood'][row['goodId']] += row['quantity']
            target['purchaseCostsCents'] += row.get('actualCostCents') or 0
            if op is not None:
                op['purchases'].append(row)
            else:
                orphan_purchases += 1
            for receipt in row.get('receipts', []):
                token = receipt['id']; payload = [receipt.get('at'), receipt.get('cents'), receipt.get('from'), receipt.get('to')]
                if token in purchase_ids:
                    receipts['duplicateObservations'] += 1
                    if receipt_payload[token] != payload and len(receipts['conflictingPayloads']) < 8:
                        receipts['conflictingPayloads'].append(dict(receiptId=token, first=receipt_payload[token], other=payload))
                else:
                    purchase_ids.add(token); receipt_payload[token] = payload
                    receipts['uniqueTransactions'] += 1; receipts['uniqueCostCents'] += receipt.get('cents', 0)
                reconciliation[f"receiptMatch:{row.get('receiptMatchStatus', 'UNAVAILABLE')}"] += 1
        elif channel == 'food-consume':
            target['observedMeals'] += 1
            target['consumeByGood'][row['goodId']] += row.get('quantity', 1)
            target['consumedUnits'] += row.get('quantity', 1)
            before, after = row.get('hungerBeforeStored'), row.get('hungerAfterStored')
            if number(before) is not None and number(after) is not None:
                target['storedHungerReductionSum'] += before-after
                target['measuredHungerReductions'] += 1
        elif channel == 'food-checkout-summary':
            if op is None:
                reconciliation['summaryWithoutOperationRecord'] += 1
                op = dict(purchases=[], budgets=[], quotes=[], refs=[])
            finish_operation(key, op, row)
            active.pop(key, None)

    for day, row in daily.items():
        row['criticalFraction'] = row['criticalResidentHours']/row['residentHours'] if row['residentHours'] else None
        row['meanHungerAcrossHourlyEndpoints'] = row.pop('weightedHunger')/row['residentHours'] if row['residentHours'] else None
        row['meanStoredHungerReductionPerAcceptedConsume'] = row['storedHungerReductionSum']/row['measuredHungerReductions'] if row['measuredHungerReductions'] else None
        row['acceptedUnitsPurchased'] = sum(row['purchaseByGood'].values())
        row['unitsPerAcceptedPurchase'] = row['acceptedUnitsPurchased']/row['purchases'] if row['purchases'] else None
        row['counterEventAgreement'] = dict(
            purchases=row['purchases'] == row['counters'].get('purchasesAccepted', 0),
            purchasedUnits=row['acceptedUnitsPurchased'] == row['counters'].get('unitsPurchased', 0),
            consumeNotifications=row['observedMeals'] == row['counters'].get('foodConsumptionCommands', 0),
            consumedUnits=row['consumedUnits'] == row['counters'].get('foodUnitsConsumed', 0))
        assert all(row['counterEventAgreement'].values()), f'{directory}: diagnostic event/counter reconciliation failed on day{day}'
    actor_cases = [dict(actorId=key, selection='Highest sampled critical endpoints on day4, then observed meal gap, thenID; bounded diagnostic cases, not a statistical sample',
                        hourlyTrajectory=sampled[key], foodEvents=actor_events[key], omittedFoodEvents=actor_event_drops[key]) for key in chosen]
    return dict(manifest=m, provenance=source.provenance(), storedHourlyRowsIncludingOrigin=len(hours), analysedHourlyRows=len(hours)-1,
                daily=list(daily.values()), hourly=[dict(at=r['at'], day=day_of(r['at'], start), minuteOfDay=r['minuteOfDay'], residents=r['residents'],
                    storedHunger=r['needs']['storedHunger'], projectedHunger=r['needs']['projectedHunger'], conflicts=r['conflicts'],
                    activity=r['activity'], interval=r['interval'], weather=r['weather']) for r, _ in hours if r['at'] > start],
                eventCounts=global_counts, receiptAudit=receipts, operationReconciliation=reconciliation,
                purchasesWithoutCheckoutOperation=orphan_purchases, checkoutContextCoverage=checkout_context,
                budgetAndExpiryObservedCallDistributions={k: stats(v) for k, v in budget_values.items()},
                unfinishedOperationRecords=len(active), operationCases=operation_cases, omittedOperationCaseCandidates=operations_dropped,
                actorCases=actor_cases)


def historical_f11():
    path = REPO/'artifacts/phases/phase-12/matched-first-four-days.csv'
    rows = []
    with path.open(newline='') as source:
        for raw in csv.DictReader(source):
            rows.append({key: int(value) for key, value in raw.items()})
    return dict(sourcePath=str(path), sourceSha256=sha(path), role='Historical Phase11 control in the Phase12 runtime, not a new official Phase14 arm',
                population=3000, seed='phase06-endurance-v1', days=4,
                runtimeSha256='f0c90bfd17649ac1ae4973b6149942b09db19f6b1e21e20e66bd9f6bb74f687a', rows=rows,
                limitations=['Different historical runtime; compare descriptive trajectories, not isolate a single Phase13 mechanism or pool CPU.',
                             'This control has no day5 row. Do not replace it with the older lots-control19,071day4 critical endpoints; this source records18,862.'])


def assert_mutable(directory):
    for parent in [directory]+list(directory.parents):
        manifest = parent/'manifest.json'
        if manifest.exists():
            data = read(manifest)
            if isinstance(data, dict) and all(k in data for k in ['phase', 'implementationCommit', 'reports']):
                raise ValueError(f'Archived evidence is immutable: {parent}')


def write_atomic(path, text):
    assert not path.exists(), f'Refuse to overwrite existing report: {path}'
    path.parent.mkdir(parents=True, exist_ok=True)
    handle, temporary = tempfile.mkstemp(prefix=path.name+'.', suffix='.tmp', dir=path.parent)
    try:
        with os.fdopen(handle, 'w', encoding='utf8') as output:
            output.write(text); output.flush(); os.fsync(output.fileno())
        os.link(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


def report(phase12, phase13, output, pilot=False):
    out = Path(output).resolve(); assert_mutable(out)
    for source in [Path(phase12).resolve(), Path(phase13).resolve()]:
        assert out != source and source not in out.parents, 'Reports must not be written into source evidence'
    # Guard before heavy parsing or creating official report files.
    manifests = [read(Path(source)/'progress.json') for source in [phase12, phase13]]
    assert all(m['status'] == 'PASSED' for m in manifests), 'Both arms must be PASSED; no official food report is written for incomplete runs'
    assert [m['config']['workload'] for m in manifests] == ['phase12', 'phase13']
    for key in ['seed', 'population', 'durationMinutes', 'turnMinutes', 'segmentBytes', 'recovery']:
        assert manifests[0]['config'][key] == manifests[1]['config'][key], f'Unequal paired configuration:{key}'
    assert manifests[0]['startTime'] == manifests[1]['startTime']
    assert manifests[0]['source']['runtimeSha256'] == manifests[1]['source']['runtimeSha256']
    if not pilot:
        assert all(m['config']['population'] == 3000 and m['config']['durationMinutes'] == 7200 for m in manifests), 'Official report requires exactly3,000residents/5days'
    arms = [analyse_arm(source) for source in [phase12, phase13]]
    assert arms[0]['provenance']['initialNormalizedSha256'] == arms[1]['provenance']['initialNormalizedSha256']
    assert arms[0]['provenance']['initialNormalizedSha256'], 'Missing paired initial-state identity'
    expected = manifests[0]['config']['durationMinutes']//60
    assert all(arm['analysedHourlyRows'] == expected for arm in arms)
    historic = historical_f11()
    result = dict(version=VERSION, status='PILOT_VALIDATED' if pilot else 'PASSED_EVIDENCE_ANALYSIS',
                  recordedAt=datetime.now(timezone.utc).isoformat(), reportDriverSha256=sha(__file__), pilot=pilot,
                  definitions=dict(hourlyRows=f'{expected} post-origin hourly endpoints perarm; origin retained separately',
                                   dailyWindow='(start+(day-1)*1440,start+day*1440]; day4=(4740,6180]',
                                   initialEvents='Events at420 occur after the origin sample during the first advance and are assigned to day1',
                                   meals='Accepted economic.consume notifications and quantities bygood; not an invented nutritive meal count',
                                   quotes='Actual quoted commands and checkout summaries; null means unavailable/notquoted, neverzero',
                                   knowledge='Actor observed offers/reports and knownhours are separate from operator market/owned-lot truth',
                                   age='Observed firstExpiryAt minus eventtime is remaining validity, not production age. Production age is notexposed',
                                   coverage='Actual PNS forecast returns andHBP arguments/results; internal FPS/forecast locals are not reconstructed'),
                  arms=[{k: v for k, v in arm.items() if k not in ['actorCases', 'operationCases', 'hourly']} for arm in arms],
                  historicalF11=historic,
                  limits=['No simulation, RNG, quotes, budget calculations or gameplay functions were executed by this reporter.',
                          'Contextual checkout/PNS/budget detail covers40deterministic actors. Purchase/consume notification counts cover all observed accepted commands.',
                          'Carried-food hunger indicators from the old hourly observer do not include pantry coverage and are not a complete physical eligibility test.',
                          'No universal purchase-lot-to-consumed-lot foreignkey is exposed. Actorchronology is not proof that a particular purchased unit caused a later meal.',
                          'The same operation is linked byattemptId+operationId. PNSrequestadmission may require actor/time association; no unrecorded universal operation link is invented.',
                          'Official completion andcounteragreement do not imply foodstability, causal proof of every anomaly, or correctness of every field.',
                          'The hypothesis of double subtraction remains NOTVERIFIED unless a trace proves the same canonical unit was deducted twice.'])
    for arm in arms:
        for row in arm['daily']:
            row['workload'] = arm['manifest']['config']['workload']
    daily = [row for arm in arms for row in arm['daily']]
    operation_cases = dict(version=VERSION, pilot=pilot, cases={arm['manifest']['config']['workload']: arm['operationCases'] for arm in arms},
                           limitPerArm=48, omittedCandidates={arm['manifest']['config']['workload']: arm['omittedOperationCaseCandidates'] for arm in arms})
    actors = dict(version=VERSION, pilot=pilot, cases={arm['manifest']['config']['workload']: arm['actorCases'] for arm in arms},
                  limits='At most8selectedactors/arm, complete sampledhourlytrajectory andfirst256foodnotifications/actor; omittedcounts explicit')
    payloads = {'food-comparison.json': json.dumps(json_safe(result), ensure_ascii=False, indent=2, allow_nan=False)+'\n',
                'food-operation-cases.json': json.dumps(json_safe(operation_cases), ensure_ascii=False, indent=2, allow_nan=False)+'\n',
                'food-actor-cases.json': json.dumps(json_safe(actors), ensure_ascii=False, indent=2, allow_nan=False)+'\n'}
    keys = ['workload', 'day', 'hourlySamples', 'residentHours', 'criticalResidentHours', 'criticalFraction', 'meanHungerAcrossHourlyEndpoints',
            'criticalResidentsAtEnd', 'purchases', 'acceptedUnitsPurchased', 'unitsPerAcceptedPurchase', 'consumedUnits', 'observedMeals', 'productionUnits', 'purchaseCostsCents']
    import io
    stream = io.StringIO(); writer = csv.DictWriter(stream, fieldnames=keys); writer.writeheader()
    writer.writerows({key: row.get(key) for key in keys} for row in daily); payloads['food-daily-comparison.csv'] = stream.getvalue()
    stream = io.StringIO(); keys2=['workload','at','day','minuteOfDay','residents','meanStoredHunger','criticalStored','criticalProjected','hungrySleeping','hungryWorking','hungryWithCarriedFood','hungryCanAffordOpenRegionalFood','hungryWithClosedRegionalFood','hungryWithoutRegionalFood']
    writer=csv.DictWriter(stream,fieldnames=keys2);writer.writeheader()
    for arm in arms:
        for row in arm['hourly']:
            writer.writerow(dict(workload=arm['manifest']['config']['workload'],at=row['at'],day=row['day'],minuteOfDay=row['minuteOfDay'],residents=row['residents'],
                meanStoredHunger=row['storedHunger']['mean'],criticalStored=row['storedHunger']['atLeast90'],criticalProjected=row['projectedHunger']['atLeast90'],
                hungrySleeping=row['conflicts'].get('hungrySleeping'),hungryWorking=row['conflicts'].get('hungryWorking'),hungryWithCarriedFood=row['conflicts'].get('hungryWithOwnedMeal'),
                hungryCanAffordOpenRegionalFood=row['conflicts'].get('hungryCanAffordOpenFood'),hungryWithClosedRegionalFood=row['conflicts'].get('hungryWithClosedRetailFood'),hungryWithoutRegionalFood=row['conflicts'].get('hungryWithoutRetailFood')))
    payloads['food-hourly-comparison.csv']=stream.getvalue()
    lines=['# Alimentação — diagnóstico confirmado da Etapa14.1','', '**Validação de formato em piloto; não é o resultado oficial3.000/5dias.**' if pilot else '**Dois braços completos,3.000residentes iniciais,5dias/120horas armazenadas após a origem em cada braço.**',
           '', 'O relatório lê apenas segmentos confirmados por sidecars selecionados pelo manifesto. A origem é preservada, mas fica fora dos denominadores de fome e dos totais dos dias. O dia4 corresponde a(4740,6180]. Não foram executadas decisões, previsões ou transações pela ferramenta.', '',
           '| Workload | Dia | Endpoints≥90 / pessoa-hora | Fração | Compras aceites | Unidades compradas | Unidades/compra | Unidades consumidas | Produção |','|---|---:|---:|---:|---:|---:|---:|---:|---:|']
    for row in daily:
        lines.append(f"| {row['workload']} | {row['day']} | {row['criticalResidentHours']}/{row['residentHours']} | {row['criticalFraction']:.4%} | {row['purchases']} | {row['acceptedUnitsPurchased']} | {row['unitsPerAcceptedPurchase'] if row['unitsPerAcceptedPurchase'] is not None else 'não medido'} | {row['consumedUnits']} | {row['productionUnits']} |")
    lines+=['','## Dia4 e referência histórica','', 'O controlo histórico Phase11, no runtime da Fase12, registou18.862/72.000endpoints críticos no dia4; a Phase12 histórica registou29.096/72.000. O controlo mais antigo com lotes tinha19.071 e é outra trajetória. A referência usada aqui termina no dia4 e não fornece dia5. A tabela atual é uma comparação descritiva com runtime diferente, não uma intervenção que isola apenas o checkout.', '',
            '## Compras, cotações, consumo e posse','', 'food-comparison.json separa quantidades aceites, distribuição porcompra, cotações reais, suspensões e recibos únicos. food-operation-cases.json liga contexto→HBP→cotação→comando aceite pelo par attemptId+operationId. Cada caso conserva IDs de ator/intenção/recibo e referências ao segmento bruto. Nullnão é cotaçãozero. Uma intenção futura de compra não é posse física. As estatísticas deHBP descrevem chamadas observadas, não somas de riqueza ou cobertura da população.', '',
            'food-actor-cases.json contém até8atores amostrados porbraço, escolhidos deterministicamente pela fome crítica no dia4 e pelo maior intervalo de refeição observado; traz trajetória horária e eventos de alimentação limitados com omissões explícitas. Uma cronologia do mesmo ator não identifica a unidade de lote consumida sem chave de lote.', '',
            '## Stock, dinheiro, validade e conhecimento','', 'Os contextos de checkout distinguem saldo/orçamento reais, inventário carregado/despensa, unidades físicas e frescas na loja e validade remanescente. firstExpiryAt−at é prazo restante, não idade de fabricação. knownMarket, horários conhecidos, ofertas observadas e informações recebidas permanecem campos distintos da verdade física lida pelo operador. Nenhum desses factos é injetado no conhecimento dos NPCs.', '',
            '## Interpretação causal e limites','', 'As contagens de fome com stock regional, fundos ou alimento carregado não provam elegibilidade imediata: distância, inundação, prazo da intenção, validade na hora da refeição e compromissos podem bloquear a execução. Sono/trabalho e fome simultâneos são contextos a investigar, não diagnósticos automáticos debug. Quantidades maiores e fome coexistentes são associação; atribuir a regressão exige manter a mesma fila e alterar somente uma restrição num controlo autorizado.', '',
            'O teste histórico de três pães versus um confirma um mecanismo local de horizonte revalidado. Esta leitura de séries não determina sozinha qual fração do pico ele explica. Dupla subtração ficaNOTVERIFIED até um rastreio demonstrar que a mesma unidade física foi descontada duas vezes. Os locais internos doFPS/forecast não expostos pelos hooks continuam não medidos; não foram reconstruídos como se fossem observações.', '',
            'Não há afirmação de correção definitiva ou autorização para14.2. Os factos medidos, ambiguidades de atribuição, divergências de recibos/cotações e hipóteses devem ser lidos com as evidências brutas e os controlos dirigidos.']
    payloads['food-analysis.md']='\n'.join(lines)+'\n'
    assert not any((out/name).exists() for name in payloads), 'Choose a new output directory; food reports are not overwritten'
    for name, value in payloads.items():
        write_atomic(out/name,value)
    return dict(status=result['status'], outputDirectory=str(out), arms=[dict(workload=a['manifest']['config']['workload'],postOriginHours=a['analysedHourlyRows'],days=len(a['daily'])) for a in arms],files=list(payloads))


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--phase12',required=True,type=Path)
    parser.add_argument('--phase13',required=True,type=Path)
    parser.add_argument('--output-directory',required=True,type=Path)
    parser.add_argument('--pilot',action='store_true',help='Validate pairedcompletedpilots, never label themofficial3,000/5days')
    args=parser.parse_args()
    print(json.dumps(report(args.phase12,args.phase13,args.output_directory,args.pilot),ensure_ascii=False))


if __name__=='__main__':
    main()
