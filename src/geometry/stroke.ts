// Spin drawing (prompts/02 Step 4): a silhouette sketched on the axis plane edits the profile.
// Pure TS, no Three.js.
//
// - Draw anywhere, either side of the axis, bottom to top or top to bottom.
// - A stroke that doubles back uses its outermost radius at each height.
// - A stroke only changes the height range it covers, blended into the form at its ends.
//   A stroke from the base to the rim (or above it) replaces the whole profile.
// - A stroke that ends near the bottom snaps to the base; one that goes above the rim
//   makes the form taller.

import { clampRadii, radiusAt, type Shape, type ShapeLimits } from './shape';

/** mm on the vertical plane through the spin axis: |x| is distance from the axis, y is height. */
export type StrokePoint = { x: number; y: number };

export type StrokeOptions = {
  limits: ShapeLimits;
  /** gaussian smoothing along the stroke, mm (hand jitter) */
  smoothMm: number;
  /** a partial stroke blends into the form over this distance at its ends, mm */
  blendMm: number;
  /** a stroke ending this close to the base snaps to it; one this close to the rim counts as reaching it, mm */
  snapMm?: number;
};

export const SNAP_MM = 10;
/** strokes covering less height than this do nothing, mm */
export const MIN_STROKE_MM = 3;
const STEP_MM = 1;

/** Resample a polyline at even spacing along its length. */
export function resampleStroke(points: StrokePoint[], stepMm = STEP_MM): StrokePoint[] {
  if (points.length < 2) return points.slice();
  const out: StrokePoint[] = [{ ...points[0] }];
  let carry = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len === 0) continue;
    let t = stepMm - carry;
    while (t <= len) {
      out.push({ x: a.x + ((b.x - a.x) * t) / len, y: a.y + ((b.y - a.y) * t) / len });
      t += stepMm;
    }
    carry = len - (t - stepMm);
  }
  const last = points[points.length - 1];
  const tail = out[out.length - 1];
  if (tail.x !== last.x || tail.y !== last.y) out.push({ ...last });
  return out;
}

/** Gaussian smoothing of an evenly spaced stroke (sigma in samples), ends held in place. */
export function smoothStroke(points: StrokePoint[], sigma: number): StrokePoint[] {
  if (sigma <= 0 || points.length < 3) return points.slice();
  const n = points.length, k = Math.ceil(sigma * 3);
  const w = Array.from({ length: 2 * k + 1 }, (_, j) => Math.exp(-0.5 * ((j - k) / sigma) ** 2));
  return points.map((_, i) => {
    // shrink the window near the ends so the endpoints stay where they were drawn
    const r = Math.min(k, i, n - 1 - i);
    let sx = 0, sy = 0, sw = 0;
    for (let j = -r; j <= r; j++) {
      const q = points[i + j], wj = w[j + k];
      sx += q.x * wj; sy += q.y * wj; sw += wj;
    }
    return { x: sx / sw, y: sy / sw };
  });
}

/** The profile after applying a stroke, or null if the stroke is too small to mean anything. */
export function applyStroke(shape: Shape, points: StrokePoint[], opts: StrokeOptions): { heightMm: number; radii: number[] } | null {
  if (points.length < 2) return null;
  const snap = opts.snapMm ?? SNAP_MM;
  // distance from the axis, so either side works; then even spacing, then smoothing
  const pts = smoothStroke(resampleStroke(points.map(p => ({ x: Math.abs(p.x), y: p.y }))), opts.smoothMm / STEP_MM);
  let y0 = Infinity, y1 = -Infinity;
  for (const p of pts) { y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
  y0 = Math.max(0, y0);
  if (!(y1 - y0 >= MIN_STROKE_MM)) return null;

  const H0 = shape.heightMm;
  const toBase = y0 <= snap;
  if (toBase) y0 = 0;
  const toRim = y1 >= H0 - snap;
  const replace = toBase && toRim;
  // a full stroke sets the height; a stroke above the rim raises it; otherwise it stays
  const heightMm = Math.min(opts.limits.maxH, Math.max(opts.limits.minH, replace ? y1 : Math.max(H0, y1)));
  y1 = Math.min(y1, heightMm);

  const n = shape.radii.length;
  const yOf = (i: number) => (i / (n - 1)) * heightMm;
  // outermost radius per row, from the stroke samples
  const strokeR = new Array<number>(n).fill(NaN);
  for (const p of pts) {
    if (p.y < -snap || p.y > heightMm + 0.5) continue;
    const i = Math.min(n - 1, Math.max(0, Math.round((Math.max(0, p.y) / heightMm) * (n - 1))));
    if (!(strokeR[i] >= p.x)) strokeR[i] = p.x;
  }
  const filled: number[] = [];
  for (let i = 0; i < n; i++) if (strokeR[i] >= 0) filled.push(i);
  if (filled.length === 0) return null;
  // fill gaps between filled rows with straight lines; below the lowest sample (base snap)
  // and above the highest, hold the end radius
  for (let f = 0; f < filled.length; f++) {
    const a = filled[f], b = filled[f + 1];
    if (b === undefined) { for (let i = a + 1; i < n; i++) strokeR[i] = strokeR[a]; break; }
    for (let i = a + 1; i < b; i++) strokeR[i] = strokeR[a] + ((strokeR[b] - strokeR[a]) * (i - a)) / (b - a);
  }
  for (let i = 0; i < filled[0]; i++) strokeR[i] = strokeR[filled[0]];

  const blend = Math.max(0, opts.blendMm);
  const radii = Array.from({ length: n }, (_, i) => {
    const y = yOf(i);
    const old = radiusAt(shape, Math.min(y, H0));
    if (replace) return strokeR[i];
    if (y < y0 || y > y1) return old;
    // weight 1 inside the stroke, easing to 0 at a cut end (not at the base or the new rim)
    const fromBottom = toBase ? Infinity : y - y0;
    const fromTop = y1 >= heightMm - 1e-9 ? Infinity : y1 - y;
    const w = blend > 0 ? smoothstep(Math.min(fromBottom, fromTop) / blend) : 1;
    return old + (strokeR[i] - old) * w;
  });
  return { heightMm, radii: clampRadii(radii, opts.limits) };
}

function smoothstep(t: number): number {
  const u = Math.min(1, Math.max(0, t));
  return u * u * (3 - 2 * u);
}
