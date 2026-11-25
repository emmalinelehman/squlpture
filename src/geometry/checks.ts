// Printability checks and readouts for the export panel (SPEC.md 6.2).
// Warnings never block a download; a watertight failure is a bug.

import { exportOutline, exportProfile } from './export';
import { checkWatertight, type Mesh } from './mesh';
import { innerWall, type ProfilePoint } from './outline';
import type { PrinterProfile } from './printers';
import type { Shape } from './shape';

export type CheckStatus = 'pass' | 'warn' | 'fail' | 'pending';
export type CheckId = 'watertight' | 'wall' | 'overhang' | 'fits' | 'base' | 'strokes';
export type Check = { id: CheckId; label: string; status: CheckStatus; detail: string };

export type Readouts = {
  heightMm: number;
  maxWidthMm: number;
  /** null in solid mode */
  wallMm: number | null;
  volumeCm3: number;
  grams: number;
  materialLabel: string;
};

/** Base must be at least this wide (mm) and this fraction of the widest point to stand well. */
export const MIN_BASE_MM = 10;
export const MIN_BASE_FRACTION = 0.3;

const fmt = (x: number, d = 1) => x.toFixed(d).replace(/\.0+$/, '');

/** Shortest distance from (r, y) to a polyline in the (r, y) plane. */
export function distanceToPolyline(r: number, y: number, line: ProfilePoint[]): number {
  let best = Infinity;
  for (let i = 0; i < line.length - 1; i++) {
    const a = line[i], b = line[i + 1];
    const dr = b.r - a.r, dy = b.y - a.y;
    const len2 = dr * dr + dy * dy;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((r - a.r) * dr + (y - a.y) * dy) / len2)) : 0;
    const d = Math.hypot(r - (a.r + t * dr), y - (a.y + t * dy));
    if (d < best) best = d;
  }
  return best;
}

/** Volume of the solid of revolution of a closed outline, mm^3 (frustum sum, exact for a lathe
 *  with infinitely many segments; the 256-segment mesh is within 0.01%). */
export function outlineVolume(outline: ProfilePoint[]): number {
  let v = 0;
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i], b = outline[(i + 1) % outline.length];
    v += (a.r * a.r + a.r * b.r + b.r * b.r) * (b.y - a.y);
  }
  return Math.abs((Math.PI / 3) * v);
}

/** Thinnest wall along the surface normal (hollow mode): each inner wall point's distance to
 *  the outer wall. Points near the floor and rim are skipped, where the floor and rim make it thicker. */
export function thinnestWall(profile: ProfilePoint[], shape: Shape, printer: PrinterProfile): { mm: number; atY: number } {
  const inner = innerWall(profile, shape.wallMm, printer.minOpeningMm);
  const H = shape.heightMm;
  let best = { mm: Infinity, atY: 0 };
  // a coarse pass over the outer wall keeps this fast; distances only need ~0.01 mm
  for (const p of inner) {
    if (p.y < shape.floorMm + shape.wallMm || p.y > H - shape.wallMm) continue;
    const lo = Math.max(0, p.y - shape.wallMm * 4), hi = p.y + shape.wallMm * 4;
    const near = profile.filter(q => q.y >= lo && q.y <= hi);
    const d = distanceToPolyline(p.r, p.y, near);
    if (d < best.mm) best = { mm: d, atY: p.y };
  }
  return best;
}

/** Steepest overhang, degrees from vertical: outer wall widening upward, and in hollow mode
 *  the inner wall narrowing upward (the inside "ceiling"). */
export function steepestOverhang(profile: ProfilePoint[], shape: Shape, printer: PrinterProfile): { deg: number; atY: number } {
  let best = { deg: 0, atY: 0 };
  const scan = (pts: ProfilePoint[], sign: 1 | -1) => {
    for (let i = 1; i < pts.length; i++) {
      const dr = (pts[i].r - pts[i - 1].r) * sign, dy = pts[i].y - pts[i - 1].y;
      if (dr <= 0 || dy <= 0) continue;
      const deg = (Math.atan2(dr, dy) * 180) / Math.PI;
      if (deg > best.deg) best = { deg, atY: pts[i].y };
    }
  };
  scan(profile, 1);
  if (shape.mode === 'hollow') {
    const inner = innerWall(profile, shape.wallMm, printer.minOpeningMm).filter(p => p.y >= shape.floorMm);
    scan(inner, -1);
  }
  return best;
}

/** Overhang of a surface from its unit outward normal's vertical part `ny`: degrees from
 *  vertical that it leans out over empty space. 0 for walls that are vertical or lean back.
 *  Matches steepestOverhang, so the preview tint and the export check agree. */
export function overhangOfNormal(ny: number): number {
  return ny < 0 ? (Math.asin(Math.min(1, -ny)) * 180) / Math.PI : 0;
}

/** The export check allows this much over the printer's limit before it warns, degrees. */
export const OVERHANG_TOLERANCE_DEG = 0.5;

export type Report = { checks: Check[]; readouts: Readouts };

/** Everything except watertightness, which needs the full export mesh (see watertightCheck). */
export function runChecks(shape: Shape, printer: PrinterProfile, watertight: Check = pendingWatertight()): Report {
  const profile = exportProfile(shape, printer);
  const maxR = Math.max(...profile.map(p => p.r));
  const baseR = profile[0].r;
  const checks: Check[] = [watertight];

  if (shape.mode === 'hollow') {
    const t = thinnestWall(profile, shape, printer);
    const ok = t.mm >= printer.minWallMm - 0.02 && shape.wallMm >= printer.minWallMm;
    checks.push({
      id: 'wall', label: 'Wall thickness', status: ok ? 'pass' : 'warn',
      detail: ok
        ? `${fmt(t.mm, 2)} mm at the thinnest (min ${fmt(printer.minWallMm)})`
        : `${fmt(Math.min(t.mm, shape.wallMm), 2)} mm at ${fmt(t.atY, 0)} mm up, below the ${fmt(printer.minWallMm)} mm minimum`,
    });
  } else {
    checks.push({ id: 'wall', label: 'Wall thickness', status: 'pass', detail: 'Solid: the slicer sets the wall (vase mode)' });
  }

  if (printer.overhangDeg !== null) {
    const o = steepestOverhang(profile, shape, printer);
    const ok = o.deg <= printer.overhangDeg + OVERHANG_TOLERANCE_DEG;
    checks.push({
      id: 'overhang', label: 'Overhangs', status: ok ? 'pass' : 'warn',
      detail: ok ? `Steepest ${fmt(o.deg, 0)}° (limit ${printer.overhangDeg}°)` : `${fmt(o.deg, 0)}° at ${fmt(o.atY, 0)} mm up, over the ${printer.overhangDeg}° limit`,
    });
  }

  const w = 2 * maxR, b = printer.build;
  const fits = w <= Math.min(b.x, b.y) + 1e-6 && shape.heightMm <= b.z + 1e-6;
  checks.push({
    id: 'fits', label: 'Fits the printer', status: fits ? 'pass' : 'warn',
    detail: `${fmt(w, 0)} × ${fmt(w, 0)} × ${fmt(shape.heightMm, 0)} mm in ${b.x} × ${b.y} × ${b.z}`,
  });

  const baseOk = 2 * baseR >= MIN_BASE_MM && baseR >= MIN_BASE_FRACTION * maxR;
  checks.push({
    id: 'base', label: 'Flat base', status: baseOk ? 'pass' : 'warn',
    detail: baseOk ? `${fmt(2 * baseR, 0)} mm across, on the bed` : `Narrow base (${fmt(2 * baseR, 0)} mm): may tip or come loose`,
  });

  const volumeCm3 = outlineVolume(exportOutline(shape, printer)) / 1000;
  return {
    checks,
    readouts: {
      heightMm: shape.heightMm,
      maxWidthMm: w,
      wallMm: shape.mode === 'hollow' ? shape.wallMm : null,
      volumeCm3,
      grams: volumeCm3 * printer.density,
      materialLabel: printer.materialLabel,
    },
  };
}

export function pendingWatertight(): Check {
  return { id: 'watertight', label: 'Watertight', status: 'pending', detail: 'Checking…' };
}

export function watertightCheck(mesh: Mesh): Check {
  const w = checkWatertight(mesh.indices, mesh.positions.length / 3);
  return w.ok
    ? { id: 'watertight', label: 'Watertight', status: 'pass', detail: `${(mesh.indices.length / 3).toLocaleString('en-US')} triangles, closed` }
    : { id: 'watertight', label: 'Watertight', status: 'fail', detail: `${w.badEdges} open edges. This is a bug, please report it` };
}
