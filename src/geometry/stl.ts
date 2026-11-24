// Binary STL writer. The only place that leaves Y-up: slicers expect Z-up.
// Pure TS, no Three.js.

import type { Mesh } from './mesh';

/** Y-up (x, y, z) to Z-up (x, -z, y). This is a rotation of +90 degrees about X
 *  (determinant +1), not an axis swap, so triangle winding and outward normals survive. */
export function toZUp(positions: Float64Array): Float64Array {
  const out = new Float64Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    out[i] = positions[i];
    out[i + 1] = -positions[i + 2];
    out[i + 2] = positions[i + 1];
  }
  return out;
}

const HEADER = 'squlpture export, units: mm';

/** Binary STL, little-endian, units mm, Z-up. Facet normals are computed from the winding. */
export function toBinarySTL(mesh: Pick<Mesh, 'positions' | 'indices'>): Uint8Array {
  const P = toZUp(mesh.positions), I = mesh.indices;
  const triCount = I.length / 3;
  const buf = new ArrayBuffer(84 + triCount * 50), dv = new DataView(buf);
  for (let i = 0; i < HEADER.length; i++) dv.setUint8(i, HEADER.charCodeAt(i));
  dv.setUint32(80, triCount, true);
  let o = 84;
  const put = (f: number) => { dv.setFloat32(o, f, true); o += 4; };
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    put(nx / len); put(ny / len); put(nz / len);
    for (const v of [a, b, c]) { put(P[v]); put(P[v + 1]); put(P[v + 2]); }
    dv.setUint16(o, 0, true);
    o += 2;
  }
  return new Uint8Array(buf);
}

/** squlpture-YYYY-MM-DD-HHmm.stl in local time. */
export function exportFileName(date: Date = new Date(), ext = 'stl'): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `squlpture-${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}.${ext}`;
}
