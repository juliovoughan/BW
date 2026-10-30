import type { Position } from '@blackwater/core';

interface MovementCallbacks { position(): Position; move(to: Position): boolean; moved(): void; interact(): void; toggleInspector(): void }
const DIRECTIONS: Record<string, readonly [number, number]> = {
  w: [-1, -1], arrowup: [-1, -1], s: [1, 1], arrowdown: [1, 1],
  a: [-1, 1], arrowleft: [-1, 1], d: [1, -1], arrowright: [1, -1],
};

/** Input produces logical movement requests. Animation remains a renderer concern. */
export class BayControls {
  private readonly pressed = new Set<string>();
  private nextMoveAt = 0;
  private destination?: Position;
  private touchDirection?: readonly [number, number];
  private enabled = true;
  private readonly abortController = new AbortController();

  constructor(private readonly callbacks: MovementCallbacks) {
    const signal = this.abortController.signal;
    window.addEventListener('keydown', event => {
      if (!this.enabled || event.ctrlKey || event.metaKey || event.altKey || /INPUT|TEXTAREA|SELECT/.test((event.target as HTMLElement | null)?.tagName ?? '')) return;
      const key = event.key.toLowerCase();
      if (DIRECTIONS[key]) { event.preventDefault(); this.pressed.add(key); this.destination = undefined; }
      if (key === 'e' && !event.repeat) this.callbacks.interact();
      if (key === 'i' && !event.repeat) this.callbacks.toggleInspector();
    }, { signal });
    window.addEventListener('keyup', event => this.pressed.delete(event.key.toLowerCase()), { signal });
    window.addEventListener('blur', () => this.clear(), { signal });
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.clear(); }, { signal });
    for (const button of document.querySelectorAll<HTMLElement>('[data-direction]')) {
      button.addEventListener('pointerdown', event => {
        event.preventDefault(); this.destination = undefined;
        this.touchDirection = DIRECTIONS[button.dataset.direction ?? ''];
        button.classList.add('pressed'); button.setPointerCapture(event.pointerId);
      }, { signal });
      const release = () => { this.touchDirection = undefined; button.classList.remove('pressed'); };
      button.addEventListener('pointerup', release, { signal }); button.addEventListener('pointercancel', release, { signal });
    }
  }

  setEnabled(enabled: boolean): void { this.enabled = enabled; if (!enabled) this.clear(); }
  goTo(position: Position): void { this.destination = position; this.pressed.clear(); }
  clear(): void { this.pressed.clear(); this.touchDirection = undefined; this.destination = undefined; }

  update(now: number): void {
    if (!this.enabled || now < this.nextMoveAt) return;
    let dx = this.touchDirection?.[0] ?? 0;
    let dy = this.touchDirection?.[1] ?? 0;
    for (const key of this.pressed) { dx += DIRECTIONS[key]?.[0] ?? 0; dy += DIRECTIONS[key]?.[1] ?? 0; }
    const position = this.callbacks.position();
    if (!dx && !dy && this.destination) {
      dx = this.destination.x - position.x; dy = this.destination.y - position.y;
      if (Math.hypot(dx, dy) < 10) { this.destination = undefined; return; }
    }
    const distance = Math.hypot(dx, dy); if (!distance) return;
    this.nextMoveAt = now + 145;
    const step = Math.min(20, distance > 2 ? distance : 20);
    const to = { ...position, x: Math.round((position.x + dx / distance * step) * 100) / 100, y: Math.round((position.y + dy / distance * step) * 100) / 100 };
    const ok = this.callbacks.move(to);
    if (!ok) this.destination = undefined;
    else this.callbacks.moved();
  }

  destroy(): void { this.clear(); this.abortController.abort(); }
}
