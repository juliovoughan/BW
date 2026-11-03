/** Isolated representation experiment. Not a cache or second source of runtime truth. */
export const numericCitizenFields = ['hunger', 'energy', 'social', 'safety', 'health', 'x', 'y', 'nextDecisionAt', 'lastUpdateAt'] as const;
export type NumericCitizenField = typeof numericCitizenFields[number];
export type NumericCitizenRecord = Record<NumericCitizenField, number> & { id: string; regionId: string; alive: boolean; resident: boolean };
export type NumericCitizenPatch = Partial<Omit<NumericCitizenRecord, 'id'>>;
type Columns = Record<NumericCitizenField, Float64Array>;
const ALIVE = 1, RESIDENT = 2;
function columns(capacity: number): Columns {
  return Object.fromEntries(numericCitizenFields.map(field => [field, new Float64Array(capacity)])) as Columns;
}
function valid(record: NumericCitizenRecord): void {
  if (typeof record.id !== 'string' || !record.id || typeof record.regionId !== 'string' || !record.regionId) throw new Error('Numeric citizen requires stable ID and region ID');
  for (const field of numericCitizenFields) if (!Number.isFinite(record[field])) throw new Error(`Invalid numeric field ${field}`);
  if (typeof record.alive !== 'boolean' || typeof record.resident !== 'boolean') throw new Error('Numeric flags must be boolean');
  if (!record.alive && record.resident) throw new Error('A dead citizen cannot be an active resident');
}

/** Float64 columns preserve JS number precision. Slots are private and never persistent identity. */
export class NumericCitizenStore {
  private values: Columns;
  private flags: Uint8Array;
  private region: Uint32Array;
  private readonly regions: string[] = [];
  private readonly regionIndices = new Map<string, number>();
  private ids: (string | undefined)[];
  private readonly slots = new Map<string, number>();
  private readonly free: number[] = [];
  private length = 0;
  private allocated: number;
  constructor(capacity = 4) {
    if (!Number.isSafeInteger(capacity) || capacity < 0) throw new Error('Invalid capacity');
    this.allocated = Math.max(4, capacity); this.values = columns(this.allocated);
    this.flags = new Uint8Array(this.allocated); this.region = new Uint32Array(this.allocated); this.ids = new Array(this.allocated);
  }
  get size(): number { return this.slots.size; }
  get capacity(): number { return this.allocated; }
  /** Buffers only: excludes IDs, maps, region strings and JS runtime overhead. */
  get bufferBytes(): number { return this.allocated * (numericCitizenFields.length * Float64Array.BYTES_PER_ELEMENT + Uint8Array.BYTES_PER_ELEMENT + Uint32Array.BYTES_PER_ELEMENT); }
  has(id: string): boolean { return this.slots.has(id); }
  private index(id: string): number { const index = this.slots.get(id); if (index === undefined) throw new Error(`Unknown numeric citizen ${id}`); return index; }
  private grow(): void {
    const size = this.allocated * 2;
    if (!Number.isSafeInteger(size)) throw new Error('Numeric capacity overflow');
    const next = columns(size); for (const field of numericCitizenFields) next[field].set(this.values[field]);
    const flags = new Uint8Array(size); flags.set(this.flags); const region = new Uint32Array(size); region.set(this.region);
    this.values = next; this.flags = flags; this.region = region; this.ids.length = size; this.allocated = size;
  }
  private regionIndex(id: string): number {
    const old = this.regionIndices.get(id); if (old !== undefined) return old;
    const index = this.regions.length; if (index > 0xffffffff) throw new Error('Region index overflow');
    this.regions.push(id); this.regionIndices.set(id, index); return index;
  }
  private write(index: number, record: NumericCitizenRecord): void {
    for (const field of numericCitizenFields) this.values[field][index] = record[field];
    this.flags[index] = (record.alive ? ALIVE : 0) | (record.resident ? RESIDENT : 0); this.region[index] = this.regionIndex(record.regionId);
  }
  add(record: NumericCitizenRecord): void {
    valid(record); if (this.has(record.id)) throw new Error(`Duplicate numeric citizen ${record.id}`);
    if (!this.free.length && this.length === this.allocated) this.grow();
    const index = this.free.pop() ?? this.length++; this.slots.set(record.id, index); this.ids[index] = record.id; this.write(index, record);
  }
  get(id: string): NumericCitizenRecord {
    const index = this.index(id), numeric = Object.fromEntries(numericCitizenFields.map(field => [field, this.values[field][index]!])) as Record<NumericCitizenField, number>;
    return { id, regionId: this.regions[this.region[index]!]!, alive: Boolean(this.flags[index]! & ALIVE), resident: Boolean(this.flags[index]! & RESIDENT), ...numeric };
  }
  update(id: string, patch: NumericCitizenPatch): void {
    const previous = this.get(id), next = { ...previous, ...patch }; valid(next);
    if (!previous.alive && next.alive) throw new Error('A dead citizen cannot be restored through a numeric patch');
    this.write(this.index(id), next);
  }
  setResident(id: string, resident: boolean): void {
    const index = this.index(id);
    if (typeof resident !== 'boolean') throw new Error('Numeric residency must be boolean');
    if (resident && !(this.flags[index]! & ALIVE)) throw new Error('A dead citizen cannot return to the active population');
    this.flags[index] = resident ? this.flags[index]! | RESIDENT : this.flags[index]! & ~RESIDENT;
  }
  die(id: string): void { const index = this.index(id); this.flags[index] = this.flags[index]! & ~(ALIVE | RESIDENT); }
  /** Permanent removal is explicit; death and migration retain identity and values. */
  remove(id: string): void { const index = this.index(id); this.slots.delete(id); this.ids[index] = undefined; this.flags[index] = 0; this.free.push(index); }
  /** Releases holes/capacity without losing dead, emigrated, or returned citizens. */
  compact(): void {
    const records = this.records(), capacity = Math.max(4, records.length);
    this.values = columns(capacity); this.flags = new Uint8Array(capacity); this.region = new Uint32Array(capacity);
    this.ids = new Array(capacity); this.slots.clear(); this.free.length = 0; this.regions.length = 0; this.regionIndices.clear(); this.length = 0; this.allocated = capacity;
    for (const record of records) this.add(record);
  }
  /** Detached object adapter, deliberately included in benchmark materialization costs. */
  records(): NumericCitizenRecord[] { const result: NumericCitizenRecord[] = []; for (let index = 0; index < this.length; index++) { const id = this.ids[index]; if (id !== undefined) result.push(this.get(id)); } return result; }
  /** Synthetic dense numeric workload, not an alternative population decision algorithm. */
  advanceActive(minutes: number): void {
    if (!Number.isFinite(minutes) || minutes < 0) throw new Error('Invalid time delta');
    const v = this.values;
    for (let i = 0; i < this.length; i++) {
      if (this.ids[i] === undefined || (this.flags[i]! & (ALIVE | RESIDENT)) !== (ALIVE | RESIDENT)) continue;
      v.hunger[i] = Math.min(100, v.hunger[i]! + minutes * .07); v.energy[i] = Math.max(0, v.energy[i]! - minutes * .04);
      v.social[i] = Math.max(0, v.social[i]! - minutes * .018); v.safety[i] = Math.min(100, v.safety[i]! + minutes * .08);
      v.x[i] = v.x[i]! + minutes * .01; v.y[i] = v.y[i]! + minutes * .005; v.nextDecisionAt[i] = v.nextDecisionAt[i]! + minutes; v.lastUpdateAt[i] = v.lastUpdateAt[i]! + minutes;
    }
  }
}

/** Equivalent object control for the isolated benchmark and representation equivalence tests. */
export function advanceNumericObjects(records: Iterable<NumericCitizenRecord>, minutes: number): void {
  if (!Number.isFinite(minutes) || minutes < 0) throw new Error('Invalid time delta');
  for (const record of records) {
    if (!record.alive || !record.resident) continue;
    record.hunger = Math.min(100, record.hunger + minutes * .07); record.energy = Math.max(0, record.energy - minutes * .04);
    record.social = Math.max(0, record.social - minutes * .018); record.safety = Math.min(100, record.safety + minutes * .08);
    record.x += minutes * .01; record.y += minutes * .005; record.nextDecisionAt += minutes; record.lastUpdateAt += minutes;
  }
}
