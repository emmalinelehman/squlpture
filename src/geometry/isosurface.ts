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

/** The triangles of every case of every tetrahedron, worked out once. A case is which of the
 *  tetrahedron's four corners are clay (bit q for its q-th corner). CASE_AT[t * 16 + case]
 *  points into CASES at: the number of triangles, then six corners per triangle, the two ends
 *  (lower corner first) of each of the three cell edges its vertices sit on, in winding order.
 *  Winding: the normal points from the clay toward the air. Which way that is depends only on
 *  the case, not on where along the edges the vertices are, so it is decided here with the
 *  vertices at the middle of their edges. */
const CASE_AT = new Int16Array(6 * 16);
const CASES = (() => {
  const out: number[] = [];
  const mid = (a: number, b: number) => [(CX[a] + CX[b]) / 2, (CY[a] + CY[b]) / 2, (CZ[a] + CZ[b]) / 2];
  const tri = (e: [number, number][], inC: number, outC: number): void => {
    const [A, B, C] = e.map(([a, b]) => mid(a, b));
    const u = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], v = [C[0] - A[0], C[1] - A[1], C[2] - A[2]];
    const dot = (u[1] * v[2] - u[2] * v[1]) * (CX[outC] - CX[inC]) + (u[2] * v[0] - u[0] * v[2]) * (CY[outC] - CY[inC]) + (u[0] * v[1] - u[1] * v[0]) * (CZ[outC] - CZ[inC]);
    for (const [a, b] of dot >= 0 ? e : [e[0], e[2], e[1]]) out.push(Math.min(a, b), Math.max(a, b));
  };
  for (let t = 0; t < 6; t++) for (let m = 0; m < 16; m++) {
    CASE_AT[t * 16 + m] = out.length;
    const ins: number[] = [], outs: number[] = [];
    for (let q = 0; q < 4; q++) (m >> q & 1 ? ins : outs).push(TETS[t * 4 + q]);
    const count = out.length;
    out.push(0);
    if (ins.length === 1) tri([[ins[0], outs[0]], [ins[0], outs[1]], [ins[0], outs[2]]], ins[0], outs[0]);
    else if (ins.length === 3) tri([[outs[0], ins[0]], [outs[0], ins[1]], [outs[0], ins[2]]], ins[0], outs[0]);
    else if (ins.length === 2) {
      // two in, two out: a quad around the four crossing edges
      const a: [number, number] = [ins[0], outs[0]], b: [number, number] = [ins[0], outs[1]], c: [number, number] = [ins[1], outs[1]], d: [number, number] = [ins[1], outs[0]];
      tri([a, b, c], ins[0], outs[0]);
      tri([a, c, d], ins[0], outs[0]);
    }
    out[count] = (out.length - count - 1) / 6;
  }
  return Int8Array.from(out);
})();

export type SurfaceMesh = {
  /** x, y, z per vertex, mm, Y-up */
  positions: Float64Array;
  /** three vertex indices per triangle, counter-clockwise seen from outside */
  indices: Uint32Array;
  /** unit normals per vertex (smooth shading); only when asked for. They come from the
   *  gradient of the density smoothed over its neighbors, not from the triangles, so the
   *  surface shades as one smooth skin and neighboring blocks meet without a seam. */
  normals?: Float32Array;
};

export type CellBox = { i0: number; j0: number; k0: number; i1: number; j1: number; k1: number };

const EMPTY: SurfaceMesh = { positions: new Float64Array(0), indices: new Uint32Array(0) };

// Work buffers, reused between calls and grown as needed.
let slotsLo = new Int32Array(0), slotsHi = new Int32Array(0);
let P = new Float64Array(3 * 4096), N = new Float32Array(3 * 4096), I = new Uint32Array(3 * 8192);
let gradOf = new Float32Array(0), gradStamp = new Uint32Array(0), gradCall = 0;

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
  const val = new Float64Array(8);
  let nv = 0, ni = 0; // vertices and indices so far
  let ci = 0, cj = 0, ck = 0; // the cell being meshed

  // Normals: minus the gradient of the density, smoothed across the surface (a Sobel
  // kernel: the difference along each axis, weighted 1-2-1 over the 3 x 3 samples across
  // it). Kept per sample for the call, since each sample is an end of up to 14 edges.
  const bd = k1 - k0 + 1, cache = wantNormals ? bw * bh * bd : 0;
  if (gradOf.length < cache * 3) { gradOf = new Float32Array(cache * 3); gradStamp = new Uint32Array(cache); }
  const stamp = ++gradCall;
  const g = [0, 0, 0];
  const gradient = (i: number, j: number, k: number): void => {
    const c = (i - i0) + bw * ((j - j0) + bh * (k - k0));
    if (gradStamp[c] === stamp) { g[0] = gradOf[c * 3]; g[1] = gradOf[c * 3 + 1]; g[2] = gradOf[c * 3 + 2]; return; }
    let gx = 0, gy = 0, gz = 0;
    if (i > 0 && j > 0 && k > 0 && i < nx - 1 && j < ny - 1 && k < nz - 1) {
      const o = i + sy * j + sz * k;
      for (let q = -1; q <= 1; q++) for (let p = -1; p <= 1; p++) {
        const w = (2 - (p < 0 ? -p : p)) * (2 - (q < 0 ? -q : q));
        const ox = o + p * sy + q * sz, oy = o + p + q * sz, oz = o + p + q * sy;
        gx += w * (D[ox - 1] - D[ox + 1]);
        gy += w * (D[oy - sy] - D[oy + sy]);
        gz += w * (D[oz - sz] - D[oz + sz]);
      }
    } else {
      // on the edge of the grid (always air): read with care
      const at = (a: number, b: number, c2: number) => (a < 0 || b < 0 || c2 < 0 || a >= nx || b >= ny || c2 >= nz ? 0 : D[a + sy * b + sz * c2]);
      for (let q = -1; q <= 1; q++) for (let p = -1; p <= 1; p++) {
        const w = (2 - Math.abs(p)) * (2 - Math.abs(q));
        gx += w * (at(i - 1, j + p, k + q) - at(i + 1, j + p, k + q));
        gy += w * (at(i + p, j - 1, k + q) - at(i + p, j + 1, k + q));
        gz += w * (at(i + p, j + q, k - 1) - at(i + p, j + q, k + 1));
      }
    }
    gradStamp[c] = stamp;
    gradOf[c * 3] = g[0] = gx; gradOf[c * 3 + 1] = g[1] = gy; gradOf[c * 3 + 2] = g[2] = gz;
  };

  /** the vertex on the edge between two corners (a < b) of the current cell */
  const vertex = (a: number, b: number): number => {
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

  const o1 = off[1], o2 = off[2], o3 = off[3], o4 = off[4], o5 = off[5], o6 = off[6], o7 = off[7];
  for (let k = k0; k < k1; k++) {
    if (k > k0) { const t = slotsLo; slotsLo = slotsHi; slotsHi = t; slotsHi.fill(-1, 0, layer); }
    for (let j = j0; j < j1; j++) {
      let base = i0 + sy * j + sz * k;
      for (let i = i0; i < i1; i++, base++) {
        // most cells are all air or all clay: tell with as little work as possible
        const v0 = D[base], v7 = D[base + o7];
        const in0 = v0 > ISO;
        if (in0 === v7 > ISO && in0 === D[base + o1] > ISO && in0 === D[base + o2] > ISO && in0 === D[base + o3] > ISO
          && in0 === D[base + o4] > ISO && in0 === D[base + o5] > ISO && in0 === D[base + o6] > ISO) continue;
        // room for this cell: at most 19 new vertices and 12 triangles
        if (nv * 3 + 60 > P.length) { P = grow(P); N = grow(N); }
        if (ni + 36 > I.length) I = grow(I);
        ci = i; cj = j; ck = k;
        let mask = 0;
        for (let c = 0; c < 8; c++) {
          const v = D[base + off[c]];
          val[c] = v;
          if (v > ISO) mask |= 1 << c;
        }
        for (let t = 0; t < 6; t++) {
          const q = t * 4;
          const m = ((mask >> TETS[q]) & 1) | (((mask >> TETS[q + 1]) & 1) << 1) | (((mask >> TETS[q + 2]) & 1) << 2) | (((mask >> TETS[q + 3]) & 1) << 3);
          if (m === 0 || m === 15) continue;
          let p = CASE_AT[t * 16 + m];
          for (let n = CASES[p++]; n > 0; n--, p += 6) {
            I[ni] = vertex(CASES[p], CASES[p + 1]);
            I[ni + 1] = vertex(CASES[p + 2], CASES[p + 3]);
            I[ni + 2] = vertex(CASES[p + 4], CASES[p + 5]);
            ni += 3;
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
