/**
 * What a kernel needs its data to look like, and the way there and back: host records -> checked, packed arrays -> kernel ->
 * checked results in the host's own order. Pure, like the policy; the host measures what each step costs.
 *
 * A layout describes ONE kernel on the APIs where that kernel exists. Any other API is refused by name, so nothing here is
 * a claim about CUDA, HIP, Vulkan or any backend that nobody wrote. Every refusal means: do this work on the CPU.
 *
 * Packing reads world data and copies it. It never reorders, rounds or replaces anything the simulation keeps.
 */
import { acceleratable, exactBoxCounts } from '../population/proximity-accelerator';
import type { AdapterCapabilities } from './contract';

export type HostScalar = 'float64' | 'uint32' | 'byte';
export type DeviceScalar = 'float64' | 'float32' | 'uint32' | 'byte';
const scalarBytes: Readonly<Record<DeviceScalar, number>> = { float64: 8, float32: 4, uint32: 4, byte: 1 };

/**
 * identical: every value survives bit for bit.
 * conservative: values are rounded, and the kernel's own tolerance makes its answer safe for a stated range of operands.
 */
export type Conversion = 'identical' | 'conservative';

/** One array per field (structure of arrays); a field's elements are contiguous. */
export interface FieldLayout {
  readonly name: string;
  readonly host: HostScalar;
  readonly device: DeviceScalar;
  readonly conversion: Conversion;
}

export interface KernelLayout {
  /** The operation id, version included: another version of a kernel has another layout. */
  readonly operation: string;
  /** APIs for which this kernel has been written. */
  readonly apis: readonly string[];
  readonly inputs: readonly FieldLayout[];
  readonly outputs: readonly FieldLayout[];
  readonly maxItems: number;
  /** Every field starts at a multiple of this, counted from the start of the data. */
  readonly alignmentBytes: number;
  /**
   * What one item's result depends on. 'none': nothing else. 'whole-batch': all items of the batch, so it must never be split,
   * and the result is void as soon as any input changes.
   */
  readonly dependencies: 'none' | 'whole-batch';
  /** identical-bytes: the output is the input. upper-bound: never below the exact CPU answer, but possibly above it. */
  readonly result: 'identical-bytes' | 'upper-bound';
}

/** `boxcount` and `boxpool` in gpu-d3d11.cs: MaxBoxPoints, structured buffers with a 4-byte stride, one array per axis. */
export const boxCountLayout: KernelLayout = {
  operation: 'proximity.box-count/1', apis: ['d3d11'],
  inputs: [{ name: 'x', host: 'float64', device: 'float32', conversion: 'conservative' }, { name: 'y', host: 'float64', device: 'float32', conversion: 'conservative' }],
  outputs: [{ name: 'count', host: 'uint32', device: 'uint32', conversion: 'identical' }],
  maxItems: 4096, alignmentBytes: 4, dependencies: 'whole-batch', result: 'upper-bound',
};
/** `cput` and `cget`: opaque bytes, MaxCacheEntryBytes. There is nothing to rearrange; SHA-256 checks the way back. */
export const coldPageLayout: KernelLayout = {
  operation: 'cold-page.read/1', apis: ['d3d11'],
  inputs: [{ name: 'page', host: 'byte', device: 'byte', conversion: 'identical' }],
  outputs: [{ name: 'page', host: 'byte', device: 'byte', conversion: 'identical' }],
  maxItems: 8 * 2 ** 20, alignmentBytes: 1, dependencies: 'none', result: 'identical-bytes',
};

export type LayoutRefusal =
  | 'operation-unsupported' | 'api-unsupported' | 'type-unsupported' | 'conversion-unsupported' | 'byte-order' | 'bad-layout'
  | 'empty' | 'too-many-items' | 'buffer-too-large'
  | 'length-mismatch' | 'duplicate-id' | 'value-out-of-range'
  | 'stale-input' | 'result-invalid';
export interface Refused { readonly refused: LayoutRefusal }
const refuse = (refused: LayoutRefusal): Refused => ({ refused });

export interface PlacedField { readonly name: string; readonly device: DeviceScalar; readonly offset: number; readonly bytes: number }
/** Exact sizes for a number of items, without any request header. */
export interface LayoutPlan {
  readonly items: number;
  readonly inputs: readonly PlacedField[]; readonly uploadBytes: number;
  readonly outputs: readonly PlacedField[]; readonly readbackBytes: number;
}

/** The helpers read little-endian; typed arrays use the host's order. */
export const hostIsLittleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

/** Whether a backend can take this kernel's data at all, whatever the number of items. */
export function layoutObstacle(layout: KernelLayout, adapter: AdapterCapabilities, littleEndian = hostIsLittleEndian): LayoutRefusal | null {
  const fields = [...layout.inputs, ...layout.outputs];
  if (!adapter.operations.includes(layout.operation)) return 'operation-unsupported';
  if (!layout.apis.includes(adapter.api)) return 'api-unsupported';
  if (!layout.inputs.length || !layout.outputs.length || !Number.isSafeInteger(layout.maxItems) || layout.maxItems < 1
    || !Number.isSafeInteger(layout.alignmentBytes) || layout.alignmentBytes < 1) return 'bad-layout';
  if (fields.some(field => field.device === 'float64') && !adapter.doubles) return 'type-unsupported';
  // The same type is the same bits. A narrower one loses some, so it must not be declared harmless.
  if (fields.some(field => field.host !== field.device && !(field.host === 'float64' && field.device === 'float32' && field.conversion === 'conservative'))) return 'conversion-unsupported';
  if (!littleEndian && fields.some(field => scalarBytes[field.device] > 1)) return 'byte-order';
  return null;
}

function place(fields: readonly FieldLayout[], items: number, alignment: number): { placed: PlacedField[]; bytes: number } {
  const placed: PlacedField[] = [];
  let end = 0;
  for (const field of fields) {
    const offset = Math.ceil(end / alignment) * alignment, bytes = items * scalarBytes[field.device];
    placed.push({ name: field.name, device: field.device, offset, bytes });
    end = offset + bytes;
  }
  return { placed, bytes: end };
}

export function planLayout(layout: KernelLayout, adapter: AdapterCapabilities, items: number, littleEndian = hostIsLittleEndian): LayoutPlan | Refused {
  const obstacle = layoutObstacle(layout, adapter, littleEndian);
  if (obstacle) return refuse(obstacle);
  if (!(items >= 1)) return refuse('empty');
  if (!Number.isSafeInteger(items) || items > layout.maxItems) return refuse('too-many-items');
  const inputs = place(layout.inputs, items, layout.alignmentBytes), outputs = place(layout.outputs, items, layout.alignmentBytes);
  // Also false for NaN, and for any total too large to be an exact integer.
  const fits = (bytes: number) => Number.isSafeInteger(bytes) && bytes <= adapter.maxBufferBytes;
  if (!fits(inputs.bytes) || !fits(outputs.bytes)) return refuse('buffer-too-large');
  return { items, inputs: inputs.placed, uploadBytes: inputs.bytes, outputs: outputs.placed, readbackBytes: outputs.bytes };
}

// ---- box counts: points with an identity <-> two float32 arrays -------------------------------------------------------

/** One batch as the host has it: parallel arrays in any order. `revision` identifies the state the positions belong to. */
export interface PointBatch {
  readonly ids: readonly string[];
  readonly xs: ArrayLike<number>; readonly ys: ArrayLike<number>;
  readonly radius: number;
  readonly revision: number;
}
export interface PackedPoints {
  readonly plan: LayoutPlan;
  readonly xs: Float32Array; readonly ys: Float32Array;
  readonly radius: number;
  readonly revision: number;
  /** The caller's index of the point in each slot. */
  readonly order: Uint32Array;
}

/**
 * Slots are ordered by id (UTF-16 code units, no locale), so that an entity keeps its slot when the caller only iterates
 * differently; a delta upload then sees what moved, not what was shuffled. The caller's arrays are not touched.
 */
export function packPoints(batch: PointBatch, adapter: AdapterCapabilities, littleEndian = hostIsLittleEndian): PackedPoints | Refused {
  const { ids, xs, ys, radius, revision } = batch, n = ids.length;
  if (xs.length !== n || ys.length !== n) return refuse('length-mismatch');
  const plan = planLayout(boxCountLayout, adapter, n, littleEndian);
  if ('refused' in plan) return plan;
  // Judged on the float64 values, before anything is rounded.
  if (!acceleratable(xs, ys, radius)) return refuse('value-out-of-range');
  const order = Uint32Array.from({ length: n }, (_, i) => i);
  order.sort((a, b) => ids[a]! < ids[b]! ? -1 : ids[a]! > ids[b]! ? 1 : 0);
  const packedXs = new Float32Array(n), packedYs = new Float32Array(n);
  for (let slot = 0; slot < n; slot++) {
    const i = order[slot]!;
    // One result per entity needs one slot per entity.
    if (slot && ids[i] === ids[order[slot - 1]!]) return refuse('duplicate-id');
    packedXs[slot] = xs[i]!; packedYs[slot] = ys[i]!;
  }
  return { plan, xs: packedXs, ys: packedYs, radius, revision, order };
}

/** Results in the caller's order. `revision` is the state now: a result for any other state is void. */
export function unpackCounts(packed: PackedPoints, counts: Uint32Array, revision: number): Uint32Array | Refused {
  const n = packed.order.length;
  if (revision !== packed.revision) return refuse('stale-input');
  if (counts.length !== n) return refuse('result-invalid');
  const result = new Uint32Array(n);
  for (let slot = 0; slot < n; slot++) {
    const count = counts[slot]!;
    // Every point is inside its own box, and none can count more than the batch.
    if (count < 1 || count > n) return refuse('result-invalid');
    result[packed.order[slot]!] = count;
  }
  return result;
}

/**
 * Compares up to `samples` evenly spread points with the exact float64 answer. An upper bound must not be below it. This
 * finds a wrong layout or a wrong order cheaply; it does not prove every count, so the counts stay advisory.
 */
export function checkUpperBound(batch: PointBatch, counts: Uint32Array, samples = 4): boolean {
  const n = batch.ids.length, checked = Math.min(n, samples), { xs, ys, radius } = batch;
  if (counts.length !== n) return false;
  for (let k = 0; k < checked; k++) {
    const i = Math.floor(k * n / checked);
    let exact = 0;
    for (let j = 0; j < n; j++) if (!(Math.abs(xs[j]! - xs[i]!) > radius || Math.abs(ys[j]! - ys[i]!) > radius)) exact++;
    if (counts[i]! < exact) return false;
  }
  return true;
}

/** The CPU answer to the same question, in the same order: what every refusal falls back to. */
export const cpuBoxCounts = (batch: PointBatch): Uint32Array => exactBoxCounts(batch.xs, batch.ys, batch.radius);
