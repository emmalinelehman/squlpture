// The print solid: the clay and every stroke that prints, merged into one watertight mesh.
// Pure TS, no Three.js. Always rebuilt from the clay and the stroke data, never from the
// display mesh.
//
// How: both are signed distance fields (mm, positive inside). The clay's comes from its
// density grid (a linear ramp one cell wide on each side of the surface, read trilinearly),
// a stroke's is exact (airStroke.ts). Their union is the larger of the two, cut flat at the
// bed (y = 0). That field is sampled on a fine lattice and meshed with marching tetrahedra,
// the same split as isosurface.ts, so every edge is shared by exactly two triangles: closed
// and consistently wound by construction, and never self-intersecting. Overlapping parts
// simply merge.
//
// The lattice is only filled near the surface: it is cut into blocks of 8 cells, and a block
// that is wholly inside or wholly outside (decided from the coarse clay samples and a lower
// bound on the stroke distances) is skipped. Every sample's value depends only on its
// position, never on its block, so neighboring blocks always agree.

import { strokeBounds, StrokeField, type AirStroke } from './airStroke';
import { ISO, clayBounds, denseView, densityAt, gridI, gridJ, gridK, type Clay } from './clay';
import type { Mesh } from './mesh';

/** Corner layout and the six tetrahedra per cell, as in isosurface.ts. */
const CX = [0, 1, 0, 1, 0, 1, 0, 1], CY = [0, 0, 1, 1, 0, 0, 1, 1], CZ = [0, 0, 0, 0, 1, 1, 1, 1];
const TETS = [0, 1, 3, 7, 0, 1, 5, 7, 0, 2, 3, 7, 0, 2, 6, 7, 0, 4, 5, 7, 0, 4, 6, 7];
/** cells per block side */
const B = 8;
/** coarsest and finest lattice spacing, mm */
export const SOLID_CELL_MAX = 1;
export const SOLID_CELL_MIN = 0.5;

/** Lattice spacing for a set of strokes: fine enough that the thinnest one has about two
 *  samples across it in any direction (1.8 cells), between 0.5 and 1 mm. */
export function solidCellMm(strokes: AirStroke[]): number {
  const thinnest = Math.min(Infinity, ...strokes.map(s => s.thicknessMm));
  return Math.min(SOLID_CELL_MAX, Math.max(SOLID_CELL_MIN, thinnest / 1.8));
}

/** The union of the clay and the strokes as one closed mesh, mm, Y-up. Empty when there is
 *  nothing. `cellMm`: lattice spacing (solidCellMm by default). */
export function solidMesh(source: Clay, strokes: AirStroke[], cellMm = solidCellMm(strokes)): Mesh {
  const h = cellMm;
  const box = solidBox(source, strokes);
  if (!box) return { positions: new Float64Array(0), indices: new Uint32Array(0), rowStart: [] };
  // lattice: two cells of air all round; no sample lies on the bed (y = 0)
  const x0 = box.min[0] - 2 * h, z0 = box.min[2] - 2 * h, y0 = -1.5 * h;
  const NX = Math.ceil((box.max[0] + 2 * h - x0) / h) + 1;
  const NY = Math.ceil((box.max[1] + 2 * h - y0) / h) + 1;
  const NZ = Math.ceil((box.max[2] + 2 * h - z0) / h) + 1;
  const field = new StrokeField(strokes, 2 * h, 4);
  const clay = denseView(source); // read densely: millions of samples
  const cc = clay.cell;

  /** the union's field at a lattice sample, never exactly 0 */
  const valueAt = (gi: number, gj: number, gk: number): number => {
    if (gi <= 0 || gj <= 0 || gk <= 0 || gi >= NX - 1 || gj >= NY - 1 || gk >= NZ - 1) return -1; // the outer layer is air
    const x = x0 + gi * h, y = y0 + gj * h, z = z0 + gk * h;
    let f = ((densityAt(clay, x, y, z) - ISO) / ISO) * cc;
    if (!field.empty) {
      const d = field.sdf(x, y, z);
      if (-d > f) f = -d;
    }
    if (y < f) f = y; // cut flat at the bed
    return f === 0 ? -1e-9 : f;
  };

  const NBX = Math.ceil((NX - 1) / B), NBY = Math.ceil((NY - 1) / B), NBZ = Math.ceil((NZ - 1) / B);
  const vertexOf = new Map<number, number>();
  let P = new Float64Array(3 * 65536), I = new Uint32Array(3 * 131072);
  let nv = 0, ni = 0;
  const vals = new Float64Array((B + 1) ** 3);
  const val = [0, 0, 0, 0, 0, 0, 0, 0];
  const ins = [0, 0, 0, 0], outs = [0, 0, 0, 0];
  let ci = 0, cj = 0, ck = 0; // lower corner of the current cell, lattice indices

  const vertex = (p: number, q: number): number => {
    const a = p < q ? p : q, b = p < q ? q : p;
    const dx = CX[b] - CX[a], dy = CY[b] - CY[a], dz = CZ[b] - CZ[a];
    const li = ci + CX[a], lj = cj + CY[a], lk = ck + CZ[a];
    const key = (li + NX * (lj + NY * lk)) * 7 + dx + 2 * dy + 4 * dz - 1;
    const hit = vertexOf.get(key);
    if (hit !== undefined) return hit;
    // keep vertices off the samples, so no two ever share a position
    const t = Math.min(0.999, Math.max(0.001, val[a] / (val[a] - val[b])));
    if (nv * 3 + 3 > P.length) P = grow(P);
    const o = nv * 3;
    P[o] = x0 + (li + dx * t) * h;
    P[o + 1] = y0 + (lj + dy * t) * h;
    P[o + 2] = z0 + (lk + dz * t) * h;
    vertexOf.set(key, nv);
    return nv++;
  };

  const tri = (a: number, b: number, c: number, inC: number, outC: number): void => {
    if (ni + 3 > I.length) I = grow(I);
    const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2];
    const ux = P[b * 3] - ax, uy = P[b * 3 + 1] - ay, uz = P[b * 3 + 2] - az;
    const vx = P[c * 3] - ax, vy = P[c * 3 + 1] - ay, vz = P[c * 3 + 2] - az;
    const dot = (uy * vz - uz * vy) * (CX[outC] - CX[inC]) + (uz * vx - ux * vz) * (CY[outC] - CY[inC]) + (ux * vy - uy * vx) * (CZ[outC] - CZ[inC]);
    I[ni] = a;
    if (dot >= 0) { I[ni + 1] = b; I[ni + 2] = c; } else { I[ni + 1] = c; I[ni + 2] = b; }
    ni += 3;
  };

  const S = B + 1;
  for (let bk = 0; bk < NBZ; bk++) for (let bj = 0; bj < NBY; bj++) for (let bi = 0; bi < NBX; bi++) {
    const gi0 = bi * B, gj0 = bj * B, gk0 = bk * B;
    const gi1 = Math.min(NX - 1, gi0 + B), gj1 = Math.min(NY - 1, gj0 + B), gk1 = Math.min(NZ - 1, gk0 + B);
    if (skipBlock(gi0, gj0, gk0, gi1, gj1, gk1)) continue;
    for (let k = gk0; k <= gk1; k++) for (let j = gj0; j <= gj1; j++) for (let i = gi0; i <= gi1; i++) {
      vals[(i - gi0) + S * ((j - gj0) + S * (k - gk0))] = valueAt(i, j, k);
    }
    for (let k = gk0; k < gk1; k++) for (let j = gj0; j < gj1; j++) for (let i = gi0; i < gi1; i++) {
      const base = (i - gi0) + S * ((j - gj0) + S * (k - gk0));
      let nIn = 0;
      for (let c = 0; c < 8; c++) {
        const v = vals[base + CX[c] + S * (CY[c] + S * CZ[c])];
        val[c] = v;
        if (v > 0) nIn++;
      }
      if (nIn === 0 || nIn === 8) continue;
      ci = i; cj = j; ck = k;
      for (let t = 0; t < 24; t += 4) {
        let a = 0, b = 0;
        for (let q = 0; q < 4; q++) {
          const c = TETS[t + q];
          if (val[c] > 0) ins[a++] = c; else outs[b++] = c;
        }
        if (a === 0 || a === 4) continue;
        if (a === 1) tri(vertex(ins[0], outs[0]), vertex(ins[0], outs[1]), vertex(ins[0], outs[2]), ins[0], outs[0]);
        else if (a === 3) tri(vertex(outs[0], ins[0]), vertex(outs[0], ins[1]), vertex(outs[0], ins[2]), ins[0], outs[0]);
        else {
          const p = vertex(ins[0], outs[0]), q = vertex(ins[0], outs[1]), r = vertex(ins[1], outs[1]), s = vertex(ins[1], outs[0]);
          tri(p, q, r, ins[0], outs[0]);
          tri(p, r, s, ins[0], outs[0]);
        }
      }
    }
  }
  return { positions: P.slice(0, nv * 3), indices: I.slice(0, ni), rowStart: [] };

  /** True when every sample of the block is on the same side of the surface. */
  function skipBlock(gi0: number, gj0: number, gk0: number, gi1: number, gj1: number, gk1: number): boolean {
    const xa = x0 + gi0 * h, xb = x0 + gi1 * h, ya = y0 + gj0 * h, yb = y0 + gj1 * h, za = z0 + gk0 * h, zb = z0 + gk1 * h;
    const touchesEdge = gi0 === 0 || gj0 === 0 || gk0 === 0 || gi1 === NX - 1 || gj1 === NY - 1 || gk1 === NZ - 1;
    const clay = clayState(xa, xb, ya, yb, za, zb);
    if (clay === 'in' && ya > 0 && !touchesEdge) return true; // all clay, above the bed
    if (clay !== 'out') return false;
    const cx = (xa + xb) / 2, cy = (ya + yb) / 2, cz = (za + zb) / 2;
    const radius = 0.5 * Math.hypot(xb - xa, yb - ya, zb - za) + 1e-6;
    return field.clearOfBall(cx, cy, cz, radius); // no clay, no stroke: all air
  }

  /** The clay over a box: all inside, all outside, or mixed, from the coarse samples the
   *  trilinear reads in it use. */
  function clayState(xa: number, xb: number, ya: number, yb: number, za: number, zb: number): 'in' | 'out' | 'mixed' {
    const ia = Math.floor(gridI(clay, xa)), ib = Math.ceil(gridI(clay, xb));
    const ja = Math.floor(gridJ(clay, ya)), jb = Math.ceil(gridJ(clay, yb));
    const ka = Math.floor(gridK(clay, za)), kb = Math.ceil(gridK(clay, zb));
    const outside = ia < 0 || ja < 0 || ka < 0 || ib > clay.nx - 1 || jb > clay.ny - 1 || kb > clay.nz - 1;
    let anyIn = false, anyOut = outside;
    const i0 = Math.max(0, ia), i1 = Math.min(clay.nx - 1, ib), j0 = Math.max(0, ja), j1 = Math.min(clay.ny - 1, jb);
    const k0 = Math.max(0, ka), k1 = Math.min(clay.nz - 1, kb);
    for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) {
      const row = clay.nx * (j + clay.ny * k);
      for (let i = i0; i <= i1; i++) {
        if (clay.data[row + i] > ISO) anyIn = true; else anyOut = true;
        if (anyIn && anyOut) return 'mixed';
      }
    }
    if (i0 > i1 || j0 > j1 || k0 > k1) return 'out';
    return anyIn ? (anyOut ? 'mixed' : 'in') : 'out';
  }
}

/** Bounds of the clay and the strokes together, above the bed, or null when both are empty. */
export function solidBox(clay: Clay, strokes: AirStroke[]): { min: [number, number, number]; max: [number, number, number] } | null {
  const boxes = [clayBounds(clay), ...strokes.map(strokeBounds)].filter((b): b is NonNullable<typeof b> => !!b && b.max[1] > 0);
  if (boxes.length === 0) return null;
  const min: [number, number, number] = [Infinity, 0, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const b of boxes) for (let c = 0; c < 3; c++) {
    if (c !== 1) min[c] = Math.min(min[c], b.min[c]);
    max[c] = Math.max(max[c], b.max[c]);
  }
  return { min, max };
}

function grow<T extends Float64Array | Uint32Array>(a: T): T {
  const b = new (a.constructor as new (n: number) => T)(a.length * 2);
  b.set(a);
  return b;
}

/** How many separate pieces a mesh has (triangles that share a vertex are one piece). */
export function meshPieces(mesh: Pick<Mesh, 'indices'> & { positions: ArrayLike<number> }): number {
  const nv = mesh.positions.length / 3, parent = new Int32Array(nv);
  for (let i = 0; i < nv; i++) parent[i] = i;
  const find = (a: number): number => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  const I = mesh.indices;
  for (let t = 0; t < I.length; t += 3) {
    const a = find(I[t]), b = find(I[t + 1]), c = find(I[t + 2]);
    parent[b] = a;
    parent[find(c)] = a;
  }
  const roots = new Set<number>();
  for (let t = 0; t < I.length; t++) roots.add(find(I[t]));
  return roots.size;
}
