import { Application, Container, Graphics, Sprite, Text, TextStyle, Texture } from 'pixi.js';
import type { Building, Citizen, Position, WorldState } from '@blackwater/core';
import { calendarAt } from '@blackwater/simulation';

export const MAP = { width: 1280, height: 1000, waterY: 860, tile: 20 } as const;
/** Replacement artwork can use this stable feet anchor and frame size. */
export const CHARACTER_FRAME = { width: 32, height: 48, anchorX: 0.5, anchorY: 0.94 } as const;
const SX = 1.4;
const SY = 0.7;
export const project = (p: Pick<Position, 'x' | 'y'>) => ({ x: (p.x - p.y) * SX, y: (p.x + p.y) * SY });
export const unproject = (x: number, y: number) => ({ x: (x / SX + y / SY) / 2, y: (y / SY - x / SX) / 2 });
const hash = (x: number, y: number) => ((Math.imul(x + 13, 73856093) ^ Math.imul(y + 37, 19349663)) >>> 0);
const cssColor = (color: number) => `#${(color >>> 0).toString(16).padStart(6, '0').slice(-6)}`;
function diamond(g: Graphics, x: number, y: number, color: number, alpha = 1): void {
  const p = project({ x, y });
  g.poly([p.x, p.y, p.x + 28, p.y + 14, p.x, p.y + 28, p.x - 28, p.y + 14]).fill({ color, alpha });
}

interface CharacterVisual { node: Container; sprite: Sprite; x: number; y: number; targetX: number; targetY: number; phase: number }
export interface SceneCallbacks { selectCitizen: (id: string) => void; selectBuilding: (id: string) => void; selectObject?: (id: string) => void; moveTo: (position: Position) => void }

export class BayScene {
  readonly app = new Application();
  readonly camera = new Container();
  private readonly terrain = new Graphics();
  private readonly objects = new Container();
  private readonly ambient = new Graphics();
  private readonly rain = new Graphics();
  private readonly selection = new Graphics();
  private readonly characters = new Map<string, CharacterVisual>();
  private readonly textures = new Map<string, Texture>();
  private world: WorldState;
  private selectedId?: string;
  private zoomLevel = 0.82;
  private follow = true;
  private pointerStart?: { x: number; y: number; cameraX: number; cameraY: number; time: number };
  private lastTime = performance.now();
  private elapsed = 0;
  private frameCallback?: () => void;
  private drawnBuildings = '';
  private drawnUsables = '';
  private readonly buildingLayer = new Container();
  private readonly resizeObserver: ResizeObserver;

  constructor(private readonly host: HTMLElement, world: WorldState, private readonly callbacks: SceneCallbacks) {
    this.world = world;
    this.resizeObserver = new ResizeObserver(() => this.resize());
  }

  async init(): Promise<void> {
    await this.app.init({ background: '#172932', antialias: false, resolution: Math.min(devicePixelRatio, 2), autoDensity: true, preference: 'webgl', resizeTo: this.host });
    this.host.appendChild(this.app.canvas);
    this.app.canvas.setAttribute('aria-label', 'Blackwater Bay. Use WASD ou setas para caminhar.');
    this.app.canvas.setAttribute('tabindex', '0');
    this.app.stage.addChild(this.camera, this.ambient, this.rain);
    this.camera.addChild(this.terrain, this.objects);
    this.objects.sortableChildren = true;
    this.objects.addChild(this.buildingLayer, this.selection);
    this.selection.zIndex = 10_000;
    this.buildTerrain();
    this.buildScenery();
    this.drawBuildings();
    this.installPointers();
    this.resizeObserver.observe(this.host);
    this.center();
    this.app.ticker.add(() => this.frame());
  }

  setWorld(world: WorldState): void {
    this.world = world;
    for (const entry of this.characters.values()) entry.node.destroy({ children: true });
    this.characters.clear();
    this.drawnBuildings = '';
    this.drawnUsables = '\u0000';
    this.drawBuildings();
    this.center();
  }

  setFrameCallback(callback: () => void): void { this.frameCallback = callback; }
  select(id?: string): void { this.selectedId = id; }
  zoom(delta: number): void {
    const old = this.zoomLevel;
    this.zoomLevel = Math.max(0.34, Math.min(1.6, this.zoomLevel + delta));
    const cx = this.host.clientWidth / 2;
    const cy = this.host.clientHeight / 2;
    this.camera.x = cx + (this.camera.x - cx) * this.zoomLevel / old;
    this.camera.y = cy + (this.camera.y - cy) * this.zoomLevel / old;
    this.camera.scale.set(this.zoomLevel);
  }
  center(): void {
    const p = project(this.world.player.position);
    this.camera.scale.set(this.zoomLevel);
    this.camera.position.set(this.host.clientWidth / 2 - p.x * this.zoomLevel, this.host.clientHeight / 2 - p.y * this.zoomLevel + 40);
    this.follow = true;
  }
  followPlayer(): void { this.follow = true; }
  screenToWorld(x: number, y: number): Position {
    const rect = this.app.canvas.getBoundingClientRect();
    const p = unproject((x - rect.left - this.camera.x) / this.zoomLevel, (y - rect.top - this.camera.y) / this.zoomLevel);
    return { ...p, regionId: 'coast' };
  }

  private resize(): void {
    this.app.renderer.resize(this.host.clientWidth, this.host.clientHeight);
    if (this.follow) this.center();
  }

  private installPointers(): void {
    const canvas = this.app.canvas;
    canvas.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      this.pointerStart = { x: event.clientX, y: event.clientY, cameraX: this.camera.x, cameraY: this.camera.y, time: performance.now() };
      canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener('pointermove', event => {
      const p = this.pointerStart;
      if (!p || Math.hypot(event.clientX - p.x, event.clientY - p.y) < 7) return;
      this.follow = false;
      this.camera.position.set(p.cameraX + event.clientX - p.x, p.cameraY + event.clientY - p.y);
    });
    canvas.addEventListener('pointerup', event => {
      const p = this.pointerStart;
      this.pointerStart = undefined;
      if (!p || Math.hypot(event.clientX - p.x, event.clientY - p.y) > 7) return;
      const position = this.screenToWorld(event.clientX, event.clientY);
      const projected = project(position);
      let nearest: Citizen | undefined;
      let nearestDistance = 24;
      for (const citizen of Object.values(this.world.citizens)) {
        if (!citizen.alive || !this.inViewport(citizen.position)) continue;
        const cp = project(citizen.position);
        const distance = Math.hypot(projected.x - cp.x, projected.y - (cp.y - 20));
        if (distance < nearestDistance) { nearestDistance = distance; nearest = citizen; }
      }
      if (nearest) { this.callbacks.selectCitizen(nearest.id); return; }
      const usable = Object.values(this.world.life?.objects ?? {}).find(object => Math.hypot(position.x - object.position.x, position.y - object.position.y) < 10);
      if (usable) { this.callbacks.selectObject?.(usable.id); return; }
      const building = Object.values(this.world.buildings).find(b => Math.abs(position.x - b.position.x) < b.width / 2 && Math.abs(position.y - b.position.y) < b.height / 2);
      if (building) this.callbacks.selectBuilding(building.id);
      else this.callbacks.moveTo(position);
    });
    canvas.addEventListener('pointercancel', () => { this.pointerStart = undefined; });
    canvas.addEventListener('wheel', event => { event.preventDefault(); this.zoom(event.deltaY > 0 ? -0.08 : 0.08); }, { passive: false });
    canvas.addEventListener('contextmenu', event => event.preventDefault());
  }

  private buildTerrain(): void {
    for (let y = 0; y < MAP.height; y += 20) for (let x = 0; x < MAP.width; x += 20) {
      const variant = hash(x, y) % 3;
      const road = Math.abs(y - 440) < 38 || (Math.abs(x - 650) < 36 && y < 760);
      const sand = y >= 780 && y < 860;
      const water = y >= 860;
      const deck = y >= 730 && y < 780;
      const woods = x < 180 && y < 680;
      const colors = water ? [0x284e5c, 0x2c5360, 0x2a505d] : sand ? [0xa49b77, 0xaaa17c, 0x9f9775] : deck ? [0x705f49, 0x77654c, 0x6c5b46] : road ? [0x424b4c, 0x454e4f, 0x3f4849] : woods ? [0x293f33, 0x304536, 0x2c4234] : [0x4a5b43, 0x4d5d44, 0x475840];
      diamond(this.terrain, x, y, colors[variant] ?? 0x4a5b43);
      const p = project({ x, y });
      if (water && hash(x, y) % 9 === 0) this.terrain.moveTo(p.x - 9, p.y + 12).lineTo(p.x + 5, p.y + 19).stroke({ color: 0x5c8990, width: 1, alpha: 0.5 });
      if (deck) this.terrain.moveTo(p.x - 28, p.y + 14).lineTo(p.x, p.y + 28).stroke({ color: 0x4c4439, width: 1, alpha: 0.5 });
      if (road && Math.abs(y - 440) < 10 && x % 60 === 0) this.terrain.poly([p.x - 6, p.y + 12, p.x + 5, p.y + 17, p.x + 5, p.y + 19, p.x - 6, p.y + 14]).fill(0xada681);
    }
    // Beach surf line and the small public marina.
    const a = project({ x: 0, y: 860 }); const b = project({ x: 1280, y: 860 });
    this.terrain.moveTo(a.x, a.y).lineTo(b.x, b.y).stroke({ color: 0xc2ccbb, width: 3, alpha: 0.6 });
    for (let y = 860; y < 980; y += 20) for (let x = 960; x < 1000; x += 20) diamond(this.terrain, x, y, (y / 20) % 2 ? 0x8a795a : 0x7a6c52);
    for (let x = 900; x < 1080; x += 20) diamond(this.terrain, x, 940, 0x8a795a);
  }

  private buildScenery(): void {
    for (let y = 60; y < 700; y += 70) for (let x = 40; x < 200; x += 54) {
      if (hash(x, y) % 5 === 0) continue;
      this.addTree(x + hash(x, y) % 26, y, hash(y, x) % 25);
    }
    for (const [x, y] of [[270, 610], [840, 640], [1120, 260], [1040, 620], [240, 170], [1180, 540]]) this.addTree(x!, y!, 13);
    // Low street lamps and benches live in the same depth-sorted layer as actors.
    for (const x of [260, 500, 760, 1000]) {
      const node = new Container(); const p = project({ x, y: 720 });
      node.position.set(p.x, p.y); node.zIndex = p.y;
      const g = new Graphics().rect(-2, -48, 4, 48).fill(0x283638).rect(-7, -51, 14, 8).fill(0xd7c89e).rect(-8, -53, 16, 3).fill(0x253539);
      g.ellipse(0, 0, 9, 4).fill({ color: 0x101a1a, alpha: 0.3 }); node.addChild(g); this.objects.addChild(node);
      const bench = new Graphics().rect(12, -4, 23, 5).fill(0x88704c).rect(13, -10, 22, 4).fill(0x9a8057).rect(15, -4, 2, 10).fill(0x303b39).rect(31, -4, 2, 10).fill(0x303b39);
      node.addChild(bench);
    }
    const title = new Text({ text: 'ATLÂNTICO', style: new TextStyle({ fontFamily: 'monospace', fontSize: 13, letterSpacing: 6, fill: 0x739096 }) });
    const p = project({ x: 630, y: 950 }); title.anchor.set(0.5); title.position.set(p.x, p.y); title.rotation = Math.atan(0.5); title.alpha = 0.7; this.camera.addChild(title);
  }

  private addTree(x: number, y: number, variation: number): void {
    const p = project({ x, y }); const g = new Graphics();
    g.ellipse(4, 2, 23, 10).fill({ color: 0x101b1d, alpha: 0.25 });
    g.rect(-4, -40, 8, 43).fill(0x554c3b);
    const size = 25 + variation / 4;
    g.poly([-size, -28, 0, -74 - variation / 2, size, -28]).fill(0x213c32);
    g.poly([-size + 5, -47, 0, -88 - variation / 2, size - 5, -47]).fill(0x2b4b3a);
    g.poly([-size + 12, -65, 0, -101 - variation / 2, size - 12, -65]).fill(0x38553e);
    g.position.set(p.x, p.y); g.zIndex = p.y; this.objects.addChild(g);
  }

  private drawBuildings(): void {
    const buildings = Object.values(this.world.buildings).filter(b => this.inViewport(b.position));
    const key = buildings.map(b => `${b.id}:${b.position.x}:${b.position.y}:${b.width}:${b.height}`).join('|');
    if (key === this.drawnBuildings) return;
    this.drawnBuildings = key;
    for (const node of [...this.buildingLayer.children]) node.destroy({ children: true });
    // Buildings must be siblings of characters to depth-sort correctly.
    for (const node of [...this.objects.children]) if ((node.label ?? '').startsWith('building:')) node.destroy({ children: true });
    for (const building of buildings) this.objects.addChild(this.makeBuilding(building));
  }

  private drawUsables(): void {
    const objects = Object.values(this.world.life?.objects ?? {}).filter(object => this.inViewport(object.position)).slice(0, 100);
    const key = objects.map(object => `${object.id}:${object.position.x}:${object.position.y}:${object.reservedBy ?? ''}`).join('|');
    if (key === this.drawnUsables) return;
    this.drawnUsables = key;
    for (const node of [...this.objects.children]) if ((node.label ?? '').startsWith('usable:')) node.destroy({ children: true });
    for (const object of objects) {
      const p = project(object.position), node = new Container();
      node.label = `usable:${object.id}`; node.position.set(p.x, p.y); node.zIndex = p.y;
      const color = object.reservedBy ? 0xd8b474 : object.definitionId.includes('bed') ? 0x88775b : object.definitionId.includes('fridge') ? 0xc1c9b7 : object.definitionId.includes('work') ? 0x668b96 : 0x7e9381;
      const icon = new Graphics().ellipse(0, 0, 10, 5).fill({ color: 0x111e20, alpha: 0.35 }).rect(-8, -16, 16, 15).fill(color).rect(-6, -13, 12, 3).fill(0x354a46);
      node.addChild(icon); node.eventMode = 'static'; node.cursor = 'pointer'; node.on('pointertap', () => this.callbacks.selectObject?.(object.id));
      this.objects.addChild(node);
    }
  }

  private makeBuilding(building: Building): Container {
    const node = new Container(); node.label = `building:${building.id}`;
    const { x, y } = building.position;
    const halfWidth = building.width / 2, halfHeight = building.height / 2;
    const a = project({ x: x - halfWidth, y: y - halfHeight });
    const b = project({ x: x + halfWidth, y: y - halfHeight });
    const c = project({ x: x + halfWidth, y: y + halfHeight });
    const d = project({ x: x - halfWidth, y: y + halfHeight });
    const height = building.kind === 'shop' ? 65 : 54;
    const g = new Graphics();
    g.poly([a.x + 10, a.y + 8, b.x + 12, b.y + 8, c.x + 12, c.y + 12, d.x + 12, d.y + 12]).fill({ color: 0x142322, alpha: 0.3 });
    const palette = building.kind === 'shop' ? [0x9d8969, 0x786b54, 0x42575b] : building.kind === 'clinic' ? [0xb7b6a1, 0x919887, 0x526161] : [0x8b8b73, 0x697261, 0x4b5752];
    g.poly([d.x, d.y, c.x, c.y, c.x, c.y - height, d.x, d.y - height]).fill(palette[0]!);
    g.poly([b.x, b.y, c.x, c.y, c.x, c.y - height, b.x, b.y - height]).fill(palette[1]!);
    g.poly([a.x, a.y - height, b.x, b.y - height, c.x, c.y - height, d.x, d.y - height]).fill(palette[2]!);
    g.poly([a.x, a.y - height, b.x, b.y - height, c.x, c.y - height, d.x, d.y - height, a.x, a.y - height]).stroke({ color: 0x324341, width: 2 });
    // Windows follow the two isometric wall directions.
    for (const fraction of [0.22, 0.7]) {
      const wx = d.x + (c.x - d.x) * fraction; const wy = d.y + (c.y - d.y) * fraction - height + 20;
      g.poly([wx, wy, wx + 15, wy + 7.5, wx + 15, wy + 23, wx, wy + 15.5]).fill(0xc1bea0);
      g.moveTo(wx + 7.5, wy + 3.5).lineTo(wx + 7.5, wy + 19).stroke({ color: 0x54625b, width: 2 });
    }
    const doorX = (b.x + c.x) / 2; const doorY = (b.y + c.y) / 2;
    g.poly([doorX - 8, doorY - 4, doorX + 8, doorY + 4, doorX + 8, doorY - 24, doorX - 8, doorY - 32]).fill(0x394e4d);
    if (building.kind === 'shop') {
      const awning = [d.x - 5, d.y - 37, c.x, c.y - 37, c.x + 8, c.y - 28, d.x + 3, d.y - 28];
      g.poly(awning).fill(0x82937c);
      const sign = new Text({ text: 'WARD’S GENERAL STORE', style: new TextStyle({ fontFamily: 'monospace', fontSize: 8, fill: 0xe6ddc6, letterSpacing: 0.7 }) });
      sign.anchor.set(0.5); sign.position.set((a.x + c.x) / 2, (a.y + c.y) / 2 - height - 7); node.addChild(sign);
    }
    node.addChildAt(g, 0); node.zIndex = c.y - 8;
    node.eventMode = 'static'; node.cursor = 'pointer';
    node.on('pointertap', () => this.callbacks.selectBuilding(building.id));
    return node;
  }

  private characterTexture(skin: number, hair: number, shirt: number, player: boolean, hairStyle = 'short', face = 'oval'): Texture {
    const key = `${skin}:${hair}:${shirt}:${player}:${hairStyle}:${face}`;
    const cached = this.textures.get(key); if (cached) return cached;
    const canvas = document.createElement('canvas'); canvas.width = CHARACTER_FRAME.width; canvas.height = CHARACTER_FRAME.height;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#1c2a2b'; ctx.fillRect(10, 39, 5, 6); ctx.fillRect(18, 39, 5, 6);
    ctx.fillStyle = '#36464a'; ctx.fillRect(11, 30, 5, 11); ctx.fillRect(17, 30, 5, 11);
    ctx.fillStyle = cssColor(shirt); ctx.fillRect(9, 20, 15, 14); ctx.fillRect(6, 22, 4, 10); ctx.fillRect(24, 22, 4, 10);
    ctx.fillStyle = cssColor(skin); ctx.fillRect(6, 31, 4, 4); ctx.fillRect(24, 31, 4, 4); ctx.fillRect(face === 'round' ? 10 : 11, 7, face === 'round' || face === 'square' ? 14 : 12, face === 'angular' ? 12 : 13); ctx.fillRect(14, 19, 7, 4);
    ctx.fillStyle = cssColor(hair);
    if (hairStyle !== 'shaved') { ctx.fillRect(10, hairStyle === 'curly' ? 3 : 5, 15, hairStyle === 'curly' ? 7 : 5); ctx.fillRect(10, 9, 4, hairStyle === 'long' || hairStyle === 'braids' ? 15 : 5); }
    if (hairStyle === 'long') ctx.fillRect(23, 8, 4, 15);
    if (hairStyle === 'braids') { ctx.fillRect(24, 9, 3, 18); ctx.fillStyle = '#baa57e'; ctx.fillRect(24, 21, 3, 2); }
    ctx.fillStyle = '#263435'; ctx.fillRect(19, 12, 2, 2);
    if (player) { ctx.fillStyle = '#d6b878'; ctx.fillRect(12, 22, 3, 9); ctx.fillRect(19, 22, 3, 9); }
    const texture = Texture.from(canvas); texture.source.scaleMode = 'nearest'; this.textures.set(key, texture); return texture;
  }

  private inViewport(p: Position): boolean { return p.x >= -100 && p.x <= MAP.width + 100 && p.y >= -100 && p.y <= MAP.height + 100; }

  private updateCharacter(id: string, position: Position, appearance: { skin: number; hair: number; shirt: number; hairStyle?: string; face?: string }, dt: number, player: boolean): void {
    let visual = this.characters.get(id);
    const p = project(position);
    if (!visual) {
      const node = new Container(); const shadow = new Graphics().ellipse(0, 0, player ? 12 : 9, 4).fill({ color: 0x111e20, alpha: 0.35 });
      if (player) shadow.ellipse(0, 0, 13, 6).stroke({ color: 0xd7bd7f, width: 1.5, alpha: 0.85 });
      const sprite = new Sprite(this.characterTexture(appearance.skin, appearance.hair, appearance.shirt, player, appearance.hairStyle, appearance.face)); sprite.anchor.set(CHARACTER_FRAME.anchorX, CHARACTER_FRAME.anchorY);
      node.addChild(shadow, sprite); node.eventMode = 'static'; node.cursor = player ? 'default' : 'pointer';
      if (!player) node.on('pointertap', () => this.callbacks.selectCitizen(id));
      this.objects.addChild(node);
      visual = { node, sprite, x: p.x, y: p.y, targetX: p.x, targetY: p.y, phase: hash(position.x, position.y) }; this.characters.set(id, visual);
    }
    visual.targetX = p.x; visual.targetY = p.y;
    const moving = Math.hypot(visual.x - p.x, visual.y - p.y) > 1;
    const lerp = 1 - Math.exp(-dt * (player ? 15 : 5));
    visual.x += (p.x - visual.x) * lerp; visual.y += (p.y - visual.y) * lerp;
    visual.sprite.y = moving ? -Math.abs(Math.sin(this.elapsed * 13 + visual.phase)) * 2 : 0;
    visual.node.position.set(visual.x, visual.y); visual.node.zIndex = visual.y;
  }

  private frame(): void {
    const now = performance.now(); const dt = Math.min(0.05, (now - this.lastTime) / 1000); this.lastTime = now; this.elapsed += dt;
    this.frameCallback?.();
    this.drawBuildings(); this.drawUsables();
    const active = new Set([this.world.player.id]);
    this.updateCharacter(this.world.player.id, this.world.player.position, this.world.life?.profiles[this.world.player.id]?.appearance ?? { skin: 0xd6b08b, hair: 0x423930, shirt: 0x8b9c91 }, dt, true);
    for (const citizen of Object.values(this.world.citizens)) if (citizen.alive && this.inViewport(citizen.position)) {
      active.add(citizen.id); this.updateCharacter(citizen.id, citizen.position, citizen.appearance, dt, false);
    }
    for (const [id, entry] of this.characters) if (!active.has(id)) { entry.node.destroy({ children: true }); this.characters.delete(id); }
    if (this.follow && !this.pointerStart) {
      const player = this.characters.get(this.world.player.id);
      if (player) {
        const targetX = this.host.clientWidth / 2 - player.x * this.zoomLevel;
        const targetY = this.host.clientHeight / 2 - player.y * this.zoomLevel + 35;
        this.camera.x += (targetX - this.camera.x) * Math.min(1, dt * 7);
        this.camera.y += (targetY - this.camera.y) * Math.min(1, dt * 7);
      }
    }
    this.selection.clear();
    if (this.selectedId) {
      const character = this.characters.get(this.selectedId);
      const b = this.world.buildings[this.selectedId];
      const object = this.world.life?.objects[this.selectedId];
      const p = character ? { x: character.x, y: character.y } : b ? project(b.position) : object ? project(object.position) : undefined;
      if (p) this.selection.ellipse(p.x, p.y + 1, 19, 9).stroke({ color: 0xd9c48e, width: 1.5, alpha: 0.8 });
    }
    const region = this.world.regions[this.world.player.position.regionId];
    const calendar = calendarAt(this.world.time);
    const hour = calendar.hour + calendar.minute / 60;
    const dayAmount = Math.max(0, Math.min(1, Math.sin((hour - 6) * Math.PI / 12) * 2));
    const night = (1 - dayAmount) * 0.43;
    this.ambient.clear().rect(0, 0, this.host.clientWidth, this.host.clientHeight).fill({ color: 0x071522, alpha: night + (region?.weather.condition === 'storm' ? 0.12 : 0) });
    this.rain.clear();
    if (region && ['rain', 'storm', 'snow'].includes(region.weather.condition)) {
      const isSnow = region.weather.condition === 'snow';
      const density = region.weather.condition === 'storm' ? 160 : 70;
      for (let i = 0; i < density; i++) {
        const x = (hash(i, 1) % this.host.clientWidth + this.elapsed * 80) % this.host.clientWidth;
        const y = (hash(i, 2) % this.host.clientHeight + this.elapsed * (isSnow ? 50 : 430)) % this.host.clientHeight;
        if (isSnow) this.rain.circle(x, y, 1.4).fill({ color: 0xe0e7e0, alpha: 0.6 });
        else this.rain.moveTo(x, y).lineTo(x - 4, y + 12).stroke({ color: 0xb2c3c7, width: 1, alpha: 0.3 });
      }
    }
  }

  destroy(): void {
    this.resizeObserver.disconnect(); this.app.destroy(true, { children: true, texture: false });
    for (const texture of this.textures.values()) texture.destroy(true);
  }
}
