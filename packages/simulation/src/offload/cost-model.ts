export interface CostModelLimits {
  /** Samples kept per series. */
  readonly window: number;
  /** Samples needed before a median is trusted. */
  readonly trusted: number;
  /** First samples of each series that are thrown away (warm-up). */
  readonly discard: number;
  readonly maxSeries: number;
}

interface Series { readonly base: string; readonly size: number; discard: number; readonly work: number[]; readonly ms: number[] }

/** Sizes are compared in powers of two. */
export function sizeClass(amount: number): number { return Math.floor(Math.log2(amount)); }

export function validMs(ms: number): boolean { return Number.isFinite(ms) && ms >= 0; }

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b), middle = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/** Recent medians per (base, size class). Callers pass only positive finite work and valid times. */
export class CostModel {
  private readonly series = new Map<string, Series>();
  constructor(private readonly limits: CostModelLimits) {}

  get size(): number { return this.series.size; }
  clear(): void { this.series.clear(); }

  add(base: string, work: number, ms: number): void {
    const size = sizeClass(work), key = `${base}|${size}`;
    const entry = this.series.get(key) ?? { base, size, discard: this.limits.discard, work: [], ms: [] };
    // Reinserting keeps the map ordered by last sample, so the evicted series is the one unused for longest.
    this.series.delete(key); this.series.set(key, entry);
    if (this.series.size > this.limits.maxSeries) this.series.delete(this.series.keys().next().value!);
    if (entry.discard > 0) { entry.discard--; return; }
    entry.work.push(work); entry.ms.push(ms);
    if (entry.ms.length > this.limits.window) { entry.work.shift(); entry.ms.shift(); }
  }

  /** Trusted median, or a log-log interpolation between the nearest trusted sizes on both sides. Never an extrapolation. */
  estimate(base: string, work: number): number | null {
    const size = sizeClass(work), own = this.series.get(`${base}|${size}`);
    if (own && this.isTrusted(own)) return median(own.ms);
    let below: Series | null = null, above: Series | null = null;
    for (const entry of this.series.values()) {
      if (entry.base !== base || !this.isTrusted(entry)) continue;
      if (entry.size < size && (!below || entry.size > below.size)) below = entry;
      if (entry.size > size && (!above || entry.size < above.size)) above = entry;
    }
    if (!below || !above) return null;
    const x0 = Math.log(median(below.work)), x1 = Math.log(median(above.work));
    const y0 = logMs(below), y1 = logMs(above);
    return Math.exp(y0 + (y1 - y0) * (Math.log(work) - x0) / (x1 - x0));
  }

  /** Median of whatever this exact size has so far, trusted or not. */
  provisional(base: string, work: number): number | null {
    const own = this.series.get(`${base}|${sizeClass(work)}`);
    return own && own.ms.length > 0 ? median(own.ms) : null;
  }

  /** Highest trusted cost among smaller sizes (0 if none): a floor for this size, assuming more work is not cheaper. */
  smallerCost(base: string, work: number): number {
    const size = sizeClass(work); let cost = 0;
    for (const entry of this.series.values()) {
      if (entry.base === base && entry.size < size && this.isTrusted(entry)) cost = Math.max(cost, median(entry.ms));
    }
    return cost;
  }

  private isTrusted(entry: Series): boolean { return entry.ms.length >= this.limits.trusted; }
}

/** A coarse host clock can report 0 ms, which has no logarithm. */
function logMs(entry: Series): number { return Math.log(Math.max(median(entry.ms), 1e-6)); }
