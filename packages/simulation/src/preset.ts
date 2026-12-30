/**
 * 17.1: engine-only "Equilibrado" preset.
 *
 * Equilibrado names the 16.9 balanced reference (i5-9400F, 16 GB): the phase13 workload with every
 * opt-in subsystem that can be created without scenario-specific content (services/care need a clinic
 * building and stay explicit options). It is opt-in; the default workload (phase04) and every existing
 * save are unchanged.
 *
 * Two kinds of settings are kept strictly apart:
 *  - `fidelity` decides WHAT is simulated. It is written into new worlds, hence into saves through the
 *    existing save schema (the preset adds no field), and replays identically.
 *  - `resources` are hints for how a consumer spends CPU/RAM/disk. They never enter world state, RNG or
 *    scheduling, so changing them must not change a state hash.
 *
 * Restoring is save-authoritative: a preset on load only supplies resource hints; the loaded world keeps
 * the fidelity it was saved with (a legacy phase04 save stays phase04).
 * Hardware detection/calibration (17.0) and automatic preset choice (17.4) are out of scope.
 */
import type { WorldState } from '@blackwater/core';
import { BRAIN_DISTANCE, type BrainDistances } from './population/brains';
import { LEVE_BRAIN_DISTANCES, LEVE_PRESET_ID } from './preset-leve';
export { LEVE_BRAIN_DISTANCES, LEVE_PRESET_ID } from './preset-leve';

export const EQUILIBRADO_PRESET_ID = 'equilibrado';
export type SimulationPresetId = typeof EQUILIBRADO_PRESET_ID | typeof LEVE_PRESET_ID;
export function isSimulationPresetId(value: unknown): value is SimulationPresetId { return value === EQUILIBRADO_PRESET_ID || value === LEVE_PRESET_ID; }

export const PRESET_FIDELITY_FEATURES = ['spaces', 'households', 'organizations', 'lifeCycle', 'machineWear', 'beliefRevision', 'water'] as const;
export type PresetFidelityFeature = typeof PRESET_FIDELITY_FEATURES[number];

/** `brainDistances` (17.2) is persisted in the save like any explicit option; absent means the engine default. */
export interface PresetFidelity { readonly workload: 'phase13'; readonly features: readonly PresetFidelityFeature[]; readonly brainDistances?: Readonly<BrainDistances> }
/** Non-semantic hints. `batchMinutes`, `keepRecentTransactions` and `journalCheckpointEvery` are for tool/UI loops. */
export interface PresetResources {
  readonly memoryBudget: Readonly<{ maxBytes: number; maxConcurrent: number; maxQueued: number }>;
  readonly batchMinutes: number; readonly keepRecentTransactions: number; readonly journalCheckpointEvery: number;
}
export interface SimulationPreset { readonly id: SimulationPresetId; readonly version: 1; readonly fidelity: PresetFidelity; readonly resources: PresetResources }

const freeze = <T extends object>(value: T): T => Object.freeze(value);
export const EQUILIBRADO: SimulationPreset = freeze({
  id: EQUILIBRADO_PRESET_ID, version: 1,
  fidelity: freeze({ workload: 'phase13' as const, features: freeze([...PRESET_FIDELITY_FEATURES]) }),
  // Same values the engine and headless tool already use by default.
  resources: freeze({
    memoryBudget: freeze({ maxBytes: 1024 * 1024 * 1024, maxConcurrent: 1, maxQueued: 32 }),
    batchMinutes: 1440, keepRecentTransactions: 256, journalCheckpointEvery: 64,
  }),
});

/** 17.2 Leve: Equilibrado fidelity and resource hints, with coarser far-NPC brain distances. */
export const LEVE: SimulationPreset = freeze({
  id: LEVE_PRESET_ID, version: 1,
  fidelity: freeze({ ...EQUILIBRADO.fidelity, brainDistances: LEVE_BRAIN_DISTANCES }),
  resources: EQUILIBRADO.resources,
});

export function simulationPreset(id: SimulationPresetId): SimulationPreset {
  if (id === EQUILIBRADO_PRESET_ID) return EQUILIBRADO;
  if (id === LEVE_PRESET_ID) return LEVE;
  throw new Error(`Unsupported simulation preset: ${String(id)}`);
}

/** Fidelity as engine option fields, for creating a NEW world. */
export function presetFidelityOptions(preset: SimulationPreset): { workload: 'phase13'; brainDistances?: BrainDistances } & Partial<Record<PresetFidelityFeature, true>> {
  return { workload: preset.fidelity.workload, ...Object.fromEntries(preset.fidelity.features.map(f => [f, true])),
    ...(preset.fidelity.brainDistances ? { brainDistances: { ...preset.fidelity.brainDistances } } : {}) };
}

/** Which preset fidelity a world actually has. `matches` is false for legacy/other saves; nothing is upgraded. */
export function inspectPresetFidelity(world: Pick<WorldState, 'simulationConfig' | 'spaces' | 'households' | 'organizations' | 'lifeCycle' | 'society' | 'industry'>, preset: SimulationPreset = EQUILIBRADO): { matches: boolean; workload: string; missing: string[]; brainDistances?: { expected: BrainDistances; persisted: BrainDistances; source: 'save' | 'engine-default' } } {
  const workload = world.simulationConfig?.workload ?? 'phase03';
  const has: Record<PresetFidelityFeature, boolean> = {
    spaces: !!world.spaces, households: !!world.households, organizations: !!world.organizations, lifeCycle: !!world.lifeCycle,
    machineWear: world.industry?.facilities['industry:forestry']?.machineWear !== undefined,
    beliefRevision: !!world.society?.beliefRevision, water: !!world.industry?.water,
  };
  const missing: string[] = preset.fidelity.features.filter(f => !has[f]);
  if (workload !== preset.fidelity.workload) missing.unshift('workload');
  // 17.2: a preset without distances expects the engine default; the persisted values are reported as they are.
  const expected = preset.fidelity.brainDistances ?? BRAIN_DISTANCE;
  const saved = world.simulationConfig?.brainDistances;
  const persisted = { ...(saved ?? BRAIN_DISTANCE) };
  const differs = persisted.individual !== expected.individual || persisted.batch !== expected.batch || persisted.hysteresis !== expected.hysteresis;
  if (differs) missing.push('brainDistances');
  // A default-distance world checked against such a preset keeps the 17.1 response shape.
  else if (!preset.fidelity.brainDistances) return { matches: missing.length === 0, workload, missing };
  return { matches: missing.length === 0, workload, missing, brainDistances: { expected: { ...expected }, persisted, source: saved ? 'save' : 'engine-default' } };
}
