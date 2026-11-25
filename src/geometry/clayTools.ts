// Free-form sculpting: what a touch does to the clay. Pure TS, no Three.js.
//
// Contacts live on the plane through the spin axis that faces the camera (x = distance from
// the axis, signed; y = height), because a webcam can't see depth. The tools act in the
// clay's own rotating frame: a finger held still against a spinning form sweeps a full ring
// over one turn, and against a stopped form it shapes one spot.
//
//   push   an extended fingertip: the clay can't be where the finger is; what it displaces
//          bulges up around the dent
//   scoop  a curled finger: the clay inside it is removed
//   grab   a pinch: the clay near it moves with it
//   palm   an open hand: a big, soft push that also smooths
//
// A contact first seen inside the clay (a hand passing in front of the form) is ignored
// until it has been outside.

import { ISO, gridI, gridJ, gridK, insideClay, type Clay } from './clay';

export type ToolKind = 'push' | 'scoop' | 'grab' | 'palm';

export type ClayContact = {
  /** stable across frames, e.g. "left-8", "right-pinch", "mouse" */
  id: string;
  kind: ToolKind;
  /** axis plane, mm */
  x: number;
  y: number;
  /** radius override, mm */
  radiusMm?: number;
  /** acts from the first frame even if it starts inside the clay (the mouse) */
  trusted?: boolean;
};

export type ClayParams = {
  /** per second: how fast the clay gives way to a touch */
  strength: number;
  /** radius of a pushing fingertip, mm */
  fingerMm: number;
  /** radius of a scooping (curled) finger, mm */
  scoopMm: number;
  /** radius of the open palm, mm */
  palmMm: number;
  /** radius of clay a pinch carries with it, mm */
  grabMm: number;
  /** 0..1: how much of the clay a push displaces comes back up as a bulge around it */
  volume: number;
  /** per second: smoothing where a finger pushes */
  smooth: number;
};

export type ContactState = 'idle' | 'free' | 'grab';
type Memory = { state: ContactState; kind: ToolKind; seenMs: number; x: number; y: number };
export type ClayMemory = Map<string, Memory>;

/** A contact unseen this long starts fresh, ms. Bridges short tracking dropouts. */
export const CLAY_FORGET_MS = 250;
const MAX_SUBSTEPS = 16;

/** Inclusive box of samples that changed. */
export type SampleBox = { i0: number; j0: number; k0: number; i1: number; j1: number; k1: number };

export type SculptFrame = {
  changed: boolean;
  /** the samples that changed this frame, or null */
  dirty: SampleBox | null;
  /** each contact's state after this frame */
  states: Map<string, ContactState>;
  /** ids of the contacts that changed the clay this frame */
  acting: Set<string>;
  /** clay removed (+) or added (-) this frame, mm^3 */
  removedMm3: number;
};

export type SculptOptions = {
  dt: number;
  nowMs: number;
  /** spin angle now and at the previous frame, radians (Three.js rotation.y of the form) */
  angle: number;
  prevAngle: number;
  params: ClayParams;
  /** called once, just before the first sample changes (take the undo snapshot here) */
  beforeChange?: () => void;
};

/** One frame of sculpting. Changes `clay` in place. */
export function sculpt(clay: Clay, contacts: ClayContact[], memory: ClayMemory, opts: SculptOptions): SculptFrame {
  const { dt, nowMs, angle, params } = opts;
  const frame: SculptFrame = { changed: false, dirty: null, states: new Map(), acting: new Set(), removedMm3: 0 };
  const ed = new Editor(clay, frame, opts.beforeChange);
  const amount = 1 - Math.exp(-params.strength * dt);
  // shortest way round from the previous angle
  const turn = ((((angle - opts.prevAngle + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI;
  const cos = Math.cos(angle), sin = Math.sin(angle);

  for (const c of contacts) {
    const m = memory.get(c.id);
    // a finger that curls or straightens (push <-> scoop) is still the same touch; a pinch is not
    const same = !!m && (m.kind === c.kind || (m.kind !== 'grab' && c.kind !== 'grab'));
    const prev = m && same && nowMs - m.seenMs <= CLAY_FORGET_MS ? m : null;
    const lx = c.x * cos, lz = c.x * sin; // the contact in the clay's frame
    let state: ContactState;
    if (c.kind === 'grab') {
      // a pinch grabs if it starts on or near clay; otherwise it waits until it is released
      state = prev ? prev.state : ed.anyClayNear(lx, c.y, lz, c.radiusMm ?? params.grabMm) ? 'grab' : 'idle';
    } else {
      const inside = insideClay(clay, lx, c.y, lz);
      state = prev?.state === 'free' || c.trusted || !inside ? 'free' : 'idle';
    }
    frame.states.set(c.id, state);
    memory.set(c.id, { state, kind: c.kind, seenMs: nowMs, x: c.x, y: c.y });
    if (state === 'idle' || dt <= 0) continue;

    const before = ed.writes;
    if (state === 'grab') {
      if (!prev) continue;
      const r = c.radiusMm ?? params.grabMm;
      let dx = c.x - prev.x, dy = c.y - prev.y;
      const len = Math.hypot(dx, dy), max = r / 2;
      if (len < 1e-3) continue;
      if (len > max) { dx *= max / len; dy *= max / len; }
      ed.drag(lx, c.y, lz, r, dx * cos, dy, dx * sin);
    } else {
      const r = c.radiusMm ?? (c.kind === 'scoop' ? params.scoopMm : c.kind === 'palm' ? params.palmMm : params.fingerMm);
      // sweep the arc the clay turned through under the finger, so a fast wheel leaves no gaps
      const steps = Math.min(MAX_SUBSTEPS, Math.max(1, Math.ceil((Math.abs(c.x) * Math.abs(turn)) / clay.cell)));
      for (let s = 1; s <= steps; s++) {
        const a = angle - turn * (1 - s / steps);
        const px = c.x * Math.cos(a), pz = c.x * Math.sin(a);
        const removed = ed.carve(px, c.y, pz, r, amount);
        if (c.kind !== 'scoop' && params.volume > 0 && removed > 0) ed.deposit(px, c.y, pz, r, removed * params.volume);
      }
      const s = 1 - Math.exp(-params.smooth * (c.kind === 'palm' ? 3 : 1) * dt);
      if (c.kind !== 'scoop' && s > 0 && ed.writes > before) ed.smooth(lx, c.y, lz, r + 2 * clay.cell, s);
    }
    if (ed.writes > before) frame.acting.add(c.id);
  }
  for (const [id, m] of memory) if (nowMs - m.seenMs > CLAY_FORGET_MS) memory.delete(id);
  frame.removedMm3 = (ed.removed / 255) * clay.cell ** 3;
  return frame;
}

let scratch = new Uint8Array(0);

/** The operations on the grid. Never writes the outermost samples (they stay air, which keeps
 *  the surface closed) and tracks what changed. */
class Editor {
  writes = 0;
  /** density removed minus density added, summed over samples */
  removed = 0;
  private readonly D: Uint8Array;
  private readonly sy: number;
  private readonly sz: number;

  constructor(private readonly clay: Clay, private readonly frame: SculptFrame, private readonly beforeChange?: () => void) {
    this.D = clay.data;
    this.sy = clay.nx;
    this.sz = clay.nx * clay.ny;
  }

  private set(i: number, j: number, k: number, value: number): void {
    const o = i + this.sy * j + this.sz * k, old = this.D[o];
    const v = value < 0 ? 0 : value > 255 ? 255 : value;
    if (v === old) return;
    if (!this.frame.changed) { this.beforeChange?.(); this.frame.changed = true; }
    this.D[o] = v;
    this.removed += old - v;
    this.writes++;
    const d = this.frame.dirty;
    if (!d) this.frame.dirty = { i0: i, j0: j, k0: k, i1: i, j1: j, k1: k };
    else {
      if (i < d.i0) d.i0 = i; if (i > d.i1) d.i1 = i;
      if (j < d.j0) d.j0 = j; if (j > d.j1) d.j1 = j;
      if (k < d.k0) d.k0 = k; if (k > d.k1) d.k1 = k;
    }
  }

  /** the writable samples within `reach` mm of a point: [i0, i1, j0, j1, k0, k1] inclusive */
  private box(x: number, y: number, z: number, reach: number): [number, number, number, number, number, number] {
    const c = this.clay, g = reach / c.cell;
    const fi = gridI(c, x), fj = gridJ(c, y), fk = gridK(c, z);
    return [
      Math.max(1, Math.floor(fi - g)), Math.min(c.nx - 2, Math.ceil(fi + g)),
      Math.max(1, Math.floor(fj - g)), Math.min(c.ny - 2, Math.ceil(fj + g)),
      Math.max(1, Math.floor(fk - g)), Math.min(c.nz - 2, Math.ceil(fk + g)),
    ];
  }

  /** distance in mm from sample (i, j, k) to a point given in grid coordinates */
  private dist(i: number, j: number, k: number, fi: number, fj: number, fk: number): number {
    const a = i - fi, b = j - fj, c = k - fk;
    return Math.sqrt(a * a + b * b + c * c) * this.clay.cell; // not Math.hypot: this runs per sample
  }

  anyClayNear(x: number, y: number, z: number, reach: number): boolean {
    const c = this.clay, [i0, i1, j0, j1, k0, k1] = this.box(x, y, z, reach);
    const fi = gridI(c, x), fj = gridJ(c, y), fk = gridK(c, z);
    for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      if (this.D[i + this.sy * j + this.sz * k] > ISO && this.dist(i, j, k, fi, fj, fk) <= reach) return true;
    }
    return false;
  }

  /** Ease the clay out of a sphere. Returns the density removed (summed over samples). */
  carve(x: number, y: number, z: number, r: number, amount: number): number {
    const c = this.clay, [i0, i1, j0, j1, k0, k1] = this.box(x, y, z, r + c.cell);
    const fi = gridI(c, x), fj = gridJ(c, y), fk = gridK(c, z);
    let removed = 0;
    for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const old = this.D[i + this.sy * j + this.sz * k];
      if (old === 0) continue;
      // what the clay may be here: air inside the sphere, ramping up over one cell at its edge
      const allowed = Math.round(ISO - ISO * Math.min(1, Math.max(-1, (r - this.dist(i, j, k, fi, fj, fk)) / c.cell)));
      if (old <= allowed) continue;
      const v = Math.max(allowed, Math.floor(old - (old - allowed) * amount));
      removed += old - v;
      this.set(i, j, k, v);
    }
    return removed;
  }

  /** Put `density` (summed over samples) back as a bulge on the surface just around a sphere. */
  deposit(x: number, y: number, z: number, r: number, density: number): void {
    const c = this.clay, D = this.D, sy = this.sy, sz = this.sz;
    const width = 3 * c.cell, inner = r + c.cell / 2;
    const [i0, i1, j0, j1, k0, k1] = this.box(x, y, z, r + width);
    const fi = gridI(c, x), fj = gridJ(c, y), fk = gridK(c, z);
    const at: number[] = [], weight: number[] = [];
    let total = 0;
    for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const o = i + sy * j + sz * k;
      if (D[o] === 255) continue;
      const d = this.dist(i, j, k, fi, fj, fk);
      if (d < inner || d > r + width) continue;
      // only on or right next to the surface: clay grows outward from where it already is
      if (D[o] === 0 && !(D[o - 1] > ISO || D[o + 1] > ISO || D[o - sy] > ISO || D[o + sy] > ISO || D[o - sz] > ISO || D[o + sz] > ISO)) continue;
      const w = 1 - (d - r) / width;
      at.push(i, j, k);
      weight.push(w);
      total += w;
    }
    if (total <= 0) return;
    for (let n = 0; n < weight.length; n++) {
      const i = at[n * 3], j = at[n * 3 + 1], k = at[n * 3 + 2];
      this.set(i, j, k, D[i + sy * j + sz * k] + Math.round((density * weight[n]) / total));
    }
  }

  /** Move the clay near a point by (dx, dy, dz) mm, fully at the center and fading to nothing
   *  at radius r, so what a pinch holds follows it and the rest stretches. */
  drag(x: number, y: number, z: number, r: number, dx: number, dy: number, dz: number): void {
    const c = this.clay;
    const [i0, i1, j0, j1, k0, k1] = this.box(x, y, z, r);
    const src = this.snapshot(i0, i1, j0, j1, k0, k1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) / c.cell) + 1);
    const fi = gridI(c, x), fj = gridJ(c, y), fk = gridK(c, z);
    const gx = dx / c.cell, gy = dy / c.cell, gz = dz / c.cell;
    for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const d = this.dist(i, j, k, fi, fj, fk);
      if (d >= r) continue;
      const w = (1 - (d / r) ** 2) ** 2;
      this.set(i, j, k, Math.round(this.sample(src, i - gx * w, j - gy * w, k - gz * w)));
    }
  }

  /** Blend the clay near a point toward the average of its neighbors. */
  smooth(x: number, y: number, z: number, r: number, amount: number): void {
    const c = this.clay, sy = this.sy, sz = this.sz;
    const [i0, i1, j0, j1, k0, k1] = this.box(x, y, z, r);
    const src = this.snapshot(i0, i1, j0, j1, k0, k1, 1);
    const fi = gridI(c, x), fj = gridJ(c, y), fk = gridK(c, z);
    for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const d = this.dist(i, j, k, fi, fj, fk);
      if (d >= r) continue;
      const o = i + sy * j + sz * k;
      const avg = (src[o] * 2 + src[o - 1] + src[o + 1] + src[o - sy] + src[o + sy] + src[o - sz] + src[o + sz]) / 8;
      this.set(i, j, k, Math.round(src[o] + (avg - src[o]) * amount * (1 - d / r)));
    }
  }

  /** a copy of a box of samples (plus a margin) as they are now, to read from while writing.
   *  Same indexing as the grid; samples outside the copied box are stale. */
  private snapshot(i0: number, i1: number, j0: number, j1: number, k0: number, k1: number, margin: number): Uint8Array {
    const c = this.clay;
    if (scratch.length !== this.D.length) scratch = new Uint8Array(this.D.length);
    const a = Math.max(0, i0 - margin), b = Math.min(c.nx - 1, i1 + margin);
    for (let k = Math.max(0, k0 - margin); k <= Math.min(c.nz - 1, k1 + margin); k++) {
      for (let j = Math.max(0, j0 - margin); j <= Math.min(c.ny - 1, j1 + margin); j++) {
        const o = this.sy * j + this.sz * k;
        scratch.set(this.D.subarray(o + a, o + b + 1), o + a);
      }
    }
    return scratch;
  }

  /** trilinear sample of a copy at fractional grid coordinates; air outside the grid */
  private sample(src: Uint8Array, fi: number, fj: number, fk: number): number {
    const c = this.clay;
    if (!(fi >= 0 && fj >= 0 && fk >= 0 && fi <= c.nx - 1 && fj <= c.ny - 1 && fk <= c.nz - 1)) return 0;
    const i = Math.min(c.nx - 2, Math.floor(fi)), j = Math.min(c.ny - 2, Math.floor(fj)), k = Math.min(c.nz - 2, Math.floor(fk));
    const u = fi - i, v = fj - j, w = fk - k, sy = this.sy, sz = this.sz;
    const o = i + sy * j + sz * k;
    const a = src[o] * (1 - u) + src[o + 1] * u, b = src[o + sy] * (1 - u) + src[o + sy + 1] * u;
    const e = src[o + sz] * (1 - u) + src[o + sz + 1] * u, f = src[o + sz + sy] * (1 - u) + src[o + sz + sy + 1] * u;
    return (a * (1 - v) + b * v) * (1 - w) + (e * (1 - v) + f * v) * w;
  }
}
