// Spin drawing (SPEC.md 4.5): a silhouette sketched on the axis plane becomes a profile.
// Pure TS, no Three.js.

import type { ShapeLimits } from './shape';

/** mm on the vertical plane through the spin axis: |x| is distance from the axis, y is height. */
export type StrokePoint = { x: number; y: number };

/** Strokes shorter than this fraction of the current height are ignored. */
export const MIN_STROKE_FRACTION = 0.3;
const BINS = 64;
/** the stroke is filled in between samples at this spacing, so a fast stroke leaves no holes, mm */
const DENSIFY_MM = 1;

/** Turn a stroke into a profile: bin the points by height, take the radius per bin (distance
 *  from the axis), fill gaps, smooth, and resample to `rows`. The top of the stroke becomes
 *  the new height; below the stroke the profile continues straight down to the base.
 *  Returns null for a stroke that is too short. */
export function strokeToProfile(
  points: StrokePoint[],
  opts: { rows: number; currentHeightMm: number; limits: ShapeLimits },
): { heightMm: number; radii: number[] } | null {
  const { rows, currentHeightMm, limits } = opts;
  if (points.length < 2) return null;
  let top = -Infinity, bottom = Infinity;
  for (const p of points) {
    top = Math.max(top, p.y);
    bottom = Math.min(bottom, p.y);
  }
  bottom = Math.max(0, bottom);
  if (!(top - bottom >= MIN_STROKE_FRACTION * currentHeightMm)) return null;
  const heightMm = Math.min(limits.maxH, Math.max(limits.minH, top));

  const sum = new Float64Array(BINS), count = new Float64Array(BINS);
  const add = (x: number, y: number) => {
    if (y < 0 || y > heightMm) return;
    const b = Math.min(BINS - 1, Math.floor((y / heightMm) * BINS));
    sum[b] += Math.abs(x);
    count[b]++;
  };
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1];
    const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / DENSIFY_MM));
    for (let k = 0; k < steps; k++) add(a.x + ((b.x - a.x) * k) / steps, a.y + ((b.y - a.y) * k) / steps);
  }
  const last = points[points.length - 1];
  add(last.x, last.y);

  const filled: number[] = [];
  for (let b = 0; b < BINS; b++) if (count[b] > 0) filled.push(b);
  if (filled.length === 0) return null;

  // radius per bin; empty bins take a straight line between their filled neighbors, or the nearest one
  let r = new Array<number>(BINS);
  let f = 0;
  for (let b = 0; b < BINS; b++) {
    while (f < filled.length - 1 && filled[f + 1] <= b) f++;
    const lo = filled[f], hi = filled[Math.min(f + 1, filled.length - 1)];
    const rLo = sum[lo] / count[lo], rHi = sum[hi] / count[hi];
    r[b] = b <= lo || hi === lo ? rLo : rLo + ((rHi - rLo) * (b - lo)) / (hi - lo);
  }

  for (let pass = 0; pass < 2; pass++) {
    r = r.map((v, b) => (r[Math.max(0, b - 1)] + 2 * v + r[Math.min(BINS - 1, b + 1)]) / 4);
  }

  // bin b covers heights around (b + 0.5) / BINS of the way up
  const radii = Array.from({ length: rows }, (_, i) => {
    const pos = Math.min(BINS - 1, Math.max(0, (i / (rows - 1)) * BINS - 0.5));
    const b = Math.min(BINS - 2, Math.floor(pos)), t = pos - b;
    return Math.min(limits.maxR, Math.max(limits.minR, r[b] * (1 - t) + r[b + 1] * t));
  });
  return { heightMm, radii };
}
