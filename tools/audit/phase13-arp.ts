import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CheckpointStore, type FailureReason, type RecoveryActor, type RecoveryFailureMemory, type RecoveryStats } from '@blackwater/core';
import { argumentsMap } from '../../apps/tools/src/arguments';
import { mutableReportOutput } from '../report/mutable-output';
import { NodeCheckpointStorage, nodeSha256 } from '../storage/node';

interface Boundary { index: number; time: number; slot: string; commitId: string; portableSha256: string }
interface ScanInput {
  runId: string;
  workload: string;
  manifestSha256: string;
  runtimeSha256: string;
  segmentBytes: number;
  boundaries: Boundary[];
  canonical: RecoveryStats;
  runtime: { decisionWallMs: number; executions: number; cohortWallMs: number; cohortRuns: number };
  provisioningFailureReasons: Partial<Record<FailureReason, number>>;
  retailFailures: { noStock: number; insufficientFreshness: number; budget: number };
}

// Keep the established chain admission and JSONL tail rules in one place.
// This handoff contains metadata, never a copied or hydrated world.
const readConfirmedMetadata = `
import json, sys
from collections import Counter
from pathlib import Path
sys.path.insert(0, sys.argv[1])
from phase09 import collect, get
run = collect(Path(sys.argv[2]))
manifest = run['manifest']
assert manifest['status'] == 'PASSED', 'This audit requires a completed run'
assert run['blocks'][int(manifest['completedDays'])]['boundary'] == manifest['boundary']
assert len(run['hours']) == manifest['completedMinutes'] // 60 + 1
hours = run['hours']
found = hours[manifest['boundary']['time']]['recovery']['canonical']
previous = {}
decision_wall, executions, cohort_wall, cohort_runs = 0, 0, 0, 0
provisioning, retail = Counter(), Counter()
for at, row in sorted(hours.items()):
    attempt = row['attemptId']
    order = row['recovery']['runtime']
    before = previous.get(attempt, (0, 0))
    decision_wall += order['decisionMs'] - before[0]
    executions += order['executions'] - before[1]
    previous[attempt] = order['decisionMs'], order['executions']
    provisioning.update(get(row, 'food.interval.failureReasons', {}))
    for key in ('retailNoStock', 'retailExpiredStock', 'retailBudgetRefusals'):
        retail[key] += get(row, 'household.planner.' + key, 0)
for window in run['profileWindows']:
    cohort = get(window, 'profile.operationalDelta.scheduler.byKind', {}).get('recovery.cohort', {})
    cohort_wall += cohort.get('totalMs', 0)
    cohort_runs += cohort.get('count', 0)
print(json.dumps(dict(runId=manifest['runId'], workload=manifest['config']['workload'],
    manifestSha256=run['manifestSha256'], runtimeSha256=manifest['source']['runtimeSha256'], segmentBytes=manifest['config']['segmentBytes'],
    boundaries=[row['boundary'] for _, row in sorted(run['blocks'].items())], canonical=found,
    runtime=dict(decisionWallMs=decision_wall, executions=executions, cohortWallMs=cohort_wall, cohortRuns=cohort_runs),
    provisioningFailureReasons=dict(provisioning), retailFailures=dict(noStock=retail['retailNoStock'],
        insufficientFreshness=retail['retailExpiredStock'], budget=retail['retailBudgetRefusals']))))
`;

function sourceOf(memory: RecoveryFailureMemory): 'actionFoundation' | 'recoveryRoute' | 'ordinaryOrUnidentified' {
  if (/:intent:\d+:failure:\d+$/.test(memory.id)) return 'actionFoundation';
  if (memory.id.includes(':recovery:')) return 'recoveryRoute';
  return 'ordinaryOrUnidentified';
}

async function scan(directory: string) {
  const meta = JSON.parse(execFileSync('python3', ['-B', '-c', readConfirmedMetadata, fileURLToPath(new URL('../report/', import.meta.url)), directory], { encoding: 'utf8' })) as ScanInput;
  const storage = new NodeCheckpointStorage(join(directory, 'checkpoints'));
  const checkpoints = new CheckpointStore(storage, nodeSha256, { maxSegmentBytes: meta.segmentBytes, cacheBytes: 0 });
  const samples = new Map<string, { id: string; memory: RecoveryFailureMemory }>();
  const profileWallMs = performance.now();
  for (const boundary of meta.boundaries) {
    assert.equal(await storage.active(boundary.slot), boundary.commitId);
    const row = await checkpoints.readPath(boundary.slot, ['world', 'recovery', 'actors'], { commitId: boundary.commitId });
    assert.ok(row?.value);
    assert.equal(row.epoch.time, boundary.time);
    for (const [id, actor] of Object.entries(row.value as Record<string, RecoveryActor>)) {
      for (const memory of [...actor.failures, ...(actor.objective ? [actor.objective] : [])]) {
        const key = `${id}\u0000${memory.id}`;
        const prior = samples.get(key);
        if (prior) {
          assert.equal(prior.memory.reason, memory.reason, `${memory.id} changed perceived reason`);
          assert.equal(prior.memory.repetitions, memory.repetitions, `${memory.id} changed repetitions`);
        } else samples.set(key, { id, memory });
      }
    }
  }
  assert.ok(samples.size <= meta.canonical.failures, 'Retained failures exceed canonical count');
  const reasons = new Map<FailureReason, { count: number; repeated: number; actors: Set<string>; sources: Record<string, number> }>();
  for (const { id, memory } of samples.values()) {
    const reason = reasons.get(memory.reason) ?? { count: 0, repeated: 0, actors: new Set(), sources: {} };
    const source = sourceOf(memory);
    reason.count++;
    reason.repeated += Number(memory.repetitions > 1);
    reason.actors.add(id);
    reason.sources[source] = (reason.sources[source] ?? 0) + 1;
    reasons.set(memory.reason, reason);
  }
  const reasonLowerBounds = [...reasons].sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0])).map(([reason, info]) => ({
    reason, observedFailures: info.count, minimumShareOfAllFailures: info.count / meta.canonical.failures,
    observedAffectedActors: info.actors.size, observedRepeatedFailures: info.repeated, observedSources: info.sources,
  }));
  const { boundaries, ...metrics } = meta;
  return { directory, ...metrics, confirmedCheckpoints: boundaries.length, finalCheckpoint: boundaries.at(-1),
    retainedFailureCoverage: { observedFailures: samples.size, unknownReasons: meta.canonical.failures - samples.size,
      fraction: samples.size / meta.canonical.failures }, reasonLowerBounds, selectiveReadWallMs: performance.now() - profileWallMs };
}

const args = argumentsMap(), phase11 = args.get('phase11'), phase12 = args.get('phase12'), output = args.get('output');
assert.ok(phase11 && phase12 && output, 'Usage: --phase11 RUN_DIR --phase12 RUN_DIR --output PATH');
const first = await scan(resolve(phase11)), second = await scan(resolve(phase12));
assert.equal(first.workload, 'phase11');
assert.equal(second.workload, 'phase12');
const delta = (counter: keyof RecoveryStats) => second.canonical[counter] - first.canonical[counter];
await writeFile(await mutableReportOutput(output), JSON.stringify({
  format: 'blackwater-phase13-arp-baseline-v1',
  phase11: first, phase12: second,
  changes: { failures: delta('failures'), repeated: delta('repeated'), nonRepeated: delta('failures') - delta('repeated'),
    plans: delta('plans'), completed: delta('completed') },
  limits: [
    'Canonical counters cover all confirmed hours. Baselines are historical workloads with different rules.',
    'Checkpoint failure memory and current root objectives are bounded. Distinct retained IDs give lower bounds by perceived reason and actor. Phase 11 checkpointed daily, Phase 12 every two days. Coverage differs.',
    'Checkout and provisioning counters describe separate call sites and are not a substitute for ARP failures.',
    'Recovery actor and cohort timings are inclusive wall times. Timings, successful recoveries and causal attribution per reason were not recorded historically.',
  ],
}, null, 2) + '\n', { flag: 'wx' });
