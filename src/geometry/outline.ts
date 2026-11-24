// Cross-section math for a revolved vessel. Pure TS, no Three.js.
// Units: millimeters. Axes: Y-up. A profile is the OUTER wall as points
// { r, y } from y = 0 (base) to y = H (rim), with y increasing and every r > 0.

export type ProfilePoint = { r: number; y: number };

export type OutlineOptions = {
  mode?: 'hollow' | 'solid';
  /** wall thickness in mm, measured at right angles to the surface */
  wall?: number;
  /** floor thickness in mm (hollow mode) */
  floor?: number;
  /** smallest allowed inner opening, as a diameter in mm */
  minOpening?: number;
};

/** Inner wall: offset inward so the wall is `wall` mm thick measured at right
 *  angles to the surface, not horizontally. Horizontal offset = wall * sqrt(1 + slope^2).
 *  Never narrower than minOpening (a diameter), so a neck can't seal the vessel shut. */
export function innerWall(profile: ProfilePoint[], wall: number, minOpening: number): ProfilePoint[] {
  const n = profile.length;
  return profile.map((p, i) => {
    const a = profile[Math.max(i - 1, 0)], b = profile[Math.min(i + 1, n - 1)];
    const slope = (b.r - a.r) / (b.y - a.y || 1e-9);
    const r = p.r - wall * Math.sqrt(1 + slope * slope);
    return { r: Math.max(r, minOpening / 2), y: p.y };
  });
}

/** Closed outline (cross-section) to spin around the axis.
 *  hollow: base center -> outer wall up -> flat rim -> inner wall down -> floor -> axis.
 *          Always open at the top: a hollow shape is never closed (resin would be trapped).
 *  solid:  base center -> outer wall up -> top center (for slicer vase/spiral mode). */
export function closedOutline(profile: ProfilePoint[], opts: OutlineOptions = {}): ProfilePoint[] {
  const { mode = 'hollow', wall = 2, floor = 2.5, minOpening = 8 } = opts;
  validateProfile(profile);
  const H = profile[profile.length - 1].y;
  if (mode === 'solid') return [{ r: 0, y: 0 }, ...profile, { r: 0, y: H }];
  if (!(floor > 0 && floor < H)) throw new Error(`floor (${floor} mm) must be between 0 and the height (${H} mm)`);
  const inner = innerWall(profile, wall, minOpening);
  // clip the inner wall at the floor height, interpolating the exact floor point
  const k = inner.findIndex(p => p.y > floor);
  const p0 = inner[k - 1], p1 = inner[k], t = (floor - p0.y) / (p1.y - p0.y);
  const floorPt = { r: p0.r + (p1.r - p0.r) * t, y: floor };
  const innerUp = [floorPt, ...inner.slice(k)];
  return [{ r: 0, y: 0 }, ...profile, ...innerUp.reverse(), { r: 0, y: floor }];
}

function validateProfile(profile: ProfilePoint[]): void {
  if (profile.length < 2) throw new Error('profile needs at least 2 points');
  if (profile[0].y !== 0) throw new Error('profile must start at y = 0');
  for (let i = 0; i < profile.length; i++) {
    const p = profile[i];
    if (!(p.r > 0) || !Number.isFinite(p.r)) throw new Error(`profile radius at row ${i} must be > 0`);
    if (i > 0 && !(p.y > profile[i - 1].y)) throw new Error(`profile y must increase (row ${i})`);
  }
}
