// The clay's surface as a triangle mesh: marching tetrahedra. Pure TS, no Three.js.
//
// Every grid cell is cut into six tetrahedra around its main diagonal (the Kuhn split), the
// same way in every cell, so neighboring cells agree on every shared face. Each surface edge
// then lies in a face shared by exactly two tetrahedra: the mesh is closed and consistently
// wound by construction, with no repair step. Vertices are shared through a map keyed by the
// grid edge they sit on.

import { BRICK, ISO, SOLID_BRICK, denseView, type Clay } from './clay';
import type { Mesh } from './mesh';

/** Cell corners as (di, dj, dk) = (c & 1, c >> 1 & 1, c >> 2). Corner 0 and corner 7 are the
 *  ends of the main diagonal. */
const CX = [0, 1, 0, 1, 0, 1, 0, 1], CY = [0, 0, 1, 1, 0, 0, 1, 1], CZ = [0, 0, 0, 0, 1, 1, 1, 1];
/** Six tetrahedra per cell, four corners each: walk from corner 0 to corner 7 along each
 *  order of the axes. */
const TETS = [0, 1, 3, 7, 0, 1, 5, 7, 0, 2, 3, 7, 0, 2, 6, 7, 0, 4, 5, 7, 0, 4, 6, 7];

export type SurfaceMesh = {
  /** x, y, z per vertex, mm, Y-up */
  positions: Float64Array;
  /** three vertex indices per triangle, counter-clockwise seen from outside */
  indices: Uint32Array;
  /** unit normals per vertex (smooth shading); only when asked for. They come from the
   *  gradient of the density blurred over about 2 cells, not from the triangles, so the
   *  surface shades as one smooth skin and neighboring blocks meet without a seam. */
  normals?: Float32Array;
};

export type CellBox = { i0: number; j0: number; k0: number; i1: number; j1: number; k1: number };

const EMPTY: SurfaceMesh = { positions: new Float64Array(0), indices: new Uint32Array(0) };

// Work buffers, reused between calls and grown as needed.
let slotsLo = new Int32Array(0), slotsHi = new Int32Array(0);
let P = new Float64Array(3 * 4096), N = new Float32Array(3 * 4096), I = new Uint32Array(3 * 8192);
let blurA = new Float32Array(0), blurB = new Float32Array(0);
/** samples read beyond the box for the normals: 2 for the blur, 1 for the gradient */
const PAD = 3;

/** The state of the bricks that hold samples i0..i1 and so on: 'air', 'solid' or 'mixed'. */
function bricksState(clay: Clay, i0: number, i1: number, j0: number, j1: number, k0: number, k1: number): 'air' | 'solid' | 'mixed' {
  let air = false, solid = false;
  for (let c = k0 >> 3; c <= Math.min(clay.bz - 1, k1 >> 3); c++) for (let b = j0 >> 3; b <= Math.min(clay.by - 1, j1 >> 3); b++) {
    for (let a = i0 >> 3; a <= Math.min(clay.bx - 1, i1 >> 3); a++) {
      const br = clay.bricks[a + clay.bx * (b + clay.by * c)];
      if (!br) air = true; else if (br === SOLID_BRICK) solid = true; else return 'mixed';
      if (air && solid) return 'mixed';
    }
  }
  return solid ? 'solid' : 'air';
}

/** The cells around every brick that is not air. */
function occupiedCells(clay: Clay): CellBox | null {
  let a0 = clay.bx, b0 = clay.by, c0 = clay.bz, a1 = -1, b1 = -1, c1 = -1, n = 0;
  for (let c = 0; c < clay.bz; c++) for (let b = 0; b < clay.by; b++) for (let a = 0; a < clay.bx; a++, n++) {
    if (!clay.bricks[n]) continue;
    if (a < a0) a0 = a; if (a > a1) a1 = a; if (b < b0) b0 = b; if (b > b1) b1 = b; if (c < c0) c0 = c; if (c > c1) c1 = c;
  }
  if (a1 < 0) return null;
  return { i0: a0 * BRICK - 1, j0: b0 * BRICK - 1, k0: c0 * BRICK - 1, i1: (a1 + 1) * BRICK, j1: (b1 + 1) * BRICK, k1: (c1 + 1) * BRICK };
}

/** Mesh the cells in a box (cell (i, j, k) spans samples i..i+1 and so on; the box is
 *  half-open and clipped to the grid). The whole grid by default. */
export function meshClay(clay: Clay, box?: CellBox, wantNormals = false): SurfaceMesh {
  const { nx, ny, nz, cell } = clay;
  const want = box ?? occupiedCells(clay);
  if (!want) return wantNormals ? { ...EMPTY, normals: new Float32Array(0) } : EMPTY;
  const i0 = Math.max(0, want.i0), j0 = Math.max(0, want.j0), k0 = Math.max(0, want.k0);
  const i1 = Math.min(nx - 1, want.i1), j1 = Math.min(ny - 1, want.j1), k1 = Math.min(nz - 1, want.k1);
  // no surface where every brick the box reads is air, or every one is solid
  if (i1 <= i0 || j1 <= j0 || k1 <= k0 || bricksState(clay, i0, i1, j0, j1, k0, k1) !== 'mixed') {
    return wantNormals ? { ...EMPTY, normals: new Float32Array(0) } : EMPTY;
  }
  const D = denseView(clay).data;
  const sy = nx, sz = nx * ny;
  const off = [0, 1, sy, sy + 1, sz, sz + 1, sz + sy, sz + sy + 1];
  const x0 = -((nx - 1) / 2) * cell, y0 = -0.5 * cell, z0 = -((nz - 1) / 2) * cell; // position of sample (0, 0, 0)
  // One slot per grid edge: the vertex on it, or -1. An edge runs from a sample to one of 7
  // neighbors (along an axis, a face diagonal or the main diagonal), so a slot is (sample) * 7
  // + (which neighbor). Edges only reach one layer up in k, so two layers of slots are kept:
  // the one the cells stand on and the one above. Much faster than a map.
  const bw = i1 - i0 + 1, bh = j1 - j0 + 1;
  const layer = bw * bh * 7;
  if (slotsLo.length < layer) { slotsLo = new Int32Array(layer); slotsHi = new Int32Array(layer); }
  slotsLo.fill(-1, 0, layer);
  slotsHi.fill(-1, 0, layer);
  const val = [0, 0, 0, 0, 0, 0, 0, 0];
  let nv = 0, ni = 0; // vertices and indices so far
  let ci = 0, cj = 0, ck = 0; // the cell being meshed

  // the density blurred (binomial, 2 samples each way, per axis) over the box and PAD around it
  const W = bw + 2 * PAD, H = bh + 2 * PAD, Dp = k1 - k0 + 1 + 2 * PAD, WH = W * H;
  if (wantNormals) {
    const size = W * H * Dp;
    if (blurA.length < size) { blurA = new Float32Array(size); blurB = new Float32Array(size); }
    blurA.fill(0, 0, size);
    // copy the samples in (air outside the grid)
    const ia = Math.max(0, i0 - PAD), ib = Math.min(nx - 1, i1 + PAD);
    for (let k = Math.max(0, k0 - PAD); k <= Math.min(nz - 1, k1 + PAD); k++) for (let j = Math.max(0, j0 - PAD); j <= Math.min(ny - 1, j1 + PAD); j++) {
      const src = ia + sy * j + sz * k, dst = (ia - i0 + PAD) + W * (j - j0 + PAD) + WH * (k - k0 + PAD);
      for (let q = 0; q <= ib - ia; q++) blurA[dst + q] = D[src + q];
    }
    const pass = (from: Float32Array, to: Float32Array, step: number): void => {
      for (let o = 2 * step; o < size - 2 * step; o++) to[o] = from[o - 2 * step] + 4 * from[o - step] + 6 * from[o] + 4 * from[o + step] + from[o + 2 * step];
    };
    pass(blurA, blurB, 1);
    pass(blurB, blurA, W);
    pass(blurA, blurB, WH);
  }
  const G = blurB;

  /** minus the gradient of the blurred density at a sample (it points out of the clay), into g */
  const g = [0, 0, 0];
  const gradient = (i: number, j: number, k: number): void => {
    const o = (i - i0 + PAD) + W * (j - j0 + PAD) + WH * (k - k0 + PAD);
    g[0] = G[o - 1] - G[o + 1];
    g[1] = G[o - W] - G[o + W];
    g[2] = G[o - WH] - G[o + WH];
  };

  /** the vertex on the edge between two corners of the current cell */
  const vertex = (p: number, q: number): number => {
    const a = p < q ? p : q, b = p < q ? q : p; // every edge of the split runs from a lower corner to a higher one
    const dx = CX[b] - CX[a], dy = CY[b] - CY[a], dz = CZ[b] - CZ[a];
    const li = ci + CX[a], lj = cj + CY[a], lk = ck + CZ[a];
    const slots = lk === ck ? slotsLo : slotsHi;
    const slot = ((li - i0) + bw * (lj - j0)) * 7 + dx + 2 * dy + 4 * dz - 1;
    let v = slots[slot];
    if (v >= 0) return v;
    const t = (ISO - val[a]) / (val[b] - val[a]);
    v = nv++;
    const o = v * 3;
    P[o] = x0 + (li + dx * t) * cell;
    P[o + 1] = y0 + (lj + dy * t) * cell;
    P[o + 2] = z0 + (lk + dz * t) * cell;
    if (wantNormals) {
      gradient(li, lj, lk);
      const ax = g[0], ay = g[1], az = g[2];
      gradient(li + dx, lj + dy, lk + dz);
      const gx = ax + (g[0] - ax) * t, gy = ay + (g[1] - ay) * t, gz = az + (g[2] - az) * t;
      const len = Math.sqrt(gx * gx + gy * gy + gz * gz) || 1;
      N[o] = gx / len; N[o + 1] = gy / len; N[o + 2] = gz / len;
    }
    slots[slot] = v;
    return v;
  };

  /** a triangle wound so its normal points from the clay (corner `inC`) toward the air (`outC`) */
  const tri = (a: number, b: number, c: number, inC: number, outC: number): void => {
    const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2];
    const ux = P[b * 3] - ax, uy = P[b * 3 + 1] - ay, uz = P[b * 3 + 2] - az;
    const vx = P[c * 3] - ax, vy = P[c * 3 + 1] - ay, vz = P[c * 3 + 2] - az;
    const dot = (uy * vz - uz * vy) * (CX[outC] - CX[inC]) + (uz * vx - ux * vz) * (CY[outC] - CY[inC]) + (ux * vy - uy * vx) * (CZ[outC] - CZ[inC]);
    I[ni] = a;
    if (dot >= 0) { I[ni + 1] = b; I[ni + 2] = c; } else { I[ni + 1] = c; I[ni + 2] = b; }
    ni += 3;
  };

  const o1 = off[1], o2 = off[2], o3 = off[3], o4 = off[4], o5 = off[5], o6 = off[6], o7 = off[7];
  const ins = [0, 0, 0, 0], outs = [0, 0, 0, 0];
  for (let k = k0; k < k1; k++) {
    if (k > k0) { const t = slotsLo; slotsLo = slotsHi; slotsHi = t; slotsHi.fill(-1, 0, layer); }
    for (let j = j0; j < j1; j++) {
    let base = i0 + sy * j + sz * k;
    for (let i = i0; i < i1; i++, base++) {
      // most cells are all air or all clay: tell with as little work as possible
      const in0 = D[base] > ISO;
      if (in0 === D[base + o7] > ISO && in0 === D[base + o1] > ISO && in0 === D[base + o2] > ISO && in0 === D[base + o3] > ISO
        && in0 === D[base + o4] > ISO && in0 === D[base + o5] > ISO && in0 === D[base + o6] > ISO) continue;
      // room for this cell: at most 19 new vertices and 12 triangles
      if (nv * 3 + 60 > P.length) { P = grow(P); N = grow(N); }
      if (ni + 36 > I.length) I = grow(I);
      ci = i; cj = j; ck = k;
      for (let c = 0; c < 8; c++) val[c] = D[base + off[c]];
      for (let t = 0; t < 24; t += 4) {
        let nIn = 0, nOut = 0;
        for (let q = 0; q < 4; q++) {
          const c = TETS[t + q];
          if (val[c] > ISO) ins[nIn++] = c; else outs[nOut++] = c;
        }
        if (nIn === 0 || nIn === 4) continue;
        if (nIn === 1) {
          tri(vertex(ins[0], outs[0]), vertex(ins[0], outs[1]), vertex(ins[0], outs[2]), ins[0], outs[0]);
        } else if (nIn === 3) {
          tri(vertex(outs[0], ins[0]), vertex(outs[0], ins[1]), vertex(outs[0], ins[2]), ins[0], outs[0]);
        } else {
          // two in, two out: a quad around the four crossing edges
          const a = vertex(ins[0], outs[0]), b = vertex(ins[0], outs[1]), c = vertex(ins[1], outs[1]), d = vertex(ins[1], outs[0]);
          tri(a, b, c, ins[0], outs[0]);
          tri(a, c, d, ins[0], outs[0]);
        }
      }
    }
    }
  }
  const mesh: SurfaceMesh = { positions: P.slice(0, nv * 3), indices: I.slice(0, ni) };
  if (wantNormals) mesh.normals = N.slice(0, nv * 3);
  return mesh;
}

function grow<T extends Float64Array | Float32Array | Uint32Array>(a: T): T {
  const b = new (a.constructor as new (n: number) => T)(a.length * 2);
  b.set(a);
  return b;
}

/** The whole clay as an export-ready mesh (the type the STL writer and the checks take). */
export function clayMesh(clay: Clay): Mesh {
  const m = meshClay(clay);
  return { positions: m.positions, indices: m.indices, rowStart: [] };
}
