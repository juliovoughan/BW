import type { AdapterCapabilities, OffloadRequest, SystemObservation } from './contract';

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

export function memoryRefusal(request: OffloadRequest, system: SystemObservation | null, adapter: AdapterCapabilities, capBytes: number,
  limits: MemoryLimits): 'memory-unknown' | 'host-pressure' | 'device-budget' | 'buffer-too-large' | null {
  if (!system) return 'memory-unknown';
  const { deviceBudgetBytes: budget, deviceUsageBytes: usage, hostAvailableBytes: host } = system;
  if (!known(budget) || !known(usage) || !known(host)) return 'memory-unknown';
  // Unless the adapter is known to have its own memory, device allocations also come out of host RAM.
  const hostBytes = request.uploadBytes + request.readbackBytes + (adapter.sharedMemory === false ? 0 : request.deviceBytes);
  if (host - hostBytes < limits.hostFloorBytes) return 'host-pressure';
  // The reserve is always positive, so usage above budget is refused here too.
  const reserve = Math.max(limits.reserveBytes, budget * limits.reserveFraction);
  if (budget - usage - request.deviceBytes < reserve || request.deviceBytes > capBytes) return 'device-budget';
  // Negated so that a NaN limit refuses.
  if (!(Math.max(request.uploadBytes, request.readbackBytes) <= adapter.maxBufferBytes)) return 'buffer-too-large';
  return null;
}
