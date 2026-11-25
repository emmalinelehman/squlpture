// Free-form clay: the form as a 3D grid of density samples. Pure TS, no Three.js.
//
// Each sample is 0 (air) to 255 (clay). The surface is where the density crosses the middle
// (ISO). Near the surface the density is a linear ramp of the signed distance, one cell wide
// on each side, so the surface sits between samples and looks smooth at 2 mm cells.
//
// Units are mm, Y-up. Sample (i, j, k) is at
//   x = (i - (nx - 1) / 2) * cell,  y = (j - 0.5) * cell,  z = (k - (nz - 1) / 2) * cell
// so the spin axis passes through samples, and the bed (y = 0) lies half way between the
// layers j = 0 and j = 1. Every sample on the edge of the grid is always air (below ISO),
// which keeps the surface closed. The layer under the bed holds the low end of the ramp, so
// a form that stands on the bed has its base at exactly y = 0. Tools never write the edge.

import { distanceToPolyline } from './checks';
import type { ProfilePoint } from './outline';
import { shapeOutline, type Shape } from './shape';

export const CELL_MM = 2;
/** between two sample values, so no sample ever sits exactly on the surface */
export const ISO = 127.5;

export type Clay = {
  nx: number;
  ny: number;
  nz: number;
  /** cell size, mm */
  cell: number;
  /** nx * ny * nz densities, index = i + nx * (j + ny * k) */
  data: Uint8Array;
};

/** The working volume: 160 mm across, about 200 mm tall. */
export function emptyClay(nx = 81, ny = 102, nz = 81, cell = CELL_MM): Clay {
  return { nx, ny, nz, cell, data: new Uint8Array(nx * ny * nz) };
}

export function cloneClay(c: Clay): Clay {
  return { ...c, data: c.data.slice() };
}

export function claysEqual(a: Clay, b: Clay): boolean {
  if (a === b) return true;
  if (a.nx !== b.nx || a.ny !== b.ny || a.nz !== b.nz || a.cell !== b.cell) return false;
  const A = a.data, B = b.data;
  for (let n = 0; n < A.length; n++) if (A[n] !== B[n]) return false;
  return true;
}

export const sampleX = (c: Clay, i: number) => (i - (c.nx - 1) / 2) * c.cell;
export const sampleY = (c: Clay, j: number) => (j - 0.5) * c.cell;
export const sampleZ = (c: Clay, k: number) => (k - (c.nz - 1) / 2) * c.cell;
/** fractional sample coordinates of a point in mm */
export const gridI = (c: Clay, x: number) => x / c.cell + (c.nx - 1) / 2;
export const gridJ = (c: Clay, y: number) => y / c.cell + 0.5;
export const gridK = (c: Clay, z: number) => z / c.cell + (c.nz - 1) / 2;

/** The density a signed distance stands for (mm, positive inside the clay). */
export function densityOf(signedMm: number, cell: number): number {
  return Math.round(ISO + ISO * Math.min(1, Math.max(-1, signedMm / cell)));
}

/** Density at a point in mm, trilinear between samples, 0 outside the grid. */
export function densityAt(c: Clay, x: number, y: number, z: number): number {
  const fi = gridI(c, x), fj = gridJ(c, y), fk = gridK(c, z);
  if (!(fi >= 0 && fj >= 0 && fk >= 0 && fi <= c.nx - 1 && fj <= c.ny - 1 && fk <= c.nz - 1)) return 0;
  const i = Math.min(c.nx - 2, Math.floor(fi)), j = Math.min(c.ny - 2, Math.floor(fj)), k = Math.min(c.nz - 2, Math.floor(fk));
  const u = fi - i, v = fj - j, w = fk - k;
  const D = c.data, sx = 1, sy = c.nx, sz = c.nx * c.ny;
  const o = i + sy * j + sz * k;
  const a = D[o] * (1 - u) + D[o + sx] * u, b = D[o + sy] * (1 - u) + D[o + sy + sx] * u;
  const e = D[o + sz] * (1 - u) + D[o + sz + sx] * u, f = D[o + sz + sy] * (1 - u) + D[o + sz + sy + sx] * u;
  return (a * (1 - v) + b * v) * (1 - w) + (e * (1 - v) + f * v) * w;
}

/** True when the point is inside the clay. */
export function insideClay(c: Clay, x: number, y: number, z: number): boolean {
  return densityAt(c, x, y, z) > ISO;
}

/** Volume of clay, mm^3 (density-weighted sample count). */
export function clayVolume(c: Clay): number {
  let sum = 0;
  const D = c.data;
  for (let n = 0; n < D.length; n++) sum += D[n];
  return (sum / 255) * c.cell ** 3;
}

/** The box of samples that hold any clay, in mm: its extent, for framing and the fit check.
 *  null when the grid is empty. */
export function clayBounds(c: Clay): { min: [number, number, number]; max: [number, number, number] } | null {
  let i0 = c.nx, j0 = c.ny, k0 = c.nz, i1 = -1, j1 = -1, k1 = -1;
  const D = c.data;
  let n = 0;
  for (let k = 0; k < c.nz; k++) for (let j = 0; j < c.ny; j++) for (let i = 0; i < c.nx; i++, n++) {
    if (D[n] <= ISO) continue;
    if (i < i0) i0 = i; if (i > i1) i1 = i;
    if (j < j0) j0 = j; if (j > j1) j1 = j;
    if (k < k0) k0 = k; if (k > k1) k1 = k;
  }
  if (i1 < 0) return null;
  const h = c.cell / 2;
  return {
    min: [sampleX(c, i0) - h, Math.max(0, sampleY(c, j0) - h), sampleZ(c, k0) - h],
    max: [sampleX(c, i1) + h, sampleY(c, j1) + h, sampleZ(c, k1) + h],
  };
}

/** Signed distance (mm, positive inside) from a point (r, y) to a closed outline. */
function signedDistance(r: number, y: number, closed: ProfilePoint[]): number {
  let inside = false;
  for (let a = 0, b = closed.length - 2; a < closed.length - 1; b = a++) {
    const p = closed[a], q = closed[b];
    if ((p.y > y) !== (q.y > y) && r < ((q.r - p.r) * (y - p.y)) / (q.y - p.y) + p.r) inside = !inside;
  }
  const d = distanceToPolyline(r, y, closed);
  return inside ? d : -d;
}

/** Fill a grid from a closed cross-section (r, y) spun around the axis. Anything outside the
 *  working volume is cut off. */
export function clayFromOutline(outline: ProfilePoint[], clay: Clay = emptyClay()): Clay {
  const closed = [...outline, outline[0]];
  const { nx, ny, nz, cell, data } = clay;
  data.fill(0);
  // the density depends only on (r, y): tabulate it at half-cell steps of r, then look it up
  const step = cell / 2;
  const rMax = Math.hypot(sampleX(clay, nx - 1), sampleZ(clay, nz - 1));
  const nr = Math.ceil(rMax / step) + 2;
  const table = new Float32Array(nr * ny);
  for (let j = 0; j < ny - 1; j++) {
    const y = sampleY(clay, j);
    for (let q = 0; q < nr; q++) table[q + nr * j] = signedDistance(q * step, y, closed);
  }
  for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const r = Math.hypot(sampleX(clay, i), sampleZ(clay, k)) / step;
    const q = Math.min(nr - 2, Math.floor(r)), t = r - q;
    const sd = table[q + nr * j] * (1 - t) + table[q + 1 + nr * j] * t;
    data[i + nx * (j + ny * k)] = densityOf(sd, cell);
  }
  fixBed(clay);
  return clay;
}

/** The layer of samples under the bed is never clay; its values only place the base. Set them
 *  from the layer above so that the base is flat at y = 0 and no part of the surface dips
 *  below the bed: under clay, 255 minus the densest of the nine samples above and around it
 *  (every surface edge then crosses at or above y = 0); elsewhere 0. Columns i0..i1, k0..k1. */
export function fixBed(c: Clay, i0 = 1, i1 = c.nx - 2, k0 = 1, k1 = c.nz - 2): void {
  const { nx, ny, data: D } = c, sz = nx * ny;
  const a0 = Math.max(1, i0), a1 = Math.min(c.nx - 2, i1), b0 = Math.max(1, k0), b1 = Math.min(c.nz - 2, k1);
  for (let k = b0; k <= b1; k++) for (let i = a0; i <= a1; i++) {
    let m = 0;
    for (let dk = -1; dk <= 1; dk++) for (let di = -1; di <= 1; di++) {
      const v = D[i + di + nx + sz * (k + dk)];
      if (v > m) m = v;
    }
    D[i + sz * k] = m > ISO ? 255 - m : 0;
  }
}

/** A round starting form: the revolved shape (a preset, or an old project file) as clay. */
export function clayFromShape(shape: Shape, minOpeningMm: number, clay: Clay = emptyClay()): Clay {
  return clayFromOutline(shapeOutline(shape, minOpeningMm), clay);
}
