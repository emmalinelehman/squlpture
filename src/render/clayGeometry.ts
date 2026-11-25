// Display mesh for free-form clay, one block of cells at a time. Display only: exports are
// rebuilt from the clay in src/geometry.

import * as THREE from 'three';
import { OVERHANG_TOLERANCE_DEG, meshClay, overhangOfNormal, type Clay } from '../geometry';

/** Cells per block along each axis. */
export const CHUNK_CELLS = 16;

/** vertex color multiplier for surfaces steeper than the printer allows (SPEC.md 5) */
const OVERHANG_TINT = [1, 0.22, 0.2] as const;

/** The surface inside block (a, b, c), or null if the block has none. Normals come from the
 *  density, so neighboring blocks meet without a visible seam. */
export function buildChunkGeometry(clay: Clay, a: number, b: number, c: number, overhangDeg: number | null): THREE.BufferGeometry | null {
  const C = CHUNK_CELLS;
  const m = meshClay(clay, { i0: a * C, j0: b * C, k0: c * C, i1: (a + 1) * C, j1: (b + 1) * C, k1: (c + 1) * C }, true);
  if (m.indices.length === 0) return null;
  const normals = m.normals!;
  const colors = new Float32Array(m.positions.length).fill(1);
  if (overhangDeg !== null) {
    for (let p = 0; p < normals.length; p += 3) {
      // the base sits on the bed, so it is not an overhang
      if (m.positions[p + 1] > 0.5 && overhangOfNormal(normals[p + 1]) > overhangDeg + OVERHANG_TOLERANCE_DEG) {
        colors[p] = OVERHANG_TINT[0]; colors[p + 1] = OVERHANG_TINT[1]; colors[p + 2] = OVERHANG_TINT[2];
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(m.positions), 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(new THREE.BufferAttribute(m.indices, 1));
  geo.computeBoundingSphere();
  return geo;
}
