import * as THREE from 'three';

/**
 * HTML layer drawn over the canvas: health bars, floating damage numbers, downed beacons and the
 * strategic-map icons. Elements are pooled by key; anything not touched during a frame is hidden.
 */
export class ScreenLayer {
  private readonly root: HTMLElement;
  private readonly pool = new Map<string, HTMLElement>();
  private readonly used = new Set<string>();
  private readonly v = new THREE.Vector3();
  private floaters: Array<{ el: HTMLElement; pos: THREE.Vector3; born: number; life: number }> = [];
  private w = innerWidth;
  private h = innerHeight;

  constructor(private readonly camera: THREE.Camera) {
    this.root = document.createElement('div');
    this.root.id = 'screen-layer';
    document.body.appendChild(this.root);
  }

  begin(): void {
    this.used.clear();
    this.w = innerWidth;
    this.h = innerHeight;
  }

  /** Project a world point. Returns null when it is behind the camera or off screen. */
  project(x: number, y: number, z: number): [number, number] | null {
    this.v.set(x, y, z).project(this.camera);
    if (this.v.z > 1 || this.v.z < -1 || Math.abs(this.v.x) > 1.1 || Math.abs(this.v.y) > 1.1) return null;
    return [(this.v.x + 1) * 0.5 * this.w, (1 - this.v.y) * 0.5 * this.h];
  }

  /** Get (or create) the pooled element for key and place it at a world point. */
  place(key: string, cls: string, x: number, y: number, z: number, html?: string, opacity = 1): HTMLElement | null {
    const p = this.project(x, y, z);
    if (!p || opacity <= 0.01) return null;
    let el = this.pool.get(key);
    if (!el) {
      el = document.createElement('div');
      this.root.appendChild(el);
      this.pool.set(key, el);
    }
    if (el.className !== cls) el.className = cls;
    if (html !== undefined && el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; }
    el.style.transform = `translate(${p[0].toFixed(1)}px, ${p[1].toFixed(1)}px)`;
    el.style.opacity = opacity.toFixed(2);
    el.style.display = '';
    this.used.add(key);
    return el;
  }

  healthBar(key: string, x: number, y: number, z: number, hp: number, kind: 'ally' | 'foe' | 'commander', opacity = 1): void {
    const pct = Math.max(0, Math.min(1, hp)) * 100;
    const el = this.place(key, `ov hpbar ${kind}`, x, y, z, '<i></i>', opacity);
    if (el) (el.firstElementChild as HTMLElement).style.width = `${pct.toFixed(0)}%`;
  }

  /** A floating combat text that rises and fades. */
  float(text: string, cls: string, x: number, y: number, z: number, life = 900): void {
    const el = document.createElement('div');
    el.className = `ov dmg ${cls}`;
    el.textContent = text;
    this.root.appendChild(el);
    this.floaters.push({ el, pos: new THREE.Vector3(x + (Math.random() - 0.5) * 0.4, y, z + (Math.random() - 0.5) * 0.4), born: performance.now(), life });
    if (this.floaters.length > 60) this.floaters.shift()!.el.remove();
  }

  end(now: number): void {
    for (const [k, el] of this.pool) if (!this.used.has(k) && el.style.display !== 'none') el.style.display = 'none';
    this.floaters = this.floaters.filter((f) => {
      const t = (now - f.born) / f.life;
      if (t >= 1) { f.el.remove(); return false; }
      const p = this.project(f.pos.x, f.pos.y + t * 1.2, f.pos.z);
      if (!p) { f.el.style.display = 'none'; return true; }
      f.el.style.display = '';
      f.el.style.transform = `translate(${p[0].toFixed(1)}px, ${p[1].toFixed(1)}px) scale(${(1.25 - t * 0.35).toFixed(2)})`;
      f.el.style.opacity = (t < 0.7 ? 1 : 1 - (t - 0.7) / 0.3).toFixed(2);
      return true;
    });
  }
}
