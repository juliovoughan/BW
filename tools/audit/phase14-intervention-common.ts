import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, statfs } from 'node:fs/promises';
import { join } from 'node:path';

export const INTERVENTION_VERSION = 'phase14-checkout-rule-only-v1';
export const REFERENCE_RUNTIME = '2509b76eed12a2fa2b18dc12119d5301bd6cf979b7a5c1284f6e40b190ffc6af';
export const CHECKOUT_MODULE = 'packages/simulation/src/actions/engine.ts';
export const PATCH_FROM = "world.simulationConfig?.workload === 'phase13' && intent.source === 'pns'";
export const PATCH_TO = "(world.simulationConfig?.workload === 'phase13' || world.simulationConfig?.workload === 'phase12') && intent.source === 'pns'";
export const CHECKPOINT_PIN = {
  directory: '/workspace/phase12-runs/3000-30d', time: 3300, segmentBytes: 524288,
  sha256: 'ca043d458de69d74262185975ace05bd7553022dc081f14a752a6433def8687a', bytes: 42930694,
} as const;
export type InterventionArm = 'control' | 'forecast';
export interface PreparedIntervention {
  version: typeof INTERVENTION_VERSION;
  status: 'PREPARED'; createdAt: string; sourceRoot: string; directory: string; copyRoot: string;
  reference: { commit: string | null; runtimeSha256: string; fingerprintFiles: number; runtimeDirty: boolean | null };
  official: { control: string; candidate: string };
  checkpoint: typeof CHECKPOINT_PIN & { slot: string; commitId: string; validationSha256: string };
  targetAt: 6180 | 7620;
  patch: { module: string; before: string; after: string; matches: 1 };
  copiedFiles: Record<string, string>;
  variants: Record<InterventionArm, { root: string; runtimeSha256: string; moduleSha256: string }>;
}
export const sha256 = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
export async function readJson<T>(path: string): Promise<T> { return JSON.parse(await readFile(path, 'utf8')) as T; }
export async function loadPrepared(directory: string): Promise<PreparedIntervention> {
  const prepared = await readJson<PreparedIntervention>(join(directory, 'prepared.json'));
  assert.equal(prepared.version, INTERVENTION_VERSION);
  assert.equal(prepared.status, 'PREPARED');
  assert.equal(prepared.checkpoint.sha256, CHECKPOINT_PIN.sha256);
  assert.equal(prepared.checkpoint.time, CHECKPOINT_PIN.time);
  assert(prepared.targetAt === 6180 || prepared.targetAt === 7620);
  return prepared;
}
export function singleCheckoutPatch(source: string): string {
  assert.equal(source.split(PATCH_FROM).length - 1, 1, 'Exactly one existing checkout eligibility gate must match');
  return source.replace(PATCH_FROM, PATCH_TO);
}
export async function availableBytes(path: string): Promise<number> {
  const info = await statfs(path); return info.bavail * info.bsize;
}

/** This is checked by both controller and worker, before loading any world. */
export async function assertOfficialPairPassed(prepared: PreparedIntervention) {
  const admitted = [];
  for (const [arm, directory] of Object.entries(prepared.official)) {
    const text = await readFile(join(directory, 'progress.json'), 'utf8');
    const row = JSON.parse(text) as {
      status: string; runId: string; startTime: number; targetTime: number; completedMinutes: number;
      config: { workload: string; seed: string; population: number; turnMinutes: number };
      source: { runtimeSha256: string }; boundary: { time: number; portableSha256: string };
    };
    assert.equal(row.status, 'PASSED', `Official ${arm} replay must PASSED before a diagnostic world can start`);
    assert.equal(row.config.workload, arm === 'control' ? 'phase12' : 'phase13');
    assert.equal(row.config.seed, 'phase06-endurance-v1'); assert.equal(row.config.population, 3000);
    assert.equal(row.config.turnMinutes, 60); assert.equal(row.startTime, 420); assert.equal(row.targetTime, 7620);
    assert.equal(row.boundary.time, row.targetTime); assert.equal(row.completedMinutes, 7200);
    assert.equal(row.source.runtimeSha256, REFERENCE_RUNTIME);
    admitted.push({ arm, directory, runId: row.runId, manifestSha256: sha256(text), finalHash: row.boundary.portableSha256 });
  }
  return admitted;
}
