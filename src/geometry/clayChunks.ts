// The clay's display surface in blocks, so a touch rebuilds only the blocks it changed.
// Pure TS, no Three.js: this runs in the sculpt worker and the result goes to the renderer
// as plain arrays. Display only: exports are rebuilt from the clay (solid.ts).

import { BRICK, type Clay } from './clay';
import { meshClay } from './isosurface';
import { OVERHANG_TOLERANCE_DEG, overhangOfNormal } from './checks';

/** Cells per block along each axis. */
export const CHUNK_CELLS = 32;

/** vertex color multiplier for surfaces steeper than the printer allows (SPEC.md 5) */
const OVERHANG_TINT = [1, 0.22, 0.2] as const;

export type ChunkMesh = {
  /** which block: a + cx * (b + cy * c), see chunkGrid */
  key: number;
  /** x, y, z per vertex, mm, Y-up; empty when the block has no surface */
  positions: Float32Array;
  /** unit normals per vertex, from the smoothed density (isosurface.ts) */
  normals: Float32Array;
  /** per-vertex color multipliers, only with an overhang tint */
  colors: Float32Array | null;
  indices: Uint32Array;
};

/** Blocks along each axis. */
export function chunkGrid(clay: { nx: number; ny: number; nz: number }): { cx: number; cy: number; cz: number } {
  const C = CHUNK_CELLS;
  return { cx: Math.ceil((clay.nx - 1) / C), cy: Math.ceil((clay.ny - 1) / C), cz: Math.ceil((clay.nz - 1) / C) };
}

/** The surface inside one block. `overhangDeg`: tint surfaces that overhang by more than
 *  this many degrees; null for no tint. `step`: 2 for a lighter mesh (every other sample). */
export function buildChunk(clay: Clay, key: number, overhangDeg: number | null, step = 1): ChunkMesh {
  const C = CHUNK_CELLS, { cx, cy } = chunkGrid(clay);
  const a = key % cx, b = Math.floor(key / cx) % cy, c = Math.floor(key / (cx * cy));
  const m = meshClay(clay, { i0: a * C, j0: b * C, k0: c * C, i1: (a + 1) * C, j1: (b + 1) * C, k1: (c + 1) * C }, true, step);
  const normals = m.normals!;
  let colors: Float32Array | null = null;
  if (overhangDeg !== null && m.indices.length) {
    colors = new Float32Array(m.positions.length).fill(1);
    for (let p = 0; p < normals.length; p += 3) {
      // the base sits on the bed, so it is not an overhang
      if (m.positions[p + 1] > 0.5 && overhangOfNormal(normals[p + 1]) > overhangDeg + OVERHANG_TOLERANCE_DEG) {
        colors[p] = OVERHANG_TINT[0]; colors[p + 1] = OVERHANG_TINT[1]; colors[p + 2] = OVERHANG_TINT[2];
      }
    }
  }
  return { key, positions: new Float32Array(m.positions), normals, colors, indices: m.indices };
}

/** Every block, in order. */
export function allChunks(clay: Clay): number[] {
  const { cx, cy, cz } = chunkGrid(clay);
  return Array.from({ length: cx * cy * cz }, (_, n) => n);
}

/** The blocks whose surface may differ after these bricks changed. A sample belongs to the
 *  cells on both sides of it, and the normals read one more sample out. */
export function chunksOfBricks(clay: Clay, bricks: number[]): number[] {
  const C = CHUNK_CELLS, { cx, cy, cz } = chunkGrid(clay);
  const seen = new Set<number>();
  const lo = (v: number) => Math.max(0, Math.floor((v - 2) / C));
  const hi = (v: number, n: number) => Math.min(n - 1, Math.floor((v + BRICK + 1) / C));
  for (const n of bricks) {
    const i = (n % clay.bx) * BRICK, j = (Math.floor(n / clay.bx) % clay.by) * BRICK, k = Math.floor(n / (clay.bx * clay.by)) * BRICK;
    for (let c = lo(k); c <= hi(k, cz); c++) for (let b = lo(j); b <= hi(j, cy); b++) for (let a = lo(i); a <= hi(i, cx); a++) seen.add(a + cx * (b + cy * c));
  }
  return [...seen];
}
