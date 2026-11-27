// Air strokes (draw mode): lines and ribbons drawn in the air around the form. Pure TS.
//
// A stroke is a smoothed centerline in the clay's own spinning frame (mm, Y-up, the spin axis
// at x = z = 0) and a cross-section: a line is round, a ribbon is a flat band with rounded
// edges whose broad face looks toward the spin axis. Drawing while the form spins records the
// pen in that turning frame, so a still pen wraps a ring around the form.
//
// The solid of a stroke is exact: each segment is a flat strip (the ribbon's core, zero wide
// for a line) grown by half the thickness in every direction. strokeSdf is its signed
// distance, which the export unions with the clay (solid.ts).
//
// A stroke prints only if it is at least the printer's minimum thickness and joins the form,
// directly or through other strokes that print (checkStrokes). snapStroke bends a loose
// stroke's nearer end onto the nearest surface.

import { ISO, denseView, densityAt, gridI, gridJ, gridK, sampleX, sampleY, sampleZ, type Clay } from './clay';

export type StrokeKind = 'line' | 'ribbon';

export type AirStroke = {
  kind: StrokeKind;
  /** the thin dimension: a line's diameter, a ribbon's thickness, mm */
  thicknessMm: number;
  /** a ribbon's width, mm; a line's equals its thickness */
  widthMm: number;
  /** centerline in the clay frame, mm: x, y, z per point, about STEP_MM apart */
  points: Float64Array;
};

/** centerline point spacing, mm */
export const STEP_MM = 1;
/** a stroke shorter than this (or than its own thickness) is a slip of the pen, mm */
export const MIN_LENGTH_MM = 3;
/** most points one stroke keeps (4 m of stroke) */
export const MAX_POINTS = 4000;
/** how far a stroke must reach into the form or another stroke to count as joined, mm */
export const JOIN_MM = 0.4;

/** A point on the camera-facing plane through the axis (x across, y up, mm), as the clay
 *  frame sees it when the form has turned by `angle` (same convention as clayTools). */
export function axisToClay(x: number, y: number, angle: number): [number, number, number] {
  return [x * Math.cos(angle), y, x * Math.sin(angle)];
}

/** Polyline length, mm. */
export function polylineLength(p: ArrayLike<number>): number {
  let len = 0;
  for (let i = 3; i < p.length; i += 3) len += Math.hypot(p[i] - p[i - 3], p[i + 1] - p[i - 2], p[i + 2] - p[i - 1]);
  return len;
}

/** Points every `step` mm along a polyline (both ends kept). */
export function resamplePolyline(p: ArrayLike<number>, step = STEP_MM): Float64Array {
  const n = Math.floor(p.length / 3);
  if (n < 2) return Float64Array.from(Array.prototype.slice.call(p, 0, n * 3));
  const total = polylineLength(p);
  const count = Math.min(MAX_POINTS, Math.max(2, Math.round(total / step) + 1));
  const out = new Float64Array(count * 3);
  const spacing = total / (count - 1);
  let seg = 0, segStart = 0;
  let segLen = Math.hypot(p[3] - p[0], p[4] - p[1], p[5] - p[2]);
  for (let k = 0; k < count; k++) {
    const s = k === count - 1 ? total : k * spacing;
    while (seg < n - 2 && s > segStart + segLen) {
      segStart += segLen;
      seg++;
      const o = seg * 3;
      segLen = Math.hypot(p[o + 3] - p[o], p[o + 4] - p[o + 1], p[o + 5] - p[o + 2]);
    }
    const t = segLen > 0 ? Math.min(1, Math.max(0, (s - segStart) / segLen)) : 0;
    const o = seg * 3;
    for (let c = 0; c < 3; c++) out[k * 3 + c] = p[o + c] + (p[o + 3 + c] - p[o + c]) * t;
  }
  return out;
}

/** Moving-average smoothing over about `mm` on each side, three passes (close to a gaussian).
 *  The ends stay where they are: the window shrinks toward them. */
export function smoothPolyline(p: Float64Array, mm: number, step = STEP_MM): Float64Array {
  const n = p.length / 3, half = Math.round(mm / step / 2);
  if (half < 1 || n < 3) return p.slice();
  let a = p.slice(), b = new Float64Array(p.length);
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i < n; i++) {
      const w = Math.min(half, i, n - 1 - i);
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let j = i - w; j <= i + w; j++) sum += a[j * 3 + c];
        b[i * 3 + c] = sum / (2 * w + 1);
      }
    }
    [a, b] = [b, a];
  }
  return a;
}

/** A stroke from the raw pen path (clay frame), or null when it is too short to keep. */
export function buildStroke(raw: ArrayLike<number>, kind: StrokeKind, thicknessMm: number, widthMm: number, smoothMm: number): AirStroke | null {
  if (raw.length < 6) return null;
  const even = resamplePolyline(raw, STEP_MM);
  const points = resamplePolyline(smoothPolyline(even, smoothMm), STEP_MM);
  if (polylineLength(points) < Math.max(MIN_LENGTH_MM, thicknessMm)) return null;
  return { kind, thicknessMm, widthMm: kind === 'line' ? thicknessMm : Math.max(thicknessMm, widthMm), points };
}

export const halfThickness = (s: AirStroke) => s.thicknessMm / 2;
/** half the width of the ribbon's flat core (0 for a line), mm */
export const coreHalf = (s: AirStroke) => Math.max(0, (s.widthMm - s.thicknessMm) / 2);
/** furthest the solid reaches from its centerline, mm */
export const reach = (s: AirStroke) => halfThickness(s) + coreHalf(s);

export type StrokeFrames = {
  /** unit tangent per point */
  t: Float64Array;
  /** unit normal per point, toward the spin axis's outside (the ribbon's thin direction) */
  n: Float64Array;
  /** unit binormal t x n per point (the ribbon's width direction) */
  b: Float64Array;
};

const frameCache = new WeakMap<Float64Array, StrokeFrames>();

/** A frame at each centerline point. The normal is the outward direction from the spin axis,
 *  made square to the tangent, so a ribbon's broad face looks at the axis: a ring drawn while
 *  spinning is a band, a vertical stroke faces outward. Where the stroke runs straight out
 *  from the axis the last good normal carries on. */
export function strokeFrames(points: Float64Array): StrokeFrames {
  const hit = frameCache.get(points);
  if (hit) return hit;
  const n = points.length / 3;
  const T = new Float64Array(n * 3), N = new Float64Array(n * 3), B = new Float64Array(n * 3);
  let px = 0, py = 1, pz = 0; // previous normal; straight up until there is one
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1) * 3, c = Math.min(n - 1, i + 1) * 3;
    let tx = points[c] - points[a], ty = points[c + 1] - points[a + 1], tz = points[c + 2] - points[a + 2];
    const tl = Math.hypot(tx, ty, tz) || 1;
    tx /= tl; ty /= tl; tz /= tl;
    const o = i * 3, x = points[o], z = points[o + 2], r = Math.hypot(x, z);
    let nx = 0, ny = 0, nz = 0, ok = false;
    if (r > 1) {
      const rx = x / r, rz = z / r, d = rx * tx + rz * tz;
      nx = rx - d * tx; ny = -d * ty; nz = rz - d * tz;
      ok = Math.hypot(nx, ny, nz) > 0.3;
    }
    if (!ok) {
      // carry the previous normal (or straight up) across, square to the tangent
      const d = px * tx + py * ty + pz * tz;
      nx = px - d * tx; ny = py - d * ty; nz = pz - d * tz;
      if (Math.hypot(nx, ny, nz) < 1e-3) {
        // the tangent runs along it: use the axis the tangent is furthest from
        const ax = Math.abs(tx) < Math.abs(ty) ? (Math.abs(tx) < Math.abs(tz) ? 0 : 2) : Math.abs(ty) < Math.abs(tz) ? 1 : 2;
        const e = [0, 0, 0]; e[ax] = 1;
        const d2 = e[0] * tx + e[1] * ty + e[2] * tz;
        nx = e[0] - d2 * tx; ny = e[1] - d2 * ty; nz = e[2] - d2 * tz;
      }
    }
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    T[o] = tx; T[o + 1] = ty; T[o + 2] = tz;
    N[o] = nx; N[o + 1] = ny; N[o + 2] = nz;
    B[o] = ty * nz - tz * ny; B[o + 1] = tz * nx - tx * nz; B[o + 2] = tx * ny - ty * nx;
    px = nx; py = ny; pz = nz;
  }
  const f = { t: T, n: N, b: B };
  frameCache.set(points, f);
  return f;
}

/** Signed distance (mm, negative inside) from a point to segment `i` (points i to i + 1). */
function segmentSdf(s: AirStroke, f: StrokeFrames, i: number, x: number, y: number, z: number): number {
  const P = s.points, o = i * 3, q = o + 3;
  const ax = P[o], ay = P[o + 1], az = P[o + 2];
  const dx = P[q] - ax, dy = P[q + 1] - ay, dz = P[q + 2] - az;
  const len2 = dx * dx + dy * dy + dz * dz;
  const wx = x - ax, wy = y - ay, wz = z - az;
  const t = len2 > 0 ? Math.min(1, Math.max(0, (wx * dx + wy * dy + wz * dz) / len2)) : 0;
  const cx = wx - dx * t, cy = wy - dy * t, cz = wz - dz * t;
  const ht = halfThickness(s), core = coreHalf(s);
  if (core === 0) return Math.sqrt(cx * cx + cy * cy + cz * cz) - ht;
  // the ribbon: distance to the flat core strip (width along b), less half the thickness
  const N = f.n, B = f.b;
  let nx = N[o] + (N[q] - N[o]) * t, ny = N[o + 1] + (N[q + 1] - N[o + 1]) * t, nz = N[o + 2] + (N[q + 2] - N[o + 2]) * t;
  let bx = B[o] + (B[q] - B[o]) * t, by = B[o + 1] + (B[q + 1] - B[o + 1]) * t, bz = B[o + 2] + (B[q + 2] - B[o + 2]) * t;
  const nl = Math.hypot(nx, ny, nz) || 1, bl = Math.hypot(bx, by, bz) || 1;
  nx /= nl; ny /= nl; nz /= nl; bx /= bl; by /= bl; bz /= bl;
  const v = cx * nx + cy * ny + cz * nz, w = cx * bx + cy * by + cz * bz;
  const u2 = Math.max(0, cx * cx + cy * cy + cz * cz - v * v - w * w);
  const ww = Math.max(0, Math.abs(w) - core);
  return Math.sqrt(u2 + v * v + ww * ww) - ht;
}

/** Signed distance from a point to the whole stroke (brute force; StrokeField is the fast way). */
export function strokeSdf(s: AirStroke, x: number, y: number, z: number): number {
  const f = strokeFrames(s.points), segs = s.points.length / 3 - 1;
  let best = Infinity;
  for (let i = 0; i < segs; i++) best = Math.min(best, segmentSdf(s, f, i, x, y, z));
  return best;
}

/** Bounds of a stroke's solid, mm. */
export function strokeBounds(s: AirStroke): { min: [number, number, number]; max: [number, number, number] } {
  const r = reach(s), P = s.points;
  const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < P.length; i += 3) for (let c = 0; c < 3; c++) {
    if (P[i + c] - r < min[c]) min[c] = P[i + c] - r;
    if (P[i + c] + r > max[c]) max[c] = P[i + c] + r;
  }
  return { min, max };
}

/** Many strokes' segments in a hash grid, for fast distance queries (validity and export). */
export class StrokeField {
  /** cell size of the hash grid, mm */
  private readonly g: number;
  private readonly cells = new Map<number, number[]>();
  /** per segment: stroke index, segment index */
  private readonly segStroke: number[] = [];
  private readonly segIndex: number[] = [];
  private readonly frames: StrokeFrames[];

  /** `margin`: segments are found from this far outside their solid, mm. */
  constructor(readonly strokes: AirStroke[], margin = 2, g = 8) {
    this.g = g;
    this.frames = strokes.map(s => strokeFrames(s.points));
    strokes.forEach((s, si) => {
      const P = s.points, r = reach(s) + margin;
      for (let i = 0; i + 3 < P.length; i += 3) {
        const id = this.segStroke.length;
        this.segStroke.push(si);
        this.segIndex.push(i / 3);
        const lo = [0, 1, 2].map(c => Math.floor((Math.min(P[i + c], P[i + 3 + c]) - r) / g));
        const hi = [0, 1, 2].map(c => Math.floor((Math.max(P[i + c], P[i + 3 + c]) + r) / g));
        for (let a = lo[0]; a <= hi[0]; a++) for (let b = lo[1]; b <= hi[1]; b++) for (let c = lo[2]; c <= hi[2]; c++) {
          const key = cellKey(a, b, c);
          const list = this.cells.get(key);
          if (list) list.push(id); else this.cells.set(key, [id]);
        }
      }
    });
  }

  get empty(): boolean { return this.segStroke.length === 0; }

  /** Signed distance to the nearest stroke, or Infinity when none is within the margin.
   *  `skip`: leave out this stroke (index into the strokes). */
  sdf(x: number, y: number, z: number, skip = -1): number {
    const list = this.cells.get(cellKey(Math.floor(x / this.g), Math.floor(y / this.g), Math.floor(z / this.g)));
    if (!list) return Infinity;
    let best = Infinity;
    for (const id of list) {
      const si = this.segStroke[id];
      if (si === skip) continue;
      const d = segmentSdf(this.strokes[si], this.frames[si], this.segIndex[id], x, y, z);
      if (d < best) best = d;
    }
    return best;
  }

  /** Add to `out` every stroke (other than `skip`) whose solid contains the point. */
  strokesAt(x: number, y: number, z: number, skip: number, out: Set<number>): void {
    const list = this.cells.get(cellKey(Math.floor(x / this.g), Math.floor(y / this.g), Math.floor(z / this.g)));
    if (!list) return;
    for (const id of list) {
      const si = this.segStroke[id];
      if (si === skip || out.has(si)) continue;
      if (segmentSdf(this.strokes[si], this.frames[si], this.segIndex[id], x, y, z) < 0) out.add(si);
    }
  }

  /** True when no stroke can reach into the ball (center, radius): all of it is outside. */
  clearOfBall(x: number, y: number, z: number, radius: number): boolean {
    const g = this.g, seen = new Set<number>();
    const lo = [x, y, z].map(v => Math.floor((v - radius) / g)), hi = [x, y, z].map(v => Math.floor((v + radius) / g));
    for (let a = lo[0]; a <= hi[0]; a++) for (let b = lo[1]; b <= hi[1]; b++) for (let c = lo[2]; c <= hi[2]; c++) {
      const list = this.cells.get(cellKey(a, b, c));
      if (!list) continue;
      for (const id of list) {
        if (seen.has(id)) continue;
        seen.add(id);
        const si = this.segStroke[id], s = this.strokes[si];
        // distance to the segment's centerline less its reach is a lower bound on its sdf
        const P = s.points, o = this.segIndex[id] * 3;
        if (distToSegment(P, o, x, y, z) - reach(s) <= radius) return false;
      }
    }
    return true;
  }
}

const cellKey = (a: number, b: number, c: number) => ((a + 512) * 1024 + (b + 512)) * 1024 + (c + 512);

function distToSegment(P: Float64Array, o: number, x: number, y: number, z: number): number {
  const ax = P[o], ay = P[o + 1], az = P[o + 2];
  const dx = P[o + 3] - ax, dy = P[o + 4] - ay, dz = P[o + 5] - az;
  const len2 = dx * dx + dy * dy + dz * dz;
  const wx = x - ax, wy = y - ay, wz = z - az;
  const t = len2 > 0 ? Math.min(1, Math.max(0, (wx * dx + wy * dy + wz * dz) / len2)) : 0;
  return Math.hypot(wx - dx * t, wy - dy * t, wz - dz * t);
}

/** Points well inside a stroke's solid (JOIN_MM in from its surface): the centerline and a
 *  ring around it at each point. `fn` returns true to stop early. */
function forInnerPoints(s: AirStroke, fn: (x: number, y: number, z: number) => boolean): boolean {
  const f = strokeFrames(s.points), P = s.points;
  const rv = Math.max(0, halfThickness(s) - JOIN_MM), rw = Math.max(0, reach(s) - JOIN_MM);
  for (let i = 0; i < P.length; i += 3) {
    if (fn(P[i], P[i + 1], P[i + 2])) return true;
    if (rv === 0 && rw === 0) continue;
    for (let k = 0; k < 8; k++) {
      const a = (k * Math.PI) / 4, cv = Math.cos(a) * rv, sw = Math.sin(a) * rw;
      if (fn(P[i] + f.n[i] * cv + f.b[i] * sw, P[i + 1] + f.n[i + 1] * cv + f.b[i + 1] * sw, P[i + 2] + f.n[i + 2] * cv + f.b[i + 2] * sw)) return true;
    }
  }
  return false;
}

/** True when the stroke reaches into the clay. */
export function touchesClay(clay: Clay, s: AirStroke): boolean {
  return forInnerPoints(s, (x, y, z) => y > 0 && densityAt(clay, x, y, z) > ISO);
}

export type StrokeProblem = 'thin' | 'floating' | 'chain';
export type StrokeStatus = { valid: boolean; problem: StrokeProblem | null; reason: string };

const mm = (v: number) => `${v.toFixed(1)} mm`;

/** Which strokes print. A stroke prints when it is at least `minThicknessMm` thick and
 *  reaches into the form, or into another stroke that prints. */
export function checkStrokes(clay: Clay, strokes: AirStroke[], minThicknessMm: number): StrokeStatus[] {
  const n = strokes.length;
  const thick = strokes.map(s => s.thicknessMm >= minThicknessMm - 1e-9);
  const field = new StrokeField(strokes, 0.5);
  // stroke a joins stroke b when a point well inside a is inside b (either way round)
  const links: Set<number>[] = strokes.map(() => new Set());
  for (let a = 0; a < n; a++) {
    const near = new Set<number>();
    forInnerPoints(strokes[a], (x, y, z) => { field.strokesAt(x, y, z, a, near); return near.size === n - 1; });
    for (const b of near) { links[a].add(b); links[b].add(a); }
  }
  const anchored = strokes.map((s, i) => thick[i] && touchesClay(clay, s));
  const reached = anchored.slice();
  const queue = anchored.flatMap((v, i) => (v ? [i] : []));
  while (queue.length) {
    const a = queue.pop()!;
    for (const b of links[a]) if (!reached[b] && thick[b]) { reached[b] = true; queue.push(b); }
  }
  return strokes.map((s, i): StrokeStatus => {
    if (!thick[i]) return { valid: false, problem: 'thin', reason: `Too thin to print: ${mm(s.thicknessMm)}, needs at least ${mm(minThicknessMm)}` };
    if (reached[i]) return { valid: true, problem: null, reason: '' };
    if (links[i].size > 0) return { valid: false, problem: 'chain', reason: 'Only touches strokes that don’t reach the form' };
    return { valid: false, problem: 'floating', reason: 'Not touching the form' };
  });
}

/** The status a stroke in progress would have, given the strokes that already print: cheap
 *  enough to run many times a second while drawing. */
export function previewStatus(clay: Clay, printing: AirStroke[], s: AirStroke, minThicknessMm: number): StrokeStatus {
  if (s.thicknessMm < minThicknessMm - 1e-9) return { valid: false, problem: 'thin', reason: `Too thin to print: ${mm(s.thicknessMm)}, needs at least ${mm(minThicknessMm)}` };
  if (touchesClay(clay, s)) return { valid: true, problem: null, reason: '' };
  const field = new StrokeField(printing, 0.5), hit = new Set<number>();
  if (!field.empty && forInnerPoints(s, (x, y, z) => { field.strokesAt(x, y, z, -1, hit); return hit.size > 0; })) return { valid: true, problem: null, reason: '' };
  return { valid: false, problem: 'floating', reason: 'Not touching the form' };
}

/** Where the nearest surface is from a point: the form's, found by searching the clay grid,
 *  or a printing stroke's centerline. `target` is a point just inside that surface (so a
 *  stroke end moved there joins it), `gap` how far the point is from it, mm. */
function nearestTarget(source: Clay, printing: AirStroke[], x: number, y: number, z: number, depthMm: number): { target: [number, number, number]; gap: number } | null {
  const clay = denseView(source); // a search over many samples
  let best: { target: [number, number, number]; gap: number } | null = null;
  // the form: the nearest clay sample within 100 mm, then the surface on the way to it
  const R = 100, c = clay.cell;
  const i0 = Math.max(1, Math.floor(gridI(clay, x - R))), i1 = Math.min(clay.nx - 2, Math.ceil(gridI(clay, x + R)));
  const j0 = Math.max(1, Math.floor(gridJ(clay, y - R))), j1 = Math.min(clay.ny - 2, Math.ceil(gridJ(clay, y + R)));
  const k0 = Math.max(1, Math.floor(gridK(clay, z - R))), k1 = Math.min(clay.nz - 2, Math.ceil(gridK(clay, z + R)));
  let bd = Infinity, bx = 0, by = 0, bz = 0;
  for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    if (clay.data[i + clay.nx * (j + clay.ny * k)] <= ISO) continue;
    const sx = sampleX(clay, i), sy = sampleY(clay, j), sz = sampleZ(clay, k);
    const d = (sx - x) ** 2 + (sy - y) ** 2 + (sz - z) ** 2;
    if (d < bd) { bd = d; bx = sx; by = sy; bz = sz; }
  }
  if (bd < Infinity) {
    // bisect between the point (outside) and the sample (inside) for the surface
    let lo = 0, hi = 1;
    for (let it = 0; it < 24; it++) {
      const m = (lo + hi) / 2;
      if (densityAt(clay, x + (bx - x) * m, y + (by - y) * m, z + (bz - z) * m) > ISO) hi = m; else lo = m;
    }
    const len = Math.sqrt(bd) || 1, ux = (bx - x) / len, uy = (by - y) / len, uz = (bz - z) / len;
    const sx = x + (bx - x) * hi, sy = y + (by - y) * hi, sz = z + (bz - z) * hi;
    const gap = Math.hypot(sx - x, sy - y, sz - z);
    const into = Math.min(depthMm, Math.max(c * 0.5, len - gap)); // no deeper than the sample we found
    best = { target: [sx + ux * into, sy + uy * into, sz + uz * into], gap };
  }
  // printing strokes: their centerline is deep inside them
  for (const s of printing) {
    const P = s.points;
    for (let i = 0; i < P.length; i += 3) {
      const d = Math.hypot(P[i] - x, P[i + 1] - y, P[i + 2] - z) - reach(s);
      if (!best || d < best.gap) best = { target: [P[i], P[i + 1], P[i + 2]], gap: Math.max(0, d) };
    }
  }
  return best;
}

/** A loose stroke with its nearer end bent onto the nearest surface (the form, or a stroke
 *  that prints). The bend fades out along the stroke, so the far end stays where it was
 *  unless the stroke is short. null when there is nothing to snap to. */
export function snapStroke(clay: Clay, printing: AirStroke[], s: AirStroke): AirStroke | null {
  const P = s.points, n = P.length / 3;
  const depth = Math.max(JOIN_MM * 2, halfThickness(s));
  const ends = [0, n - 1].map(i => ({ i, hit: nearestTarget(clay, printing, P[i * 3], P[i * 3 + 1], P[i * 3 + 2], depth) }));
  const end = ends.filter(e => e.hit).sort((a, b) => a.hit!.gap - b.hit!.gap)[0];
  if (!end) return null;
  const [tx, ty, tz] = end.hit!.target, o = end.i * 3;
  const ox = tx - P[o], oy = ty - P[o + 1], oz = tz - P[o + 2];
  const offset = Math.hypot(ox, oy, oz);
  // bend over a length that grows with the jump, so the stroke curves into the surface
  const total = polylineLength(P), L = Math.min(total, Math.max(15, offset * 2.5));
  const out = P.slice();
  let s0 = 0;
  for (let k = 0; k < n; k++) {
    const idx = end.i === 0 ? k : n - 1 - k;
    if (k > 0) {
      const a = (end.i === 0 ? idx - 1 : idx + 1) * 3, b = idx * 3;
      s0 += Math.hypot(P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]);
    }
    if (s0 > L) break;
    const w = 0.5 * (1 + Math.cos((Math.PI * s0) / L));
    out[idx * 3] += ox * w; out[idx * 3 + 1] += oy * w; out[idx * 3 + 2] += oz * w;
  }
  return { ...s, points: out };
}

/** Rough volume of a stroke's solid (overlaps with the form are not taken off), mm^3. */
export function strokeVolume(s: AirStroke): number {
  const ht = halfThickness(s), core = coreHalf(s);
  return polylineLength(s.points) * (Math.PI * ht * ht + 4 * ht * core) + (4 / 3) * Math.PI * ht ** 3;
}

/** A stroke in a project file: points rounded to 0.01 mm. */
export type PackedStroke = { kind: StrokeKind; t: number; w: number; p: number[] };

export function packStroke(s: AirStroke): PackedStroke {
  return { kind: s.kind, t: s.thicknessMm, w: s.widthMm, p: Array.from(s.points, v => Math.round(v * 100) / 100) };
}

/** A stroke back from a file, or null if it is damaged. */
export function unpackStroke(v: unknown): AirStroke | null {
  const o = v as Partial<PackedStroke> | null;
  if (!o || typeof o !== 'object' || (o.kind !== 'line' && o.kind !== 'ribbon')) return null;
  const ok = (x: unknown, lo: number, hi: number): x is number => typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi;
  if (!ok(o.t, 0.1, 50) || !ok(o.w, o.t, 200) || !Array.isArray(o.p)) return null;
  if (o.p.length < 6 || o.p.length % 3 !== 0 || o.p.length > MAX_POINTS * 3 || !o.p.every(x => ok(x, -2000, 2000))) return null;
  return { kind: o.kind, thicknessMm: o.t, widthMm: o.kind === 'line' ? o.t : o.w, points: Float64Array.from(o.p) };
}
