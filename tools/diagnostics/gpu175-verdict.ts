/** When a proximity diagnostic run may call itself measured: the backend has to have done the work, without failing. */
export interface BridgeEvidence { calls: number; failure: string }
export interface EngineEvidence {
  saveIdentical: boolean;
  metricsIdentical: boolean;
  proximity: { batches: number; mismatches: number; disabled: boolean; reason: string } | null;
  bridge: BridgeEvidence;
}

export function kernelProblems(bridge: BridgeEvidence): string[] {
  const problems: string[] = [];
  if (bridge.failure) problems.push(`backend failed: ${bridge.failure}`);
  if (!bridge.calls) problems.push('the backend answered no batch');
  return problems;
}

export function engineProblems({ saveIdentical, metricsIdentical, proximity, bridge }: EngineEvidence): string[] {
  const problems = kernelProblems(bridge);
  if (!saveIdentical) problems.push('save differs from the CPU run');
  if (!metricsIdentical) problems.push('social metrics differ from the CPU run');
  if (!proximity) problems.push('no social engine counters');
  else {
    if (proximity.disabled) problems.push(`engine disabled the backend: ${proximity.reason}`);
    if (proximity.mismatches) problems.push(`${proximity.mismatches} verification mismatches`);
    if (!proximity.batches) problems.push('the engine used no accelerated batch');
  }
  return problems;
}

/** A requested GPU cache measurement must prove real storage and reuse, not merely fallback parity. */
export function coldCacheProblems(input: { parity: boolean; coldPages: number; gpuRequested: boolean; unavailable?: string; failure?: string; vram?: { stats: { stored: number; hits: number; backendErrors: number }; helperAfter?: { payloadBytes: number }; } }): string[] {
  const problems: string[] = [];
  if (!input.parity) problems.push('save or page digest differs');
  if (!input.gpuRequested) return problems;
  if (!input.coldPages) problems.push('no cold pages');
  if (input.unavailable) problems.push('GPU unavailable: ' + input.unavailable);
  if (input.failure) problems.push('GPU failed: ' + input.failure);
  const vram = input.vram;
  if (!vram || !vram.stats.stored || !vram.stats.hits || !vram.helperAfter?.payloadBytes) problems.push('no demonstrated VRAM storage and reuse');
  if (vram?.stats.backendErrors) problems.push('GPU cache backend errors');
  return problems;
}
