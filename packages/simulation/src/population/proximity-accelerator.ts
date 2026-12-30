/**
 * 17.5 opt-in proximity acceleration contract. The simulation never imports a backend: a host injects one.
 * A backend only answers a conservative question; the CPU index stays authoritative for every result.
 */

export interface ProximityAccelerator {
  /** Smallest and largest batch worth sending / allowed. Outside this range the CPU path is used. */
  readonly minBatch: number;
  readonly maxBatch: number;
  /**
   * Synchronous, bounded by the backend's own timeout. For point i, entry i is the number of points j (i itself
   * included) whose axis-aligned box test against point i passes, tested CONSERVATIVELY: a point that exactly passes
   * in float64 must always be counted. Extra points may be counted. Returns null for any failure.
   */
  boxCounts(xs: Float32Array, ys: Float32Array, radius: number): Uint32Array | null;
}

/** Largest coordinate magnitude a backend with 32-bit floats may be given. */
export const MAX_ACCELERATED_COORDINATE = 1e15;
/**
 * Smallest nonzero magnitude (coordinates and radius) a backend may be given. GPUs may flush float32 subnormals to zero;
 * above this threshold no operand, tolerance term or coordinate difference of the kernel can be subnormal, so flushing
 * cannot change a comparison. Smaller nonzero values use the CPU path.
 */
export const MIN_ACCELERATED_MAGNITUDE = 1e-30;
/** Relative slack that covers float32 conversion of both points and of the radius plus one subtraction. */
export const BOX_TOLERANCE = 1e-5;

/** Exact float64 reference: the box test `SpatialIndex.query` applies before its distance test. */
export function exactBoxCounts(xs: ArrayLike<number>, ys: ArrayLike<number>, radius: number): Uint32Array {
  const n = xs.length, counts = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = 0; j < n; j++) if (!(Math.abs(xs[j]! - xs[i]!) > radius || Math.abs(ys[j]! - ys[i]!) > radius)) c++;
    counts[i] = c;
  }
  return counts;
}

/**
 * Float32 conservative counts, written exactly as the GPU kernel computes them (every operation rounded to float32).
 * Used as the portable reference backend in tests and to prove the tolerance, never as the shipped fast path.
 */
export function conservativeBoxCounts(xs: Float32Array, ys: Float32Array, radius: number): Uint32Array {
  const f = Math.fround, n = xs.length, r = f(radius), counts = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = 0; j < n; j++) {
      const tx = f(f(BOX_TOLERANCE) * f(f(f(Math.abs(xs[i]!)) + f(Math.abs(xs[j]!))) + r));
      const ty = f(f(BOX_TOLERANCE) * f(f(f(Math.abs(ys[i]!)) + f(Math.abs(ys[j]!))) + r));
      if (f(Math.abs(f(xs[j]! - xs[i]!))) <= f(r + tx) && f(Math.abs(f(ys[j]! - ys[i]!))) <= f(r + ty)) c++;
    }
    counts[i] = c;
  }
  return counts;
}

/** True when float32 can carry these inputs conservatively. Anything else must use the CPU path. */
export function acceleratable(xs: ArrayLike<number>, ys: ArrayLike<number>, radius: number): boolean {
  if (!usable(radius) || radius < 0) return false;
  for (let i = 0; i < xs.length; i++) if (!usable(xs[i]!) || !usable(ys[i]!)) return false;
  return true;
}

/** Zero, or a finite magnitude within [MIN_ACCELERATED_MAGNITUDE, MAX_ACCELERATED_COORDINATE]. NaN fails every test. */
function usable(value: number): boolean {
  const magnitude = Math.abs(value);
  return magnitude === 0 || (magnitude >= MIN_ACCELERATED_MAGNITUDE && magnitude <= MAX_ACCELERATED_COORDINATE);
}
