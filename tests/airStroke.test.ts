// Draw mode: air strokes recorded in the spinning frame, their solids, which ones print, snapping.
import { describe, expect, it } from 'vitest';
import {
  PRINTERS, axisToClay, buildStroke, checkStrokes, clayFromShape, polylineLength, presetShape, previewStatus, snapStroke, strokeFrames, strokeSdf,
  touchesClay, type StrokeKind,
} from '../src/geometry';

const printer = PRINTERS.filament; // min wall 1.2 mm
const lump = clayFromShape(presetShape('lump', { wallMm: 4, floorMm: 4, mode: 'solid' }), printer.minOpeningMm);
// the lump is about 35 mm in radius at mid height, 70 mm tall

/** The pen held at (x, y) on the camera plane while the form turns `turns` times. */
function heldWhileSpinning(x: number, y: number, turns: number, steps = 400): number[] {
  const raw: number[] = [];
  for (let k = 0; k <= steps; k++) raw.push(...axisToClay(x, y, (k / steps) * turns * 2 * Math.PI));
  return raw;
}
/** A straight pen path in the clay frame. */
function line(a: [number, number, number], b: [number, number, number], steps = 60): number[] {
  const raw: number[] = [];
  for (let k = 0; k <= steps; k++) for (let c = 0; c < 3; c++) raw.push(a[c] + ((b[c] - a[c]) * k) / steps);
  return raw;
}
const stroke = (raw: number[], kind: StrokeKind = 'line', t = 4, w = 12) => buildStroke(raw, kind, t, w, 3)!;

describe('recording in the spinning frame', () => {
  it('a pen held still beside a spinning form draws a ring around it', () => {
    const s = stroke(heldWhileSpinning(50, 40, 1));
    const P = s.points;
    for (let i = 0; i < P.length; i += 3) {
      expect(Math.hypot(P[i], P[i + 2])).toBeCloseTo(50, 0);
      expect(P[i + 1]).toBeCloseTo(40, 5);
    }
    expect(polylineLength(P)).toBeCloseTo(2 * Math.PI * 50, -1);
  });

  it('with the wheel stopped the stroke stays on the plane facing the camera', () => {
    const raw: number[] = [];
    for (let k = 0; k <= 50; k++) raw.push(...axisToClay(40 + k, 30 + k * 0.5, 0));
    const P = stroke(raw).points;
    for (let i = 2; i < P.length; i += 3) expect(Math.abs(P[i])).toBeLessThan(1e-9);
  });

  it('points come out about 1 mm apart, smoothed, with tiny slips dropped', () => {
    const jitter: number[] = [];
    for (let k = 0; k <= 100; k++) jitter.push(40 + k * 0.5, 30 + (k % 2 ? 0.8 : -0.8), 0);
    const s = stroke(jitter);
    const P = s.points;
    for (let i = 3; i < P.length; i += 3) expect(Math.hypot(P[i] - P[i - 3], P[i + 1] - P[i - 2], P[i + 2] - P[i - 1])).toBeLessThan(1.3);
    const mid = Math.floor(P.length / 6) * 3;
    expect(Math.abs(P[mid + 1] - 30)).toBeLessThan(0.3);
    expect(buildStroke([40, 30, 0, 41, 30, 0], 'line', 4, 4, 3)).toBeNull();
  });
});

describe('the solid of a stroke', () => {
  it('a line is a round tube of its thickness', () => {
    const s = stroke(line([0, 100, 0], [60, 100, 0]), 'line', 4);
    expect(strokeSdf(s, 30, 100, 0)).toBeCloseTo(-2, 5);
    expect(strokeSdf(s, 30, 103, 0)).toBeCloseTo(1, 5);
    expect(strokeSdf(s, 30, 100, 3)).toBeCloseTo(1, 5);
  });

  it('a ring ribbon drawn while spinning is a band: wide up and down, thin in and out', () => {
    const s = stroke(heldWhileSpinning(50, 40, 1), 'ribbon', 2, 12);
    const f = strokeFrames(s.points);
    const i = Math.floor(s.points.length / 6) * 3;
    expect(Math.abs(f.b[i + 1])).toBeCloseTo(1, 3); // width runs vertically
    // a point 5 mm above the centerline is inside (half width 6), 2 mm outward is outside (half thickness 1)
    const x = s.points[i], z = s.points[i + 2], r = Math.hypot(x, z);
    expect(strokeSdf(s, x, 45, z)).toBeLessThan(0);
    expect(strokeSdf(s, (x * (r + 2)) / r, 40, (z * (r + 2)) / r)).toBeGreaterThan(0.5);
  });

  it('frames stay square and unit length', () => {
    const s = stroke([...heldWhileSpinning(45, 30, 0.6), ...line([0, 30, 45], [0, 80, 0]).slice(3)], 'ribbon');
    const { t, n, b } = strokeFrames(s.points);
    for (let i = 0; i < t.length; i += 3) {
      const dot = t[i] * n[i] + t[i + 1] * n[i + 1] + t[i + 2] * n[i + 2];
      expect(Math.abs(dot)).toBeLessThan(1e-6);
      expect(Math.hypot(b[i], b[i + 1], b[i + 2])).toBeCloseTo(1, 6);
    }
  });
});

describe('which strokes print', () => {
  const ring = stroke(heldWhileSpinning(36, 35, 1)); // grazes into the lump's side
  const loose = stroke(line([70, 120, 0], [90, 140, 0]));
  it('a stroke reaching into the form prints', () => {
    expect(touchesClay(lump, ring)).toBe(true);
    expect(checkStrokes(lump, [ring], printer.minWallMm)[0]).toMatchObject({ valid: true });
  });

  it('a stroke in the air prints only through another stroke that prints', () => {
    const bridge = stroke(line([30, 50, 0], [75, 125, 0])); // from inside the lump to the loose one
    const [a, b] = checkStrokes(lump, [loose, bridge], printer.minWallMm);
    expect(a.valid && b.valid).toBe(true);
    expect(checkStrokes(lump, [loose], printer.minWallMm)[0]).toMatchObject({ valid: false, problem: 'floating', reason: 'Not touching the form' });
  });

  it('strokes that only touch each other, not the form, do not print', () => {
    const other = stroke(line([80, 110, 0], [80, 150, 0]));
    const st = checkStrokes(lump, [loose, other], printer.minWallMm);
    expect(st.map(s => s.problem)).toEqual(['chain', 'chain']);
  });

  it('a stroke thinner than the printer allows does not print, and says why', () => {
    const thin = stroke(heldWhileSpinning(36, 35, 1), 'line', 0.8);
    const [s] = checkStrokes(lump, [thin], printer.minWallMm);
    expect(s).toMatchObject({ valid: false, problem: 'thin' });
    expect(s.reason).toContain('0.8 mm');
    expect(s.reason).toContain('1.2 mm');
    // a thin stroke can't carry another one either
    const onThin = stroke(line([36, 35, 0], [36, 90, 0]));
    expect(checkStrokes(lump, [thin, stroke(line([70, 35, 0], [36, 35, 0]), 'line', 0.8)], printer.minWallMm)[1].valid).toBe(false);
    expect(checkStrokes(lump, [thin, onThin], printer.minWallMm)[1].valid).toBe(true); // it reaches the form itself
  });

  it('a stroke that barely grazes the form (less than the join depth) does not count', () => {
    // centerline 2.3 mm outside the lump's widest radius: the 4 mm tube reaches 0.3 mm in
    const r = 36.4 + 2.3;
    const graze = stroke(line([r, 30, -20], [r, 30, 20]));
    expect(touchesClay(lump, graze)).toBe(false);
  });
});

describe('the preview while drawing', () => {
  it('agrees with the full check for a stroke into the form, one off a printing stroke, a loose one and a thin one', () => {
    const post = stroke(line([30, 50, 0], [30, 150, 0]));
    const cases = [stroke(heldWhileSpinning(36, 35, 1)), stroke(line([31, 130, 0], [80, 140, 0])), stroke(line([70, 120, 0], [90, 140, 0])),
      stroke(heldWhileSpinning(36, 35, 1), 'line', 0.8)];
    for (const s of cases) {
      const full = checkStrokes(lump, [post, s], printer.minWallMm)[1];
      expect(previewStatus(lump, [post], s, printer.minWallMm).valid).toBe(full.valid);
    }
  });
});

describe('snapping a loose stroke', () => {
  it('bends the nearer end onto the form and leaves the far end alone', () => {
    const s = stroke(line([50, 40, 0], [90, 90, 0]));
    expect(checkStrokes(lump, [s], printer.minWallMm)[0].valid).toBe(false);
    const snapped = snapStroke(lump, [], s)!;
    expect(checkStrokes(lump, [snapped], printer.minWallMm)[0].valid).toBe(true);
    const n = s.points.length;
    for (let c = 0; c < 3; c++) expect(snapped.points[n - 3 + c]).toBeCloseTo(s.points[n - 3 + c], 6);
    expect(Math.hypot(snapped.points[0] - 50, snapped.points[1] - 40)).toBeGreaterThan(5);
  });

  it('snaps to a stroke that prints when that is nearer than the form', () => {
    const post = stroke(line([30, 50, 0], [30, 150, 0])); // rises out of the lump's top
    const s = stroke(line([45, 130, 0], [90, 130, 0]));
    const snapped = snapStroke(lump, [post], s)!;
    const st = checkStrokes(lump, [post, snapped], printer.minWallMm);
    expect(st[1].valid).toBe(true);
    expect(snapped.points[0]).toBeLessThan(40); // pulled toward the post, not down to the lump
    expect(snapped.points[1]).toBeGreaterThan(110);
  });
});

