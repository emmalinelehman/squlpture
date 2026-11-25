// The clay's surface as a triangle mesh: marching tetrahedra. Pure TS, no Three.js.
//
// Every grid cell is cut into six tetrahedra around its main diagonal (the Kuhn split), the
// same way in every cell, so neighboring cells agree on every shared face. Each surface edge
// then lies in a face shared by exactly two tetrahedra: the mesh is closed and consistently
// wound by construction, with no repair step. Vertices are shared through a map keyed by the
// grid edge they sit on.

import { ISO, sampleX, sampleY, sampleZ, type Clay } from './clay';
import type { Mesh } from './mesh';

/** Cell corners as (di, dj, dk). Corner 0 and corner 7 are the ends of the main diagonal. */
const CORNER: [number, number, number][] = [
  [0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1],
];
/** Six tetrahedra per cell: walk from corner 0 to corner 7 along each order of the axes. */
const TETS: [number, number, number, number][] = [
  [0, 1, 3, 7], [0, 1, 5, 7], [0, 2, 3, 7], [0, 2, 6, 7], [0, 4, 5, 7], [0, 4, 6, 7],
];

export type SurfaceMesh = {
  /** x, y, z per vertex, mm, Y-up */
  positions: Float64Array;
  /** three vertex indices per triangle, counter-clockwise seen from outside */
  indices: Uint32Array;
};

export type CellBox = { i0: number; j0: number; k0: number; i1: number; j1: number; k1: number };

/** Mesh the cells in a box (cell (i, j, k) spans samples i..i+1 and so on; the box is
 *  half-open and clipped to the grid). The whole grid by default. */
export function meshClay(clay: Clay, box?: CellBox): SurfaceMesh {
  const { nx, ny, nz, data: D } = clay;
  const i0 = Math.max(0, box?.i0 ?? 0), j0 = Math.max(0, box?.j0 ?? 0), k0 = Math.max(0, box?.k0 ?? 0);
  const i1 = Math.min(nx - 1, box?.i1 ?? nx - 1), j1 = Math.min(ny - 1, box?.j1 ?? ny - 1), k1 = Math.min(nz - 1, box?.k1 ?? nz - 1);
  const sy = nx, sz = nx * ny;
  const cornerOff = CORNER.map(([a, b, c]) => a + sy * b + sz * c);
  const total = nx * ny * nz;
  const pos: number[] = [];
  const idx: number[] = [];
  const vertexOf = new Map<number, number>();
  const val = new Float64Array(8);
  const ins = [0, 0, 0, 0], outs = [0, 0, 0, 0];

  /** the vertex on the grid edge between samples a and b (sample indices) */
  const vertex = (a: number, b: number): number => {
    const lo = a < b ? a : b, hi = a < b ? b : a;
    const key = lo * total + hi; // exact: both are below 2^26 for any grid we make
    let v = vertexOf.get(key);
    if (v !== undefined) return v;
    const t = (ISO - D[lo]) / (D[hi] - D[lo]);
    const li = lo % nx, lj = Math.floor(lo / nx) % ny, lk = Math.floor(lo / sz);
    const hi_i = hi % nx, hj = Math.floor(hi / nx) % ny, hk = Math.floor(hi / sz);
    v = pos.length / 3;
    pos.push(
      sampleX(clay, li + (hi_i - li) * t),
      sampleY(clay, lj + (hj - lj) * t),
      sampleZ(clay, lk + (hk - lk) * t),
    );
    vertexOf.set(key, v);
    return v;
  };

  /** a triangle wound so its normal points from the clay (near `inP`) toward the air (`outP`) */
  const tri = (a: number, b: number, c: number, inS: number, outS: number): void => {
    const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
    const ux = pos[b * 3] - ax, uy = pos[b * 3 + 1] - ay, uz = pos[b * 3 + 2] - az;
    const vx = pos[c * 3] - ax, vy = pos[c * 3 + 1] - ay, vz = pos[c * 3 + 2] - az;
    const nxn = uy * vz - uz * vy, nyn = uz * vx - ux * vz, nzn = ux * vy - uy * vx;
    // direction from an inside sample to an outside sample, in grid steps (same handedness as mm)
    const dx = (outS % nx) - (inS % nx), dy = (Math.floor(outS / nx) % ny) - (Math.floor(inS / nx) % ny), dz = Math.floor(outS / sz) - Math.floor(inS / sz);
    if (nxn * dx + nyn * dy + nzn * dz >= 0) idx.push(a, b, c);
    else idx.push(a, c, b);
  };

  for (let k = k0; k < k1; k++) for (let j = j0; j < j1; j++) {
    let base = i0 + sy * j + sz * k;
    for (let i = i0; i < i1; i++, base++) {
      let inside = 0;
      for (let c = 0; c < 8; c++) { val[c] = D[base + cornerOff[c]]; if (val[c] > ISO) inside++; }
      if (inside === 0 || inside === 8) continue;
      for (const t of TETS) {
        let ni = 0, no = 0;
        for (let q = 0; q < 4; q++) {
          const c = t[q];
          if (val[c] > ISO) ins[ni++] = base + cornerOff[c]; else outs[no++] = base + cornerOff[c];
        }
        if (ni === 0 || ni === 4) continue;
        if (ni === 1) {
          tri(vertex(ins[0], outs[0]), vertex(ins[0], outs[1]), vertex(ins[0], outs[2]), ins[0], outs[0]);
        } else if (ni === 3) {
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
  return { positions: Float64Array.from(pos), indices: Uint32Array.from(idx) };
}

/** The whole clay as an export-ready mesh (the type the STL writer and the checks take). */
export function clayMesh(clay: Clay): Mesh {
  const m = meshClay(clay);
  return { positions: m.positions, indices: m.indices, rowStart: [] };
}

/** Unit normals per vertex from the density gradient (smooth shading, for display only). */
export function surfaceNormals(clay: Clay, positions: Float64Array): Float32Array {
  const { nx, ny, nz, cell, data: D } = clay;
  const sy = nx, sz = nx * ny;
  const out = new Float32Array(positions.length);
  const at = (fi: number, fj: number, fk: number): number => {
    const i = Math.min(nx - 2, Math.max(0, Math.floor(fi))), j = Math.min(ny - 2, Math.max(0, Math.floor(fj))), k = Math.min(nz - 2, Math.max(0, Math.floor(fk)));
    const u = Math.min(1, Math.max(0, fi - i)), v = Math.min(1, Math.max(0, fj - j)), w = Math.min(1, Math.max(0, fk - k));
    const o = i + sy * j + sz * k;
    const a = D[o] * (1 - u) + D[o + 1] * u, b = D[o + sy] * (1 - u) + D[o + sy + 1] * u;
    const e = D[o + sz] * (1 - u) + D[o + sz + 1] * u, f = D[o + sz + sy] * (1 - u) + D[o + sz + sy + 1] * u;
    return (a * (1 - v) + b * v) * (1 - w) + (e * (1 - v) + f * v) * w;
  };
  for (let p = 0; p < positions.length; p += 3) {
    const fi = positions[p] / cell + (nx - 1) / 2, fj = positions[p + 1] / cell + 0.5, fk = positions[p + 2] / cell + (nz - 1) / 2;
    // the density falls toward the air, so the outward normal is minus the gradient
    const gx = at(fi - 1, fj, fk) - at(fi + 1, fj, fk);
    const gy = at(fi, fj - 1, fk) - at(fi, fj + 1, fk);
    const gz = at(fi, fj, fk - 1) - at(fi, fj, fk + 1);
    const len = Math.hypot(gx, gy, gz) || 1;
    out[p] = gx / len; out[p + 1] = gy / len; out[p + 2] = gz / len;
  }
  return out;
}
