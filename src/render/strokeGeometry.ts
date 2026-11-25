// Display mesh for an air stroke: its cross-section swept along the centerline, with rounded
// ends. Display only: the export builds the stroke's exact solid from the stroke data
// (geometry/solid.ts).

import * as THREE from 'three';
import { coreHalf, halfThickness, strokeFrames, type AirStroke } from '../geometry';

/** points around a line's circle; a ribbon has this many per rounded edge */
const AROUND = 12;
/** rings in each rounded end */
const CAP_RINGS = 4;

/** The stroke's surface. Vertex colors are white (the material is vertexColors). */
export function buildStrokeGeometry(s: AirStroke): THREE.BufferGeometry {
  const P = s.points, n = P.length / 3;
  const { t: T, n: N, b: Bv } = strokeFrames(P);
  const ht = halfThickness(s), core = coreHalf(s);
  // the cross-section as (along n, along b) offsets with outward normals: a circle for a line,
  // two half circles joined by flat sides for a ribbon
  // each point: around a center at (0, cw), at angle a, so caps can shrink it toward the core
  const ring: { cw: number; nv: number; nw: number }[] = [];
  if (core === 0) {
    for (let k = 0; k < AROUND; k++) {
      const a = (k / AROUND) * 2 * Math.PI;
      ring.push({ cw: 0, nv: Math.cos(a), nw: Math.sin(a) });
    }
  } else {
    // the edge at +core (angles 0..180), then the edge at -core (180..360); the flat faces
    // join them
    for (const side of [1, -1]) {
      for (let k = 0; k <= AROUND / 2; k++) {
        const a = (side > 0 ? 0 : Math.PI) + (k / (AROUND / 2)) * Math.PI;
        ring.push({ cw: side * core, nv: Math.cos(a), nw: Math.sin(a) });
      }
    }
  }
  const R = ring.length;
  const rows = n + 2 * CAP_RINGS;
  const pos = new Float32Array((rows * R + 2) * 3), nor = new Float32Array((rows * R + 2) * 3);
  let vi = 0;
  const put = (x: number, y: number, z: number, nx: number, ny: number, nz: number) => {
    pos[vi * 3] = x; pos[vi * 3 + 1] = y; pos[vi * 3 + 2] = z;
    const l = Math.hypot(nx, ny, nz) || 1;
    nor[vi * 3] = nx / l; nor[vi * 3 + 1] = ny / l; nor[vi * 3 + 2] = nz / l;
    vi++;
  };
  /** one ring at centerline point i, pushed along the tangent by `along` and shrunk by `scale` */
  const addRing = (i: number, along: number, scale: number, capDir: number) => {
    const o = i * 3;
    for (const r of ring) {
      const v = r.nv * ht * scale, w = r.cw + r.nw * ht * scale;
      const x = P[o] + N[o] * v + Bv[o] * w + T[o] * along;
      const y = P[o + 1] + N[o + 1] * v + Bv[o + 1] * w + T[o + 1] * along;
      const z = P[o + 2] + N[o + 2] * v + Bv[o + 2] * w + T[o + 2] * along;
      // on a cap the normal tilts toward the tangent as the ring shrinks
      const tilt = Math.sqrt(Math.max(0, 1 - scale * scale)) * capDir;
      put(x, y, z, (N[o] * r.nv + Bv[o] * r.nw) * scale + T[o] * tilt, (N[o + 1] * r.nv + Bv[o + 1] * r.nw) * scale + T[o + 1] * tilt,
        (N[o + 2] * r.nv + Bv[o + 2] * r.nw) * scale + T[o + 2] * tilt);
    }
  };
  for (let c = CAP_RINGS; c >= 1; c--) {
    const a = (c / (CAP_RINGS + 1)) * (Math.PI / 2);
    addRing(0, -Math.sin(a) * ht, Math.cos(a), -1);
  }
  for (let i = 0; i < n; i++) addRing(i, 0, 1, 0);
  for (let c = 1; c <= CAP_RINGS; c++) {
    const a = (c / (CAP_RINGS + 1)) * (Math.PI / 2);
    addRing(n - 1, Math.sin(a) * ht, Math.cos(a), 1);
  }
  // the tips: the core line (a point for a line) closes each end
  const tip = (i: number, sign: number) => {
    const o = i * 3;
    put(P[o] + T[o] * ht * sign, P[o + 1] + T[o + 1] * ht * sign, P[o + 2] + T[o + 2] * ht * sign, T[o] * sign, T[o + 1] * sign, T[o + 2] * sign);
  };
  tip(0, -1);
  tip(n - 1, 1);
  const startTip = rows * R, endTip = rows * R + 1;
  const idx: number[] = [];
  for (let r = 0; r < rows - 1; r++) for (let k = 0; k < R; k++) {
    const a = r * R + k, b = r * R + ((k + 1) % R), c = a + R, d = b + R;
    idx.push(a, c, b, b, c, d);
  }
  for (let k = 0; k < R; k++) {
    idx.push(startTip, k, (k + 1) % R);
    const last = (rows - 1) * R;
    idx.push(endTip, last + ((k + 1) % R), last + k);
  }
  // wind outward: flip if the first quad's normal points into the stroke
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(pos.length).fill(1), 3));
  geo.setIndex(orientOutward(idx, pos, nor));
  geo.computeBoundingSphere();
  geo.userData = { rows, around: R };
  return geo;
}

/** stripe length along a stroke that won't print, mm (points are about 1 mm apart) */
const STRIPE_MM = 4;

/** Stripes along the stroke (a stroke that won't print), or plain (one that prints). */
export function paintStroke(geo: THREE.BufferGeometry, striped: boolean): void {
  const { rows, around } = geo.userData as { rows: number; around: number };
  const col = geo.getAttribute('color') as THREE.BufferAttribute;
  if (geo.userData.striped === striped) return;
  geo.userData.striped = striped;
  const a = col.array as Float32Array;
  for (let r = 0; r < rows; r++) {
    const i = Math.max(0, r - CAP_RINGS);
    const v = striped && Math.floor(i / STRIPE_MM) % 2 === 1 ? 0.25 : 1;
    for (let k = 0; k < around; k++) a.fill(v, (r * around + k) * 3, (r * around + k) * 3 + 3);
  }
  col.needsUpdate = true;
}

/** Triangles wound so each faces the way its vertex normals point. */
function orientOutward(idx: number[], pos: Float32Array, nor: Float32Array): number[] {
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
    const nx = nor[a] + nor[b] + nor[c], ny = nor[a + 1] + nor[b + 1] + nor[c + 1], nz = nor[a + 2] + nor[b + 2] + nor[c + 2];
    if (fx * nx + fy * ny + fz * nz < 0) { const tmp = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = tmp; }
  }
  return idx;
}
