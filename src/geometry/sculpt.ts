// Sculpting operations on the radius rows (SPEC.md 4.4). Pure: each returns new rows.
// Changes ease toward the target with a gaussian falloff over neighboring rows, never snapping.

/** Gaussian falloff width (sigma) as a fraction of the height. */
export const FALLOFF_FRACTION = 0.06;

/** Falloff sigma in rows for a shape with n rows. */
export function falloffRows(n: number): number {
  return FALLOFF_FRACTION * (n - 1);
}

/** Gaussian weights around a (fractional) center row, 0 beyond 3 sigma. */
export function falloff(n: number, center: number, sigma: number): Float64Array {
  const w = new Float64Array(n);
  const lo = Math.max(0, Math.floor(center - 3 * sigma)), hi = Math.min(n - 1, Math.ceil(center + 3 * sigma));
  for (let i = lo; i <= hi; i++) w[i] = Math.exp(-0.5 * ((i - center) / sigma) ** 2);
  return w;
}

/** Fraction of the remaining distance to cover this frame: 1 - exp(-rate * dt * spinRate). */
export function easeAmount(ratePerSecond: number, dt: number, spinRate: number): number {
  return 1 - Math.exp(-ratePerSecond * dt * spinRate);
}

/** Radius at a fractional row, linear between rows. */
export function sampleRows(radii: number[], row: number): number {
  const n = radii.length;
  const u = Math.min(n - 1, Math.max(0, row));
  const i = Math.min(n - 2, Math.floor(u)), f = u - i;
  return radii[i] * (1 - f) + radii[i + 1] * f;
}

/** Press: the wall at `row` moves in toward the fingertip; neighbors move with it by the
 *  gaussian falloff. Inward only, and only while the fingertip is inside the wall at that row.
 *  A displacement rather than a per-row target, so holding still always leaves a smooth
 *  gaussian dent, never a ledge. */
export function press(radii: number[], row: number, targetR: number, amount: number, sigma = falloffRows(radii.length)): number[] {
  const delta = Math.min(0, targetR - sampleRows(radii, row)) * amount;
  if (delta === 0) return radii.slice();
  const w = falloff(radii.length, row, sigma);
  return radii.map((r, i) => r + delta * w[i]);
}

/** Pull (grab): the region around the row shifts so the wall at `row` follows targetR, in or out.
 *  A displacement, not a flatten: detail nearby is carried along. */
export function pull(radii: number[], row: number, targetR: number, amount: number, sigma = falloffRows(radii.length)): number[] {
  const w = falloff(radii.length, row, sigma);
  const delta = (targetR - sampleRows(radii, row)) * amount;
  return radii.map((r, i) => r + delta * w[i]);
}

/** Smooth: blend rows near `row` toward a local average. */
export function smooth(radii: number[], row: number, amount: number, sigma = falloffRows(radii.length)): number[] {
  const n = radii.length;
  const w = falloff(n, row, sigma);
  const k = Math.max(1, Math.round(sigma / 4)); // blur radius in rows
  const out = radii.slice();
  for (let i = 0; i < n; i++) {
    if (w[i] === 0) continue;
    let sum = 0, wsum = 0;
    for (let j = -2 * k; j <= 2 * k; j++) {
      const idx = Math.min(n - 1, Math.max(0, i + j));
      const g = Math.exp(-0.5 * (j / k) ** 2);
      sum += radii[idx] * g;
      wsum += g;
    }
    out[i] = radii[i] + (sum / wsum - radii[i]) * w[i] * amount;
  }
  return out;
}

/** Height eases toward the target, clamped. Rows stay evenly spaced, so the profile stretches. */
export function easeHeight(heightMm: number, targetMm: number, amount: number, minMm: number, maxMm: number): number {
  const t = Math.min(maxMm, Math.max(minMm, targetMm));
  return heightMm + (t - heightMm) * amount;
}
