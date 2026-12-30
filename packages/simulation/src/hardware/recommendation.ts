import { isSimulationPresetId, type SimulationPresetId } from '../preset';
import { calibrationPlan, detectHardware, type Calibration, type HardwareSnapshot } from './calibration';

/**
 * 17.4: capacity bands, not minimum specifications or a frame-rate prediction.
 * The i5-9400F / 16 GB reference has six logical CPUs. Leave room for memory
 * reserved by the OS. A high count on one axis cannot offset a low other axis.
 */
export const presetPolicy = Object.freeze({
  version: 1,
  balancedCpus: 6, balancedMiB: 12 * 1024,
  strongCpus: 12, strongMiB: 28 * 1024,
  pressureMiB: 1024,
} as const);

type Candidate = 'leve' | 'equilibrado' | 'detalhado';
type Capacity = 'unknown' | 'limited' | 'reference' | 'strong';
const candidates: Record<Capacity, Candidate> = {
  unknown: 'leve', limited: 'leve', reference: 'equilibrado', strong: 'detalhado',
};

function capacityOf({ logicalCpus, memoryMiB }: HardwareSnapshot): Capacity {
  if (logicalCpus === null || memoryMiB === null) return 'unknown';
  if (logicalCpus < presetPolicy.balancedCpus || memoryMiB < presetPolicy.balancedMiB) return 'limited';
  if (logicalCpus >= presetPolicy.strongCpus && memoryMiB >= presetPolicy.strongMiB) return 'strong';
  return 'reference';
}

// A single, short run can flag uncertainty, not certify speed. Never use a partial
// sample or let a busy desktop silently change the same machine's fidelity.
function probeQuality(probe: Calibration | null) {
  if (!probe) return 'not-run';
  if (probe.status !== 'complete') return probe.status;
  const { sampleCount, medianMsPerHour: median, p95MsPerHour: p95 } = probe;
  if (sampleCount !== calibrationPlan.sampleHours || !Number.isFinite(median) || median <= 0 ||
      !Number.isFinite(p95) || p95 < median || p95 >= calibrationPlan.budgetMs) return 'invalid';
  return p95 > 3 * median ? 'noisy' : 'sampled';
}

/** Pure preflight only. No OS calls, world, player preference or RNG mutation. */
export function recommendSimulationPreset(snapshot: HardwareSnapshot, probe: Calibration | null = null) {
  const hardware = detectHardware({
    logicalCpus: () => snapshot.logicalCpus ?? NaN,
    memoryMiB: () => snapshot.memoryMiB ?? NaN,
    availableMemoryMiB: () => snapshot.availableMemoryMiB ?? NaN,
  });
  const capacity = capacityOf(hardware);
  const free = hardware.availableMemoryMiB;
  const pressure = free === null ? 'unknown' : free < presetPolicy.pressureMiB ? 'low-headroom' : 'normal';
  const calibration = probeQuality(probe);
  const confidence = capacity !== 'unknown' && pressure === 'normal' && calibration === 'sampled'
    ? 'provisional' : 'low';
  const recommended = candidates[capacity];
  // A candidate need not be installed. In particular 17.3 is independently
  // reviewed. Do not impersonate a missing preset or modify the registry.
  const available = isSimulationPresetId(recommended);
  const automatic: SimulationPresetId = available ? recommended : 'equilibrado';
  return { version: presetPolicy.version, hardware, capacity, pressure, calibration, confidence,
    recommended, available, automatic } as const;
}
