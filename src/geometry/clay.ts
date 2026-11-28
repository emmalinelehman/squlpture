// Free-form clay: the form as a signed distance field on a 3D grid, stored as sparse bricks.
// Pure TS, no Three.js.
//
// Each sample holds the distance to the surface, positive inside the clay, in hundredths of
// a cell (Int16), clamped to a band of BAND_CELLS cells each side of the surface. The surface
// is where the field crosses ISO. A distance has real precision (0.01 mm on 1 mm cells), so
// the surface between samples sits where it should on any slope: no terraces. Edits leave
// the field stretched or blurred; redistance() (redistance.ts) makes it a true distance again.
//
// A stored value v stands for (v - ISO) / 100 cells, and ISO is half a step below zero, so no
// sample is ever exactly on the surface.
//
// Units are mm, Y-up. Sample (i, j, k) is at
//   x = (i - (nx - 1) / 2) * cell,  y = (j - 0.5) * cell,  z = (k - (nz - 1) / 2) * cell
// so the spin axis passes through samples, and the bed (y = 0) lies half way between the
// layers j = 0 and j = 1. Every sample on the edge of the grid is always air, which keeps the
// surface closed. No sample is further inside than it is above the bed, and the layer under
// the bed mirrors the one above it (fixBed), so a form that stands on the bed has its base
// at exactly y = 0. Tools never write the edge.
//
// Storage: the grid is cut into bricks of 8 x 8 x 8 samples. Only bricks within the band of
// the surface hold data; a brick of all air is null and a brick deep inside the clay is the
// shared SOLID_BRICK, so empty space and the inside of the form cost nothing to store, copy,
// save or mesh. Bricks are never changed in place: an edit puts a new brick in the table, so a
// copy of the clay (an undo step) is a copy of the table and shares every brick that did not
// change.
//
// Code that reads many samples (the sculpt tools, the mesher, the print solid) works on a
// dense copy, kept in step with the bricks by denseView() and written back by commitDense().

import { distanceToPolyline } from './checks';
import type { ProfilePoint } from './outline';
import { shapeOutline, type Shape } from './shape';

/** The two cell sizes the app offers, mm: normal, and fine detail (8 times the samples and 4
 *  times the triangles: slower to shape and heavier to draw). */
export const CELL_MM = 2, FINE_CELL_MM = 1;
let workCell = CELL_MM;
/** The cell size new clay is made with, and files are brought to, mm. */
export const workingCell = () => workCell;
export function setWorkingCell(mm: number): void {
  workCell = mm === FINE_CELL_MM ? FINE_CELL_MM : CELL_MM;
}
/** between two sample values, so no sample ever sits exactly on the surface */
export const ISO = -0.5;
/** field steps per cell */
export const UNIT = 100;
/** the field is clamped this many cells each side of the surface */
export const BAND_CELLS = 3;
/** the value of a sample deep inside the clay, and of one out in the air */
export const SOLID = BAND_CELLS * UNIT, AIR = -BAND_CELLS * UNIT;
/** samples per brick side, and per brick */
export const BRICK = 8;
export const BRICK_SAMPLES = BRICK * BRICK * BRICK;
/** every brick that is clay all through. Never written to. */
export const SOLID_BRICK = new Int16Array(BRICK_SAMPLES).fill(SOLID);

type Dims = { nx: number; ny: number; nz: number; cell: number };

export type Clay = Dims & {
  /** bricks along each axis: ceil(n / BRICK). Samples past the grid in the last brick are 0. */
  bx: number;
  by: number;
  bz: number;
  /** bx * by * bz bricks, index = a + bx * (b + by * c): null = all air, SOLID_BRICK = all
   *  clay, else BRICK_SAMPLES field values, index = li + BRICK * (lj + BRICK * lk) */
  bricks: (Int16Array | null)[];
};

/** The same grid with every sample stored: what the tools and the mesher work on. */
export type DenseClay = Dims & {
  /** nx * ny * nz field values, index = i + nx * (j + ny * k) */
  data: Int16Array;
};

/** Samples along each axis for the working volume (160 mm across, about 200 mm tall). */
export function gridSize(cell = workCell): { nx: number; ny: number; nz: number } {
  const n = 2 * Math.round(80 / cell) + 1;
  return { nx: n, ny: Math.round(200 / cell) + 2, nz: n };
}

export function emptyClay(cell = workCell, size = gridSize(cell)): Clay {
  const { nx, ny, nz } = size;
  const bx = Math.ceil(nx / BRICK), by = Math.ceil(ny / BRICK), bz = Math.ceil(nz / BRICK);
  return { nx, ny, nz, cell, bx, by, bz, bricks: new Array<Int16Array | null>(bx * by * bz).fill(null) };
}

export function emptyDense(cell = workCell, size = gridSize(cell)): DenseClay {
  return { ...size, cell, data: new Int16Array(size.nx * size.ny * size.nz).fill(AIR) };
}

/** A copy that shares every brick (bricks are never changed in place). */
export function cloneClay(c: Clay): Clay {
  return { ...c, bricks: c.bricks.slice() };
}

export function claysEqual(a: Clay, b: Clay): boolean {
  if (a === b) return true;
  if (a.nx !== b.nx || a.ny !== b.ny || a.nz !== b.nz || a.cell !== b.cell) return false;
  const A = a.bricks, B = b.bricks;
  for (let n = 0; n < A.length; n++) {
    const p = A[n], q = B[n];
    if (p === q) continue;
    if (!p || !q) return false;
    for (let m = 0; m < BRICK_SAMPLES; m++) if (p[m] !== q[m]) return false;
  }
  return true;
}

export const sampleX = (c: Dims, i: number) => (i - (c.nx - 1) / 2) * c.cell;
export const sampleY = (c: Dims, j: number) => (j - 0.5) * c.cell;
export const sampleZ = (c: Dims, k: number) => (k - (c.nz - 1) / 2) * c.cell;
/** fractional sample coordinates of a point in mm */
export const gridI = (c: Dims, x: number) => x / c.cell + (c.nx - 1) / 2;
export const gridJ = (c: Dims, y: number) => y / c.cell + 0.5;
export const gridK = (c: Dims, z: number) => z / c.cell + (c.nz - 1) / 2;

/** The field value of a signed distance (mm, positive inside the clay). */
export function fieldOf(signedMm: number, cell: number): number {
  return Math.max(AIR, Math.min(SOLID, Math.floor((signedMm / cell) * UNIT)));
}

/** The signed distance a field value stands for, mm (positive inside; at most the band). */
export const distanceOf = (value: number, cell: number) => ((value - ISO) / UNIT) * cell;

/** How much of a sample's cell is clay, 0..1: half at the surface, all of it a cell inside. */
export const fillOf = (value: number) => Math.max(0, Math.min(1, 0.5 + (value - ISO) / (2 * UNIT)));

/** One sample; air outside the grid. */
export function getSample(c: Clay, i: number, j: number, k: number): number {
  if (i < 0 || j < 0 || k < 0 || i >= c.nx || j >= c.ny || k >= c.nz) return AIR;
  const b = c.bricks[(i >> 3) + c.bx * ((j >> 3) + c.by * (k >> 3))];
  return b ? b[(i & 7) + BRICK * ((j & 7) + BRICK * (k & 7))] : AIR;
}

/** Set one sample (tests and small edits; the tools write through the dense view). */
export function setSample(c: Clay, i: number, j: number, k: number, value: number): void {
  const n = (i >> 3) + c.bx * ((j >> 3) + c.by * (k >> 3));
  const old = c.bricks[n];
  const b = old ? old.slice() : new Int16Array(BRICK_SAMPLES).fill(AIR);
  b[(i & 7) + BRICK * ((j & 7) + BRICK * (k & 7))] = value;
  c.bricks[n] = normalBrick(b);
}

/** A brick as stored: null for all air, SOLID_BRICK for all clay, else itself. */
function normalBrick(b: Int16Array): Int16Array | null {
  const first = b[0];
  if (first !== AIR && first !== SOLID) return b;
  for (let m = 1; m < BRICK_SAMPLES; m++) if (b[m] !== first) return b;
  return first === AIR ? null : SOLID_BRICK;
}

/** The field at a point in mm, trilinear between samples; air outside the grid. */
export function fieldAt(c: Clay | DenseClay, x: number, y: number, z: number): number {
  const fi = gridI(c, x), fj = gridJ(c, y), fk = gridK(c, z);
  if (!(fi >= 0 && fj >= 0 && fk >= 0 && fi <= c.nx - 1 && fj <= c.ny - 1 && fk <= c.nz - 1)) return AIR;
  const i = Math.min(c.nx - 2, Math.floor(fi)), j = Math.min(c.ny - 2, Math.floor(fj)), k = Math.min(c.nz - 2, Math.floor(fk));
  const u = fi - i, v = fj - j, w = fk - k;
  let d0: number, d1: number, d2: number, d3: number, d4: number, d5: number, d6: number, d7: number;
  if ('data' in c) {
    const D = c.data, sy = c.nx, sz = c.nx * c.ny, o = i + sy * j + sz * k;
    d0 = D[o]; d1 = D[o + 1]; d2 = D[o + sy]; d3 = D[o + sy + 1];
    d4 = D[o + sz]; d5 = D[o + sz + 1]; d6 = D[o + sz + sy]; d7 = D[o + sz + sy + 1];
  } else if ((i & 7) < 7 && (j & 7) < 7 && (k & 7) < 7) {
    // all eight samples in one brick
    const b = c.bricks[(i >> 3) + c.bx * ((j >> 3) + c.by * (k >> 3))];
    if (!b) return AIR;
    if (b === SOLID_BRICK) return SOLID;
    const o = (i & 7) + BRICK * ((j & 7) + BRICK * (k & 7));
    d0 = b[o]; d1 = b[o + 1]; d2 = b[o + 8]; d3 = b[o + 9];
    d4 = b[o + 64]; d5 = b[o + 65]; d6 = b[o + 72]; d7 = b[o + 73];
  } else {
    d0 = getSample(c, i, j, k); d1 = getSample(c, i + 1, j, k); d2 = getSample(c, i, j + 1, k); d3 = getSample(c, i + 1, j + 1, k);
    d4 = getSample(c, i, j, k + 1); d5 = getSample(c, i + 1, j, k + 1); d6 = getSample(c, i, j + 1, k + 1); d7 = getSample(c, i + 1, j + 1, k + 1);
  }
  const a = d0 * (1 - u) + d1 * u, b2 = d2 * (1 - u) + d3 * u;
  const e = d4 * (1 - u) + d5 * u, f = d6 * (1 - u) + d7 * u;
  return (a * (1 - v) + b2 * v) * (1 - w) + (e * (1 - v) + f * v) * w;
}

/** True when the point is inside the clay. */
export function insideClay(c: Clay | DenseClay, x: number, y: number, z: number): boolean {
  return fieldAt(c, x, y, z) > ISO;
}

/** Volume of clay, mm^3: each sample's cell counted by how much of it is clay. */
export function clayVolume(c: Clay): number {
  let sum = 0;
  for (const b of c.bricks) {
    if (!b) continue;
    if (b === SOLID_BRICK) { sum += BRICK_SAMPLES; continue; }
    for (let m = 0; m < BRICK_SAMPLES; m++) sum += fillOf(b[m]);
  }
  return sum * c.cell ** 3;
}

/** The box of samples that hold any clay, in mm: its extent, for framing and the fit check.
 *  null when the grid is empty. */
export function clayBounds(c: Clay): { min: [number, number, number]; max: [number, number, number] } | null {
  let i0 = c.nx, j0 = c.ny, k0 = c.nz, i1 = -1, j1 = -1, k1 = -1;
  let n = 0;
  for (let bc = 0; bc < c.bz; bc++) for (let bb = 0; bb < c.by; bb++) for (let ba = 0; ba < c.bx; ba++, n++) {
    const b = c.bricks[n];
    if (!b) continue;
    const oi = ba * BRICK, oj = bb * BRICK, ok = bc * BRICK;
    if (b === SOLID_BRICK) {
      if (oi < i0) i0 = oi; if (oi + 7 > i1) i1 = oi + 7;
      if (oj < j0) j0 = oj; if (oj + 7 > j1) j1 = oj + 7;
      if (ok < k0) k0 = ok; if (ok + 7 > k1) k1 = ok + 7;
      continue;
    }
    // a brick wholly inside what is already covered adds nothing
    if (oi >= i0 && oi + 7 <= i1 && oj >= j0 && oj + 7 <= j1 && ok >= k0 && ok + 7 <= k1) continue;
    let m = 0;
    for (let lk = 0; lk < BRICK; lk++) for (let lj = 0; lj < BRICK; lj++) for (let li = 0; li < BRICK; li++, m++) {
      if (b[m] <= ISO) continue;
      const i = oi + li, j = oj + lj, k = ok + lk;
      if (i < i0) i0 = i; if (i > i1) i1 = i;
      if (j < j0) j0 = j; if (j > j1) j1 = j;
      if (k < k0) k0 = k; if (k > k1) k1 = k;
    }
  }
  if (i1 < 0) return null;
  const h = c.cell / 2;
  return {
    min: [sampleX(c, i0) - h, Math.max(0, sampleY(c, j0) - h), sampleZ(c, k0) - h],
    max: [sampleX(c, i1) + h, sampleY(c, j1) + h, sampleZ(c, k1) + h],
  };
}

// --- dense <-> bricks ---

const tmpBrick = new Int16Array(BRICK_SAMPLES);

/** Copy brick n of the table into a dense grid. */
function expandBrick(c: Clay, n: number, D: Int16Array): void {
  const ba = n % c.bx, bb = Math.floor(n / c.bx) % c.by, bc = Math.floor(n / (c.bx * c.by));
  const b = c.bricks[n];
  const oi = ba * BRICK, oj = bb * BRICK, ok = bc * BRICK;
  const w = Math.min(BRICK, c.nx - oi), jn = Math.min(BRICK, c.ny - oj), kn = Math.min(BRICK, c.nz - ok);
  for (let lk = 0; lk < kn; lk++) for (let lj = 0; lj < jn; lj++) {
    const o = oi + c.nx * (oj + lj + c.ny * (ok + lk));
    if (!b) D.fill(AIR, o, o + w);
    else if (b === SOLID_BRICK) D.fill(SOLID, o, o + w);
    else { const s = BRICK * (lj + BRICK * lk); D.set(b.subarray(s, s + w), o); }
  }
}

/** Brick n of a dense grid as it would be stored. `old`: the brick in the table now, returned
 *  as it is when the samples are the same (so unchanged bricks keep their identity). */
function packBrick(d: DenseClay, bx: number, by: number, n: number, old: Int16Array | null): Int16Array | null {
  const ba = n % bx, bb = Math.floor(n / bx) % by, bc = Math.floor(n / (bx * by));
  const oi = ba * BRICK, oj = bb * BRICK, ok = bc * BRICK;
  const w = Math.min(BRICK, d.nx - oi), jn = Math.min(BRICK, d.ny - oj), kn = Math.min(BRICK, d.nz - ok);
  const full = w === BRICK && jn === BRICK && kn === BRICK;
  if (!full) tmpBrick.fill(AIR);
  const D = d.data;
  for (let lk = 0; lk < kn; lk++) for (let lj = 0; lj < jn; lj++) {
    const o = oi + d.nx * (oj + lj + d.ny * (ok + lk));
    tmpBrick.set(D.subarray(o, o + w), BRICK * (lj + BRICK * lk));
  }
  const first = tmpBrick[0];
  let uniform = first === AIR || first === SOLID, same = !!old;
  for (let m = 0; m < BRICK_SAMPLES && (uniform || same); m++) {
    const v = tmpBrick[m];
    if (v !== first) uniform = false;
    if (same && old![m] !== v) same = false;
  }
  if (uniform) return first === AIR ? null : SOLID_BRICK;
  return same ? old : tmpBrick.slice();
}

export function fromDense(d: DenseClay): Clay {
  const c = emptyClay(d.cell, d);
  for (let n = 0; n < c.bricks.length; n++) c.bricks[n] = packBrick(d, c.bx, c.by, n, null);
  return c;
}

/** A fresh dense copy (not kept in step: see denseView). */
export function toDense(c: Clay): DenseClay {
  const d: DenseClay = { nx: c.nx, ny: c.ny, nz: c.nz, cell: c.cell, data: new Int16Array(c.nx * c.ny * c.nz).fill(AIR) };
  for (let n = 0; n < c.bricks.length; n++) if (c.bricks[n]) expandBrick(c, n, d.data);
  return d;
}

type View = { dense: DenseClay; seen: (Int16Array | null)[] };
const views = new WeakMap<Clay, View>();

/** The clay as a dense grid, kept per clay and brought up to date on each call (only bricks
 *  replaced since the last call are copied). Read it freely; after writing to it, call
 *  commitDense() with the box written, or the writes are lost. */
export function denseView(c: Clay): DenseClay {
  let v = views.get(c);
  if (!v) {
    v = { dense: toDense(c), seen: c.bricks.slice() };
    views.set(c, v);
    return v.dense;
  }
  const B = c.bricks, S = v.seen;
  for (let n = 0; n < B.length; n++) {
    if (B[n] === S[n]) continue;
    expandBrick(c, n, v.dense.data);
    S[n] = B[n];
  }
  return v.dense;
}

/** Inclusive box of samples. */
export type SampleBox = { i0: number; j0: number; k0: number; i1: number; j1: number; k1: number };

/** Store what was written to the dense view inside `box` back into the bricks. Returns the
 *  indices of the bricks that changed. */
export function commitDense(c: Clay, box: SampleBox): number[] {
  const v = views.get(c);
  if (!v) return [];
  const changed: number[] = [];
  const a0 = Math.max(0, box.i0 >> 3), a1 = Math.min(c.bx - 1, box.i1 >> 3);
  const b0 = Math.max(0, box.j0 >> 3), b1 = Math.min(c.by - 1, box.j1 >> 3);
  const c0 = Math.max(0, box.k0 >> 3), c1 = Math.min(c.bz - 1, box.k1 >> 3);
  for (let bc = c0; bc <= c1; bc++) for (let bb = b0; bb <= b1; bb++) for (let ba = a0; ba <= a1; ba++) {
    const n = ba + c.bx * (bb + c.by * bc);
    const old = c.bricks[n];
    const now = packBrick(v.dense, c.bx, c.by, n, old);
    if (now === old) continue;
    c.bricks[n] = v.seen[n] = now;
    changed.push(n);
  }
  return changed;
}

// --- the clay as plain buffers: for workers, and packed further for project files ---

/** `states`: one byte per brick, 0 air, 1 solid, 2 stored; `data`: the stored bricks in
 *  order, BRICK_SAMPLES values each. */
export type ClayBlob = Dims & { states: Uint8Array; data: Int16Array };

export function clayToBlob(c: Clay, only?: number[]): ClayBlob {
  const list = only ?? c.bricks.map((_, n) => n);
  const states = new Uint8Array(list.length);
  let stored = 0;
  for (let q = 0; q < list.length; q++) {
    const b = c.bricks[list[q]];
    states[q] = !b ? 0 : b === SOLID_BRICK ? 1 : 2;
    if (states[q] === 2) stored++;
  }
  const data = new Int16Array(stored * BRICK_SAMPLES);
  let o = 0;
  for (let q = 0; q < list.length; q++) if (states[q] === 2) { data.set(c.bricks[list[q]]!, o); o += BRICK_SAMPLES; }
  return { nx: c.nx, ny: c.ny, nz: c.nz, cell: c.cell, states, data };
}

/** The clay back from its buffers, or null if they don't fit together. Bricks are checked:
 *  one that turns out all air or all clay is stored as such. */
export function clayFromBlob(blob: ClayBlob): Clay | null {
  const c = emptyClay(blob.cell, blob);
  if (blob.states.length !== c.bricks.length) return null;
  return applyBricks(c, null, blob.states, blob.data) ? c : null;
}

/** Put bricks into the table: `index` lists which (all of them, in order, when null). */
export function applyBricks(c: Clay, index: ArrayLike<number> | null, states: Uint8Array, data: Int16Array): boolean {
  let o = 0;
  for (let q = 0; q < states.length; q++) {
    const n = index ? index[q] : q;
    if (!(n >= 0 && n < c.bricks.length)) return false;
    const s = states[q];
    if (s === 0) c.bricks[n] = null;
    else if (s === 1) c.bricks[n] = SOLID_BRICK;
    else if (s === 2) {
      if (o + BRICK_SAMPLES > data.length) return false;
      c.bricks[n] = normalBrick(data.slice(o, o + BRICK_SAMPLES));
      o += BRICK_SAMPLES;
    } else return false;
  }
  return o === data.length;
}

// --- filling ---

/** Signed distance (mm, positive inside) from a point (r, y) to a closed outline. */
function signedDistance(r: number, y: number, closed: ProfilePoint[]): number {
  let inside = false;
  for (let a = 0, b = closed.length - 2; a < closed.length - 1; b = a++) {
    const p = closed[a], q = closed[b];
    if ((p.y > y) !== (q.y > y) && r < ((q.r - p.r) * (y - p.y)) / (q.y - p.y) + p.r) inside = !inside;
  }
  // the distance to the outline as drawn, without the stretch of the axis that closes it:
  // the axis is inside the form, not a surface
  const d = distanceToPolyline(r, y, closed.slice(0, -1));
  return inside ? d : -d;
}

/** A grid filled from a closed cross-section (r, y) spun around the axis. Anything outside
 *  the working volume is cut off. */
export function clayFromOutline(outline: ProfilePoint[], cell = workCell): Clay {
  const closed = [...outline, outline[0]];
  const dense = emptyDense(cell);
  const { nx, ny, nz, data } = dense;
  // the distance depends only on (r, y): tabulate it at half-cell steps of r, then look it up
  const step = cell / 2;
  const rMax = Math.hypot(sampleX(dense, nx - 1), sampleZ(dense, nz - 1));
  const nr = Math.ceil(rMax / step) + 2;
  const table = new Float32Array(nr * ny);
  for (let j = 0; j < ny - 1; j++) {
    const y = sampleY(dense, j);
    for (let q = 0; q < nr; q++) table[q + nr * j] = signedDistance(q * step, y, closed);
  }
  for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const r = Math.hypot(sampleX(dense, i), sampleZ(dense, k)) / step;
    const q = Math.min(nr - 2, Math.floor(r)), t = r - q;
    const sd = table[q + nr * j] * (1 - t) + table[q + 1 + nr * j] * t;
    data[i + nx * (j + ny * k)] = fieldOf(sd, cell);
  }
  fixBed(dense);
  return fromDense(dense);
}

/** Make the base flat at y = 0, in columns i0..i1, k0..k1. No sample is further inside the
 *  clay than it is above the bed (the field of the form cut off at the bed), and the layer
 *  under the bed is never clay: under clay it mirrors the deepest of the nine samples above
 *  and around it, so every surface edge crosses at or above y = 0; elsewhere it is one cell
 *  further out than the sample above. */
export function fixBed(c: DenseClay, i0 = 1, i1 = c.nx - 2, k0 = 1, k1 = c.nz - 2): void {
  const { nx, ny, data: D } = c, sz = nx * ny;
  const a0 = Math.max(1, i0), a1 = Math.min(c.nx - 2, i1), b0 = Math.max(1, k0), b1 = Math.min(c.nz - 2, k1);
  for (let j = 1; j <= BAND_CELLS && j < ny - 1; j++) {
    const top = Math.floor((j - 0.5) * UNIT); // its height above the bed
    for (let k = b0; k <= b1; k++) for (let i = a0; i <= a1; i++) {
      const o = i + nx * j + sz * k;
      if (D[o] > top) D[o] = top;
    }
  }
  for (let k = b0; k <= b1; k++) for (let i = a0; i <= a1; i++) {
    let m = AIR;
    for (let dk = -1; dk <= 1; dk++) for (let di = -1; di <= 1; di++) {
      const v = D[i + di + nx + sz * (k + dk)];
      if (v > m) m = v;
    }
    D[i + sz * k] = m > ISO ? -m - 1 : Math.max(AIR, D[i + nx + sz * k] - UNIT);
  }
}

/** The outermost samples back to air and the bed redone, whatever the grid holds (files from
 *  outside): the surface is then always closed. */
export function sealDense(d: DenseClay): void {
  const { nx, ny, nz, data: D } = d;
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) {
    const row = nx * (j + ny * k);
    if (k === 0 || k === nz - 1 || j === ny - 1) D.fill(AIR, row, row + nx);
    else { D[row] = AIR; D[row + nx - 1] = AIR; }
  }
  // a sample next to the edge can be at most one cell inside
  fixBed(d);
}

/** A grid with another cell size as the working grid (old project files had 2 mm cells):
 *  the distance, which is in mm whatever the cells, read at the new samples. Redistance it
 *  afterwards: only the band of the old grid is known. */
export function resampleDense(old: DenseClay, cell = workCell): DenseClay {
  const d = emptyDense(cell);
  const { nx, ny, nz, data } = d;
  for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) {
    const y = sampleY(d, j), z = sampleZ(d, k);
    for (let i = 1; i < nx - 1; i++) {
      const v = fieldAt(old, sampleX(d, i), y, z);
      if (v <= AIR) continue;
      data[i + nx * (j + ny * k)] = fieldOf(distanceOf(v, old.cell), cell);
    }
  }
  sealDense(d);
  return d;
}

/** A round starting form: the revolved shape (a preset, or an old project file) as clay. */
export function clayFromShape(shape: Shape, minOpeningMm: number, cell = workCell): Clay {
  return clayFromOutline(shapeOutline(shape, minOpeningMm), cell);
}
