// The shape model (SPEC.md section 3): the single source of truth that the renderer,
// the exporter, the tests and save files all read. Pure TS, no Three.js.

import { closedOutline, type ProfilePoint } from './outline';
import { MIN_HEIGHT_MM, MIN_SOLID_RADIUS_MM, type PrinterProfile } from './printers';

export type Mode = 'hollow' | 'solid';

export type Shape = {
  /** 20..printer max, default 100 */
  heightMm: number;
  /** outer radius in mm at evenly spaced heights, base to rim */
  radii: number[];
  wallMm: number;
  floorMm: number;
  mode: Mode;
};

export const ROWS = 200;

export type ShapeLimits = { minR: number; maxR: number; minH: number; maxH: number };

/** Radius clamp (SPEC.md 4.4): min = minOpening / 2 + wall in hollow mode,
 *  max = half the printer bed's smaller side. Height: 20 mm to the build height. */
export function shapeLimits(shape: Pick<Shape, 'mode' | 'wallMm'>, printer: PrinterProfile): ShapeLimits {
  const minR = shape.mode === 'hollow' ? printer.minOpeningMm / 2 + shape.wallMm : MIN_SOLID_RADIUS_MM;
  const maxR = Math.min(printer.build.x, printer.build.y) / 2;
  return { minR, maxR, minH: MIN_HEIGHT_MM, maxH: printer.build.z };
}

export function clampRadii(radii: number[], { minR, maxR }: ShapeLimits): number[] {
  return radii.map(r => Math.min(maxR, Math.max(minR, r)));
}

export function clampShape(shape: Shape, limits: ShapeLimits): Shape {
  return {
    ...shape,
    heightMm: Math.min(limits.maxH, Math.max(limits.minH, shape.heightMm)),
    radii: clampRadii(shape.radii, limits),
  };
}

export function cloneShape(shape: Shape): Shape {
  return { ...shape, radii: shape.radii.slice() };
}

export function shapesEqual(a: Shape, b: Shape): boolean {
  return a.heightMm === b.heightMm && a.wallMm === b.wallMm && a.floorMm === b.floorMm && a.mode === b.mode
    && a.radii.length === b.radii.length && a.radii.every((r, i) => r === b.radii[i]);
}

/** Height in mm of row i. */
export function rowY(shape: Pick<Shape, 'heightMm' | 'radii'>, i: number): number {
  return (i / (shape.radii.length - 1)) * shape.heightMm;
}

/** Fractional row index at height y (unclamped). */
export function rowAt(shape: Pick<Shape, 'heightMm' | 'radii'>, y: number): number {
  return (y / shape.heightMm) * (shape.radii.length - 1);
}

/** Outer radius at height y, linear between rows, clamped to the ends. */
export function radiusAt(shape: Pick<Shape, 'heightMm' | 'radii'>, y: number): number {
  const n = shape.radii.length;
  const u = Math.min(n - 1, Math.max(0, rowAt(shape, y)));
  const i = Math.min(n - 2, Math.floor(u)), f = u - i;
  return shape.radii[i] * (1 - f) + shape.radii[i + 1] * f;
}

/** Outer-wall profile straight from the rows (for the display mesh). */
export function profileOf(shape: Pick<Shape, 'heightMm' | 'radii'>): ProfilePoint[] {
  return shape.radii.map((r, i) => ({ r, y: rowY(shape, i) }));
}

/** Closed cross-section for the shape (outer wall, rim, inner wall, floor in hollow mode). */
export function shapeOutline(shape: Shape, minOpeningMm: number, profile: ProfilePoint[] = profileOf(shape)): ProfilePoint[] {
  return closedOutline(profile, { mode: shape.mode, wall: shape.wallMm, floor: shape.floorMm, minOpening: minOpeningMm });
}

/** Uniform Catmull-Rom resample of evenly spaced samples. Passes through every input
 *  sample, so the base and rim radii are kept exactly. Ends use mirrored ghost points. */
export function resampleSpline(values: number[], count: number): number[] {
  const n = values.length;
  if (n < 2 || count < 2) throw new Error('need at least 2 samples in and out');
  const at = (i: number) => (i < 0 ? 2 * values[0] - values[1] : i >= n ? 2 * values[n - 1] - values[n - 2] : values[i]);
  const out: number[] = new Array(count);
  for (let k = 0; k < count; k++) {
    const u = (k / (count - 1)) * (n - 1);
    const i = Math.min(n - 2, Math.floor(u)), t = u - i;
    const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
    const t2 = t * t, t3 = t2 * t;
    out[k] = 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
  }
  out[0] = values[0];
  out[count - 1] = values[n - 1];
  return out;
}

/** A shape from a radius function of u in [0, 1] (base to rim). */
export function shapeFromFunction(
  heightMm: number,
  radius: (u: number) => number,
  rest: Pick<Shape, 'wallMm' | 'floorMm' | 'mode'>,
  rows = ROWS,
): Shape {
  return { heightMm, radii: Array.from({ length: rows }, (_, i) => radius(i / (rows - 1))), ...rest };
}
