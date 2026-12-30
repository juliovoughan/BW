import type { Position } from '@blackwater/core';

interface IndexedCitizen { id: string; position: Position; alive: boolean }
interface Entry { position: Position; bucket: string }
function lowerBound(ids: readonly string[], id: string): number {
  let low = 0, high = ids.length;
  while (low < high) { const mid = (low + high) >>> 1; if (ids[mid]! < id) low = mid + 1; else high = mid; }
  return low;
}
function insert(map: Map<string, string[]>, key: string, id: string): void {
  const ids = map.get(key) ?? []; const at = lowerBound(ids, id);
  if (ids[at] !== id) ids.splice(at, 0, id); map.set(key, ids);
}
function remove(map: Map<string, string[]>, key: string, id: string): void {
  const ids = map.get(key); if (!ids) return;
  const at = lowerBound(ids, id); if (ids[at] === id) ids.splice(at, 1);
  if (!ids.length) map.delete(key);
}

/** Rebuildable deterministic buckets. Dense-cell sampling is bounded, not a promise of global nearest-neighbour order. */
export class CitizenSpatialIndex {
  private readonly entries = new Map<string, Entry>();
  private readonly buckets = new Map<string, string[]>();
  private readonly regions = new Map<string, string[]>();
  lastQueryExamined = 0;
  /** Counts every real change to membership or position. A snapshot taken at another version is stale. */
  version = 0;
  constructor(readonly bucketSize = 160) {
    if (!Number.isFinite(bucketSize) || bucketSize <= 0) throw new RangeError('Spatial bucket size must be positive.');
  }
  upsert(citizen: IndexedCitizen): void {
    const { id, position } = citizen;
    if (!citizen.alive) { this.remove(id); return; }
    if (![position.x, position.y].every(Number.isFinite)) {
      this.remove(id);
      throw new RangeError('Spatial coordinates must be finite.');
    }
    const bucket = this.key(position.regionId, Math.floor(position.x / this.bucketSize), Math.floor(position.y / this.bucketSize));
    const old = this.entries.get(id);
    // Membership lists are sorted by ID only. Movement within a list never changes its order.
    if (old?.bucket !== bucket) {
      if (old) remove(this.buckets, old.bucket, id);
      insert(this.buckets, bucket, id);
    }
    if (old?.position.regionId !== position.regionId) {
      if (old) remove(this.regions, old.position.regionId, id);
      insert(this.regions, position.regionId, id);
    }
    if (!old || old.position.x !== position.x || old.position.y !== position.y || old.position.regionId !== position.regionId) this.version++;
    this.entries.set(id, { position: { ...position }, bucket });
  }
  remove(id: string): void {
    const old = this.entries.get(id); if (!old) return;
    remove(this.buckets, old.bucket, id); remove(this.regions, old.position.regionId, id); this.entries.delete(id); this.version++;
  }
  regionIds(regionId: string): string[] { return [...this.regions.get(regionId) ?? []]; }
  get size(): number { return this.entries.size; }
  /** Sorted IDs of one region with the positions the index itself holds, for batch (accelerated) proximity work. */
  regionSnapshot(regionId: string): { version: number; ids: string[]; xs: Float64Array; ys: Float64Array } {
    const ids = this.regionIds(regionId), xs = new Float64Array(ids.length), ys = new Float64Array(ids.length);
    ids.forEach((id, i) => { const p = this.entries.get(id)!.position; xs[i] = p.x; ys[i] = p.y; });
    return { version: this.version, ids, xs, ys };
  }
  private plan(position: Position, radius: number, limit: number, maxExamined: number): { cells: string[][]; perCell: number } {
    if (![position.x, position.y].every(Number.isFinite) || !Number.isFinite(radius) || radius < 0 || !Number.isSafeInteger(limit) || limit < 0 || !Number.isSafeInteger(maxExamined) || maxExamined < 1) throw new RangeError('Invalid spatial query.');
    this.lastQueryExamined = 0; if (!limit) return { cells: [], perCell: 1 };
    const x0 = Math.floor((position.x - radius) / this.bucketSize), x1 = Math.floor((position.x + radius) / this.bucketSize);
    const y0 = Math.floor((position.y - radius) / this.bucketSize), y1 = Math.floor((position.y + radius) / this.bucketSize);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 4096) throw new RangeError('Spatial query covers too many buckets.');
    const cells: string[][] = [];
    if (!Number.isSafeInteger(x0) || !Number.isSafeInteger(x1) || !Number.isSafeInteger(y0) || !Number.isSafeInteger(y1)) {
      // A unit step may stall here, even for finite positions. Treat the sorted region
      // as one dense cell, retaining the usual sample budget and exact distance test.
      const ids = this.regions.get(position.regionId);
      if (ids?.length) cells.push(ids);
    } else {
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
        const ids = this.buckets.get(this.key(position.regionId, x, y)); if (ids?.length) cells.push(ids);
      }
    }
    return { cells, perCell: Math.max(1, Math.floor(maxExamined / Math.max(1, cells.length))) };
  }
  /**
   * What `query` returns when none of its sampled candidates is inside the disk, without touching a candidate:
   * `[]`, the same `lastQueryExamined` and the same argument errors. Valid ONLY if the caller has proven that no
   * region member other than the excluded one passes the axis-aligned box test (every match must pass it first).
   */
  skipQuery(position: Position, radius: number, limit = 12, maxExamined = 256): string[] {
    const { cells, perCell } = this.plan(position, radius, limit, maxExamined);
    if (!limit) return [];
    let examined = 0;
    for (const ids of cells) examined += Math.min(Math.min(ids.length, perCell), maxExamined - examined);
    this.lastQueryExamined = examined; return [];
  }
  query(position: Position, radius: number, limit = 12, excludeId?: string, maxExamined = 256): string[] {
    const { cells, perCell } = this.plan(position, radius, limit, maxExamined);
    if (!limit) return [];
    const matches: { id: string; distance: number }[] = [];
    for (const ids of cells) {
      const start = excludeId ? lowerBound(ids, excludeId) : 0;
      for (let offset = 0; offset < Math.min(ids.length, perCell) && this.lastQueryExamined < maxExamined; offset++) {
        const id = ids[(start + offset) % ids.length]!; this.lastQueryExamined++;
        if (id === excludeId) continue;
        const candidate = this.entries.get(id)!.position;
        const dx = candidate.x - position.x, dy = candidate.y - position.y;
        // Count the sample before rejecting it. Keep hypot (including its rounding) for the disk and ordering.
        if (Math.abs(dx) > radius || Math.abs(dy) > radius) continue;
        const distance = Math.hypot(dx, dy);
        if (distance <= radius) matches.push({ id, distance });
      }
    }
    return matches.sort((a, b) => a.distance - b.distance || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).slice(0, limit).map(match => match.id);
  }
  private key(region: string, x: number, y: number): string { return JSON.stringify([region, x, y]); }
}
