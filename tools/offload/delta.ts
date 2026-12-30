/** Which points changed between two inputs of a retained box-count buffer set (`boxpool` in gpu-d3d11.cs). Pure. */

export interface PointInput { readonly xs: Float32Array; readonly ys: Float32Array }
/** Points [start, start + count) of both arrays. */
export interface PointRange { readonly start: number; readonly count: number }
export interface DeltaOptions { readonly maxRanges?: number; readonly maxChangedFraction?: number }

/** Matches MaxPoolRanges in gpu-d3d11.cs. */
export const maxDeltaRanges = 64;
/** One range header costs as much as the x and y of one point. */
export const rangeHeaderBytes = 8, pointBytes = 8;

const bits = (values: Float32Array) => new Uint32Array(values.buffer, values.byteOffset, values.length);

/**
 * Ascending, disjoint ranges covering every changed point; empty when nothing changed; null when a full upload is the
 * better choice. Bits are compared, not values: the retained copy must be the same bytes, and -0 or NaN would hide.
 */
export function planDelta(previous: PointInput, next: PointInput, options: DeltaOptions = {}): PointRange[] | null {
  const n = next.xs.length, maxRanges = options.maxRanges ?? maxDeltaRanges, maxChanged = n * (options.maxChangedFraction ?? 0.5);
  if (next.ys.length !== n || previous.xs.length !== n || previous.ys.length !== n) return null;
  const oldX = bits(previous.xs), oldY = bits(previous.ys), newX = bits(next.xs), newY = bits(next.ys);
  const ranges: { start: number; count: number }[] = [];
  let sent = 0;
  for (let i = 0; i < n; i++) {
    if (oldX[i] === newX[i] && oldY[i] === newY[i]) continue;
    const last = ranges.at(-1), gap = last ? i - (last.start + last.count) : 0;
    // A gap that costs no more than a new header is sent along: same bytes, two GPU copies fewer.
    if (last && gap * pointBytes <= rangeHeaderBytes) { last.count += gap + 1; sent += gap + 1; }
    else { ranges.push({ start: i, count: 1 }); sent++; }
    if (ranges.length > maxRanges || sent > maxChanged) return null;
  }
  return ranges;
}
