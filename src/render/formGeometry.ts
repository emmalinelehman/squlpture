// Display mesh only. Exports never use this (SPEC.md section 6): they are rebuilt
// from the shape data in src/geometry.

import * as THREE from 'three';
import { OVERHANG_TOLERANCE_DEG, overhangOfNormal, type ProfilePoint } from '../geometry';

/** Normals that differ by more than this (degrees) get split, so the rim and base edges stay crisp. */
const CREASE_DEG = 35;

type StripPoint = { r: number; y: number; nr: number; ny: number; breakBefore: boolean };

/** vertex color multiplier for surfaces steeper than the printer allows (SPEC.md 5) */
const OVERHANG_TINT = [1, 0.22, 0.2] as const;

/** Lathe an outline (cross-section in r, y) into a display BufferGeometry, about 128 segments.
 *  The outline runs counter-clockwise in the (r, y) plane, so (dy, -dr) points outward.
 *  With `overhangDeg`, surfaces that overhang by more than that are tinted red. */
export function buildDisplayGeometry(outline: ProfilePoint[], segments = 128, overhangDeg: number | null = null): THREE.BufferGeometry {
  const n = outline.length;
  // outward normal of each segment k -> k+1 (open polyline; the closing segment lies on the axis)
  const segN: [number, number][] = [];
  for (let k = 0; k < n - 1; k++) {
    const dr = outline[k + 1].r - outline[k].r, dy = outline[k + 1].y - outline[k].y;
    const len = Math.hypot(dr, dy) || 1;
    segN.push([dy / len, -dr / len]);
  }
  const cosCrease = Math.cos((CREASE_DEG * Math.PI) / 180);
  const strip: StripPoint[] = [];
  for (let k = 0; k < n; k++) {
    const { r, y } = outline[k];
    const before = segN[k - 1], after = segN[k];
    if (!before || !after) {
      const nn = (before ?? after)!;
      strip.push({ r, y, nr: nn[0], ny: nn[1], breakBefore: false });
    } else if (before[0] * after[0] + before[1] * after[1] < cosCrease) {
      strip.push({ r, y, nr: before[0], ny: before[1], breakBefore: false });
      strip.push({ r, y, nr: after[0], ny: after[1], breakBefore: true });
    } else {
      const nr = before[0] + after[0], ny = before[1] + after[1], len = Math.hypot(nr, ny) || 1;
      strip.push({ r, y, nr: nr / len, ny: ny / len, breakBefore: false });
    }
  }

  const cols = segments + 1; // duplicate seam column so UVs wrap cleanly; normals are analytic
  const pos = new Float32Array(strip.length * cols * 3);
  const nor = new Float32Array(strip.length * cols * 3);
  const uv = new Float32Array(strip.length * cols * 2);
  const col = new Float32Array(strip.length * cols * 3).fill(1);
  let arc = 0;
  const arcs: number[] = [];
  for (let k = 0; k < strip.length; k++) {
    if (k > 0) arc += Math.hypot(strip[k].r - strip[k - 1].r, strip[k].y - strip[k - 1].y);
    arcs.push(arc);
  }
  for (let k = 0; k < strip.length; k++) {
    const s = strip[k];
    // the base sits on the bed, so it is not an overhang
    const over = overhangDeg !== null && s.y > 0.01 && overhangOfNormal(s.ny) > overhangDeg + OVERHANG_TOLERANCE_DEG;
    for (let j = 0; j < cols; j++) {
      const a = (j / segments) * Math.PI * 2, c = Math.cos(a), sn = Math.sin(a);
      const o = (k * cols + j) * 3;
      pos[o] = s.r * c; pos[o + 1] = s.y; pos[o + 2] = s.r * sn;
      nor[o] = s.nr * c; nor[o + 1] = s.ny; nor[o + 2] = s.nr * sn;
      if (over) { col[o] = OVERHANG_TINT[0]; col[o + 1] = OVERHANG_TINT[1]; col[o + 2] = OVERHANG_TINT[2]; }
      const u = (k * cols + j) * 2;
      uv[u] = j / segments; uv[u + 1] = arcs[k] / (arc || 1);
    }
  }
  const idx: number[] = [];
  for (let k = 0; k < strip.length - 1; k++) {
    if (strip[k + 1].breakBefore) continue; // crease: the two copies of a corner share no band
    for (let j = 0; j < segments; j++) {
      const a = k * cols + j, b = a + 1, d = a + cols, c = d + 1;
      idx.push(a, d, c, a, c, b); // counter-clockwise seen from outside
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  return geo;
}
