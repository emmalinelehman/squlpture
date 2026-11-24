// Indexed triangle meshes made by spinning an outline around the Y axis,
// plus the checks every export must pass. Pure TS, no Three.js.

import type { ProfilePoint } from './outline';

export type Mesh = {
  /** x, y, z per vertex, in mm, Y-up */
  positions: Float64Array;
  /** three vertex indices per triangle, counter-clockwise seen from outside */
  indices: Uint32Array;
  /** first vertex index of each outline point's ring (axis points have a single vertex) */
  rowStart: number[];
};

/** Spin the outline into an indexed triangle mesh.
 *  - the 0 and 360 degree seam shares vertices (index wraps), so there is no hairline gap
 *  - outline points on the axis (r = 0) become ONE vertex, so there are no zero-area triangles
 *  - winding is made consistent, then flipped if the signed volume comes out negative */
export function revolve(outline: ProfilePoint[], segments = 192): Mesh {
  if (segments < 3) throw new Error('need at least 3 segments');
  let vertexCount = 0;
  for (const p of outline) vertexCount += p.r === 0 ? 1 : segments;
  const positions = new Float64Array(vertexCount * 3);
  const rowStart: number[] = [];
  const cos = new Float64Array(segments), sin = new Float64Array(segments);
  for (let j = 0; j < segments; j++) {
    const a = (j / segments) * Math.PI * 2;
    cos[j] = Math.cos(a);
    sin[j] = Math.sin(a);
  }
  let v = 0;
  for (const p of outline) {
    rowStart.push(v);
    if (p.r === 0) {
      positions[v * 3 + 1] = p.y;
      v++;
      continue;
    }
    for (let j = 0; j < segments; j++, v++) {
      positions[v * 3] = p.r * cos[j];
      positions[v * 3 + 1] = p.y;
      positions[v * 3 + 2] = p.r * sin[j];
    }
  }

  const id = (k: number, j: number) => (outline[k].r === 0 ? rowStart[k] : rowStart[k] + j);
  const tris: number[] = [];
  const n = outline.length;
  for (let k = 0; k < n; k++) {
    const k2 = (k + 1) % n;
    if (outline[k].r === 0 && outline[k2].r === 0) continue; // segment on the axis
    for (let j = 0; j < segments; j++) {
      const j2 = (j + 1) % segments;
      const a = id(k, j), b = id(k, j2), c = id(k2, j2), d = id(k2, j);
      if (a !== b && b !== c && a !== c) tris.push(a, b, c);
      if (a !== c && c !== d && a !== d) tris.push(a, c, d);
    }
  }
  const indices = Uint32Array.from(tris);
  const mesh = { positions, indices, rowStart };
  if (signedVolume(mesh) < 0) flipWinding(indices);
  return mesh;
}

function flipWinding(indices: Uint32Array): void {
  for (let t = 0; t < indices.length; t += 3) {
    const tmp = indices[t];
    indices[t] = indices[t + 2];
    indices[t + 2] = tmp;
  }
}

/** Signed volume in mm^3. Positive when triangles wind counter-clockwise seen from outside. */
export function signedVolume({ positions: P, indices: I }: Pick<Mesh, 'positions' | 'indices'>): number {
  let vol = 0;
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    const ax = P[a], ay = P[a + 1], az = P[a + 2];
    const bx = P[b], by = P[b + 1], bz = P[b + 2];
    const cx = P[c], cy = P[c + 1], cz = P[c + 2];
    vol += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return vol / 6;
}

export type WatertightResult = { ok: boolean; badEdges: number; edges: number };

/** Watertight check: every directed edge appears exactly once and its reverse exactly once.
 *  That means each edge is shared by exactly two triangles with consistent winding. */
export function checkWatertight(indices: Uint32Array, vertexCount: number): WatertightResult {
  // Directed edge u -> v as the exact integer u * V + v (< 2^53 for any mesh we make), sorted so
  // duplicates sit together and each reverse edge is a binary search away. About 10x faster than a Map.
  const V = vertexCount;
  const keys = new Float64Array(indices.length);
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t], b = indices[t + 1], c = indices[t + 2];
    keys[t] = a * V + b;
    keys[t + 1] = b * V + c;
    keys[t + 2] = c * V + a;
  }
  keys.sort();
  const countOf = (k: number) => {
    let lo = 0, hi = keys.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (keys[mid] < k) lo = mid + 1; else hi = mid; }
    let n = 0;
    while (lo + n < keys.length && keys[lo + n] === k) n++;
    return n;
  };
  let bad = 0, distinct = 0;
  for (let i = 0; i < keys.length;) {
    const k = keys[i];
    let n = 1;
    while (i + n < keys.length && keys[i + n] === k) n++;
    distinct++;
    const u = Math.floor(k / V), v = k - u * V;
    if (n !== 1 || countOf(v * V + u) !== 1) bad++;
    i += n;
  }
  return { ok: bad === 0, badEdges: bad, edges: distinct / 2 };
}

export type Bounds = {
  min: [number, number, number];
  max: [number, number, number];
  width: number;
  height: number;
  depth: number;
};

/** Axis-aligned bounds of a flat xyz position array. */
export function bounds(positions: ArrayLike<number>): Bounds {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const x = positions[i + k];
      if (x < min[k]) min[k] = x;
      if (x > max[k]) max[k] = x;
    }
  }
  return { min, max, width: max[0] - min[0], height: max[1] - min[1], depth: max[2] - min[2] };
}
