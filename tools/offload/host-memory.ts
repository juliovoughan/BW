/**
 * Host memory that new work could use without swapping, read only. Null means it could not be established, and the policy
 * then keeps work on the CPU.
 *
 *  - Linux: `MemAvailable` from /proc/meminfo, the kernel's own estimate. It counts reclaimable page cache, which
 *    `MemFree` leaves out. A kernel without that line answers null: the free figure is not a substitute.
 *  - Windows: available physical memory, which already includes the standby cache.
 *  - Elsewhere: the free figure, a lower bound.
 *
 * A container limit below the machine's RAM caps the result. What remains of it is counted without reclaimable cache, so
 * inside a container this errs towards the CPU.
 */
import { readFileSync } from 'node:fs';
import { freemem, totalmem } from 'node:os';

export interface HostMemoryReaders {
  readonly platform: string;
  totalBytes(): number;
  freeBytes(): number;
  readText(path: string): string;
  /** Limit imposed on this process, 0 when there is none, and what remains under it. */
  limitBytes(): number;
  remainingBytes(): number;
}

const nodeReaders: HostMemoryReaders = {
  platform: process.platform, totalBytes: totalmem, freeBytes: freemem, readText: path => readFileSync(path, 'utf8'),
  limitBytes: () => process.constrainedMemory(), remainingBytes: () => process.availableMemory(),
};

/** `MemAvailable` in bytes, or null if the line is missing or malformed. */
export function linuxAvailableBytes(meminfo: string): number | null {
  const match = /^MemAvailable:[ \t]+(\d{1,15}) kB[ \t]*$/m.exec(meminfo);
  return match ? Number(match[1]) * 1024 : null;
}

export function hostAvailableBytes(readers: HostMemoryReaders = nodeReaders): number | null {
  try {
    const total = readers.totalBytes(), limit = readers.limitBytes();
    const machine = readers.platform === 'linux' ? linuxAvailableBytes(readers.readText('/proc/meminfo')) : readers.freeBytes();
    if (machine === null || !Number.isFinite(total)) return null;
    // An unlimited group reports 0 or a figure far above the installed RAM.
    const available = limit > 0 && limit < total ? Math.min(machine, readers.remainingBytes()) : machine;
    return Number.isFinite(available) && available >= 0 && available <= total ? available : null;
  } catch { return null; }
}
