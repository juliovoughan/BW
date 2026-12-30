import { availableParallelism, freemem, totalmem } from 'node:os';
import { detectHardware } from '../../packages/simulation/src/hardware/calibration';

/** Shared 17.0 readers; effective OS/process limits, not dedicated RAM guarantees. */
export function nodeHardware() {
  const MiB = 1024 * 1024;
  return detectHardware({
    logicalCpus: availableParallelism,
    memoryMiB: () => {
      const limit = process.constrainedMemory();
      return Math.floor(Math.min(totalmem(), limit || Infinity) / MiB);
    },
    availableMemoryMiB: () => Math.floor(Math.min(freemem(), process.availableMemory()) / MiB),
  });
}
