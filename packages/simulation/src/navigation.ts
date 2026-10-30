import type { Building, Position, WorldState } from '@blackwater/core';

export const WORLD_BOUNDS = { width: 6400, height: 1000 } as const;
export const WALK_METRES_PER_MINUTE = 80;

function insideBuilding(position: Position, building: Building, margin = 2): boolean {
  return Math.abs(position.x - building.position.x) < building.width / 2 + margin
    && Math.abs(position.y - building.position.y) < building.height / 2 + margin;
}

export function isWalkable(world: WorldState, position: Position): boolean {
  if (!Number.isFinite(position.x) || !Number.isFinite(position.y) || !world.regions[position.regionId]) return false;
  if (position.x < 10 || position.x > WORLD_BOUNDS.width - 10 || position.y < 10 || position.y > 850) return false;
  return !Object.values(world.buildings).some(building => insideBuilding(position, building));
}

export function nearestRegion(world: WorldState, x: number, y: number): string {
  let nearest = world.player.position.regionId;
  let best = Infinity;
  for (const region of Object.values(world.regions)) {
    const squared = (region.center.x - x) ** 2 + (region.center.y - y) ** 2;
    if (squared < best) { best = squared; nearest = region.id; }
  }
  return nearest;
}

export function isSegmentWalkable(world: WorldState, from: Position, to: Position): boolean {
  const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / 4));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    if (!isWalkable(world, { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t, regionId: to.regionId })) return false;
  }
  return true;
}

/** Deterministic grid BFS. Uniform travel cost; bounded by the small prototype map. */
export function findWalkingRoute(world: WorldState, from: Position, to: Position, cell = 20): Position[] | undefined {
  if (!Number.isFinite(cell) || cell < 5 || cell > 200) throw new RangeError('Navigation cell size must be between 5 and 200 metres.');
  if (!isWalkable(world, from)) return undefined;
  if (!isWalkable(world, to)) return undefined;
  if (isSegmentWalkable(world, from, to)) return [from, to];
  const columns = Math.ceil(WORLD_BOUNDS.width / cell);
  const rows = Math.ceil(850 / cell);
  const key = (x: number, y: number) => y * columns + x;
  const startX = Math.floor(from.x / cell), startY = Math.floor(from.y / cell);
  const goalX = Math.floor(to.x / cell), goalY = Math.floor(to.y / cell);
  if (startX < 0 || startY < 0 || startX >= columns || startY >= rows || goalX < 0 || goalY < 0 || goalX >= columns || goalY >= rows) return undefined;
  const start = key(startX, startY), goal = key(goalX, goalY);
  const parent = new Int32Array(columns * rows).fill(-1);
  const queue = new Int32Array(parent.length);
  let head = 0, tail = 0;
  queue[tail++] = start; parent[start] = start;
  const occupied = Object.values(world.buildings);
  const open = (x: number, y: number): boolean => {
    const p = { x: Math.min(WORLD_BOUNDS.width - 10, (x + 0.5) * cell), y: Math.min(850, (y + 0.5) * cell), regionId: to.regionId };
    return !occupied.some(b => insideBuilding(p, b, cell / 2 + 2));
  };
  while (head < tail && parent[goal] === -1) {
    const current = queue[head++]!;
    const x = current % columns, y = Math.floor(current / columns);
    for (const [dx, dy] of [[1, 0], [0, 1], [-1, 0], [0, -1]] as const) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= columns || ny >= rows) continue;
      const next = key(nx, ny);
      if (parent[next] !== -1 || !open(nx, ny)) continue;
      parent[next] = current; queue[tail++] = next;
    }
  }
  if (parent[goal] === -1) return undefined;
  const reversed: Position[] = [to];
  for (let node = goal, visited = 0; node !== start; node = parent[node]!) {
    if (!Number.isSafeInteger(node) || node < 0 || node >= parent.length || ++visited > parent.length) throw new Error('Corrupted navigation predecessor chain.');
    reversed.push({ x: Math.min(WORLD_BOUNDS.width - 10, (node % columns + 0.5) * cell), y: Math.min(850, (Math.floor(node / columns) + 0.5) * cell), regionId: to.regionId });
  }
  const route = [from, ...reversed.reverse()];
  // String-pull only through verified free segments, preserving real collisions.
  const simplified: Position[] = [from];
  let anchor = 0;
  while (anchor < route.length - 1) {
    let farthest = anchor + 1;
    if (!isSegmentWalkable(world, route[anchor]!, route[farthest]!)) return undefined;
    while (farthest + 1 < route.length && isSegmentWalkable(world, route[anchor]!, route[farthest + 1]!)) farthest++;
    simplified.push(route[farthest]!); anchor = farthest;
  }
  return simplified;
}

export function routeLength(route: readonly Position[]): number {
  return route.slice(1).reduce((length, p, i) => length + Math.hypot(p.x - route[i]!.x, p.y - route[i]!.y), 0);
}

export function positionAlongRoute(route: readonly Position[], distance: number): Position {
  if (route.length === 0) throw new Error('Empty route.');
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1]!, b = route[i]!;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length > distance) {
      const t = length === 0 ? 1 : distance / length;
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, regionId: a.regionId };
    }
    distance -= length;
  }
  return { ...route[route.length - 1]! };
}
