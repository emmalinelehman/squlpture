// Reference implementation of the STL export rules in SPEC.md (section 6).
// Dependency-free so it runs with plain Node:  node reference/stl-export-reference.mjs
// It writes two test cups to test-prints/ and checks that each mesh is watertight.
// Port these functions into src/geometry/ (TypeScript) during Phase 1; keep the tests.

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/* ------------------------------------------------------------------ *
 * Units: millimeters everywhere. Internal axes are Y-up (like Three.js).
 * A profile is the OUTER wall: [{ r, y }] from y = 0 (base) to y = H (rim),
 * sampled at increasing y, every r > 0.
 * ------------------------------------------------------------------ */

/** Inner wall: offset inward so the wall is `wall` mm thick measured at right
 *  angles to the surface, not horizontally. Horizontal offset = wall * sqrt(1 + slope^2).
 *  Never narrower than minOpening (diameter), so a neck can't seal the vessel shut. */
export function innerWall(profile, wall, minOpening) {
  const n = profile.length;
  return profile.map((p, i) => {
    const a = profile[Math.max(i - 1, 0)], b = profile[Math.min(i + 1, n - 1)];
    const slope = (b.r - a.r) / (b.y - a.y || 1e-9);
    const r = p.r - wall * Math.sqrt(1 + slope * slope);
    return { r: Math.max(r, minOpening / 2), y: p.y };
  });
}

/** Closed outline (cross-section) to spin around the axis.
 *  hollow: base center -> outer wall up -> flat rim -> inner wall down -> floor -> axis
 *  solid:  base center -> outer wall up -> top center (for slicer vase/spiral mode) */
export function closedOutline(profile, { mode = 'hollow', wall = 2, floor = 2.5, minOpening = 8 } = {}) {
  const H = profile[profile.length - 1].y;
  if (mode === 'solid') return [{ r: 0, y: 0 }, ...profile, { r: 0, y: H }];
  const inner = innerWall(profile, wall, minOpening);
  // clip the inner wall at the floor height, interpolating the exact floor point
  let k = inner.findIndex(p => p.y > floor);
  const p0 = inner[k - 1], p1 = inner[k], t = (floor - p0.y) / (p1.y - p0.y);
  const floorPt = { r: p0.r + (p1.r - p0.r) * t, y: floor };
  const innerUp = [floorPt, ...inner.slice(k)];
  return [{ r: 0, y: 0 }, ...profile, ...innerUp.reverse(), { r: 0, y: floor }];
}

/** Spin the outline into an indexed triangle mesh.
 *  - the 0 and 360 degree seam shares vertices (index wraps), so there is no hairline gap
 *  - outline points on the axis (r = 0) become ONE vertex, so there are no zero-area triangles
 *  - winding is made consistent, then flipped if the signed volume comes out negative */
export function revolve(outline, segments = 192) {
  const verts = [], ids = [];
  for (const p of outline) {
    if (p.r === 0) { ids.push(new Array(segments).fill(verts.length)); verts.push([0, p.y, 0]); continue; }
    const row = [];
    for (let j = 0; j < segments; j++) {
      const a = (j / segments) * Math.PI * 2;
      row.push(verts.length); verts.push([p.r * Math.cos(a), p.y, p.r * Math.sin(a)]);
    }
    ids.push(row);
  }
  const tris = [];
  for (let k = 0; k < outline.length; k++) {
    const A = ids[k], B = ids[(k + 1) % outline.length];
    if (outline[k].r === 0 && outline[(k + 1) % outline.length].r === 0) continue; // segment on the axis
    for (let j = 0; j < segments; j++) {
      const j2 = (j + 1) % segments;
      const t1 = [A[j], A[j2], B[j2]], t2 = [A[j], B[j2], B[j]];
      if (new Set(t1).size === 3) tris.push(t1);
      if (new Set(t2).size === 3) tris.push(t2);
    }
  }
  if (signedVolume(verts, tris) < 0) tris.forEach(t => t.reverse());
  return { verts, tris };
}

export function signedVolume(verts, tris) {
  let v = 0;
  for (const [a, b, c] of tris) {
    const [ax, ay, az] = verts[a], [bx, by, bz] = verts[b], [cx, cy, cz] = verts[c];
    v += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return v / 6;
}

/** Watertight check: every directed edge appears exactly once and its reverse exactly once.
 *  That means each edge is shared by exactly two triangles with consistent winding. */
export function checkWatertight(tris) {
  const seen = new Map();
  for (const [a, b, c] of tris) for (const [u, v] of [[a, b], [b, c], [c, a]]) {
    const key = u + ',' + v;
    seen.set(key, (seen.get(key) || 0) + 1);
  }
  let bad = 0;
  for (const [key, n] of seen) {
    const [u, v] = key.split(',');
    if (n !== 1 || seen.get(v + ',' + u) !== 1) bad++;
  }
  return { ok: bad === 0, badEdges: bad, edges: seen.size / 2 };
}

/** Binary STL, Z-up. Converts Y-up (x, y, z) to Z-up (x, -z, y): a rotation, not a swap,
 *  so triangle winding (and outward normals) survive the conversion. */
export function toBinarySTL(verts, tris) {
  const zUp = verts.map(([x, y, z]) => [x, -z, y]);
  const buf = new ArrayBuffer(84 + tris.length * 50), dv = new DataView(buf);
  const header = 'squlpture export, units: mm';
  for (let i = 0; i < header.length; i++) dv.setUint8(i, header.charCodeAt(i));
  dv.setUint32(80, tris.length, true);
  let o = 84;
  for (const [a, b, c] of tris) {
    const p = zUp[a], q = zUp[b], r = zUp[c];
    const ux = q[0] - p[0], uy = q[1] - p[1], uz = q[2] - p[2];
    const vx = r[0] - p[0], vy = r[1] - p[1], vz = r[2] - p[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    for (const f of [nx / len, ny / len, nz / len, ...p, ...q, ...r]) { dv.setFloat32(o, f, true); o += 4; }
    dv.setUint16(o, 0, true); o += 2;
  }
  return new Uint8Array(buf);
}

export function bounds(verts) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const v of verts) for (let i = 0; i < 3; i++) { min[i] = Math.min(min[i], v[i]); max[i] = Math.max(max[i], v[i]); }
  return { width: max[0] - min[0], height: max[1] - min[1], depth: max[2] - min[2], minY: min[1] };
}

/* ------------------------------ test cups ------------------------------ */

function testCupProfile(H = 50, rows = 100) {
  // gentle tulip shape: 40 mm base, swells to about 52 mm, max wall slope about 20 degrees
  const pts = [];
  for (let i = 0; i <= rows; i++) {
    const y = (i / rows) * H, u = y / H;
    pts.push({ r: 20 + 6 * Math.sin(Math.PI * 0.9 * u) - 1.5 * u, y });
  }
  return pts;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'test-prints');
  mkdirSync(outDir, { recursive: true });
  const profile = testCupProfile();
  const jobs = [
    ['test-cup-hollow-50mm.stl', { mode: 'hollow', wall: 1.6, floor: 2, minOpening: 8 }, 'resin, or filament with normal settings'],
    ['test-cup-solid-50mm.stl', { mode: 'solid' }, 'filament slicer vase/spiral mode'],
  ];
  let failed = false;
  for (const [name, opts, use] of jobs) {
    const { verts, tris } = revolve(closedOutline(profile, opts));
    const w = checkWatertight(tris), vol = signedVolume(verts, tris), b = bounds(verts);
    writeFileSync(join(outDir, name), toBinarySTL(verts, tris));
    console.log(`${name}  (${use})
  triangles ${tris.length}, watertight ${w.ok ? 'yes' : 'NO (' + w.badEdges + ' bad edges)'}
  size ${b.width.toFixed(1)} x ${b.depth.toFixed(1)} x ${b.height.toFixed(1)} mm, base at z = ${b.minY.toFixed(2)}
  volume ${(vol / 1000).toFixed(2)} cm3, about ${(vol / 1000 * 1.24).toFixed(1)} g PLA or ${(vol / 1000 * 1.1).toFixed(1)} g resin`);
    if (!w.ok || vol <= 0 || Math.abs(b.minY) > 1e-9) failed = true;
  }
  process.exit(failed ? 1 : 0);
}
