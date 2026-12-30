import type { AdapterCapabilities, OffloadRequest, StartObstacle, SystemObservation } from './contract';

export interface MemoryLimits {
  /** New device memory per request: the lower of a fixed cap and a fraction of the preset's RAM budget. */
  readonly capBytes: number; readonly presetFraction: number;
  /** Device budget that must stay free: the higher of the two. */
  readonly reserveBytes: number; readonly reserveFraction: number;
  /** Host memory that must stay available. */
  readonly hostFloorBytes: number;
}

export function deviceCapBytes(presetBytes: number, limits: MemoryLimits): number {
  return Math.min(limits.capBytes, Math.floor(presetBytes * limits.presetFraction));
}

const known = (bytes: number | null): bytes is number => bytes !== null && Number.isFinite(bytes) && bytes >= 0;

/** The reserve is always positive, so usage above budget never fits. */
const deviceRoom = (budget: number, usage: number, limits: MemoryLimits) =>
  budget - usage - Math.max(limits.reserveBytes, budget * limits.reserveFraction);

/**
 * What already rules a backend out before one is started. Only a figure that the backend itself will report may be missing,
 * and only if the host says so; otherwise waiting for it would be circular, or starting without it a wasted cost.
 */
export function startObstacle(system: SystemObservation | null, besideRenderer: boolean, limits: MemoryLimits): StartObstacle | null {
  if (!system) return 'never-observed';
  if (system.rendererActive && !besideRenderer) return 'renderer-active';
  const { deviceBudgetBytes: budget, deviceUsageBytes: usage, hostAvailableBytes: host } = system;
  if (!known(host)) return 'memory-unknown';
  if (host < limits.hostFloorBytes) return 'host-pressure';
  if (known(budget) && known(usage)) return deviceRoom(budget, usage, limits) < 0 ? 'device-budget' : null;
  return budget === null && usage === null && system.deviceMemoryAfterStart === true ? null : 'memory-unknown';
}

export function memoryRefusal(request: OffloadRequest, system: SystemObservation | null, adapter: AdapterCapabilities, capBytes: number,
  limits: MemoryLimits): 'memory-unknown' | 'host-pressure' | 'device-budget' | 'buffer-too-large' | null {
  if (!system) return 'memory-unknown';
  const { deviceBudgetBytes: budget, deviceUsageBytes: usage, hostAvailableBytes: host } = system;
  if (!known(budget) || !known(usage) || !known(host)) return 'memory-unknown';
  // Unless the adapter is known to have its own memory, device allocations also come out of host RAM.
  const hostBytes = request.uploadBytes + request.readbackBytes + (adapter.sharedMemory === false ? 0 : request.deviceBytes);
  if (host - hostBytes < limits.hostFloorBytes) return 'host-pressure';
  if (deviceRoom(budget, usage, limits) < request.deviceBytes || request.deviceBytes > capBytes) return 'device-budget';
  // Negated so that a NaN limit refuses.
  if (!(Math.max(request.uploadBytes, request.readbackBytes) <= adapter.maxBufferBytes)) return 'buffer-too-large';
  return null;
}
