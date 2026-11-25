import { describe, expect, it } from 'vitest';
import { applyStroke, PRINTERS, presetShape, radiusAt, resampleStroke, shapeLimits, smoothStroke, type Shape, type StrokePoint } from '../src/geometry';
import { PEN_BRIDGE_MS, Pen } from '../src/gestures/pen';

const printer = PRINTERS.filament;
const cup: Shape = presetShape('cup', { wallMm: 2, floorMm: 2.5, mode: 'hollow' });
const limits = shapeLimits(cup, printer);
const opts = { limits, smoothMm: 0, blendMm: 12 };

/** A vase silhouette r(y) for y in [0, h], as a stroke, sampled every `step` mm. */
function silhouette(r: (y: number) => number, h: number, step = 2, side = 1): StrokePoint[] {
  const pts: StrokePoint[] = [];
  for (let y = 0; y <= h + 1e-9; y += step) pts.push({ x: side * r(y), y });
  return pts;
}
const vase = (y: number) => 30 + 15 * Math.sin((Math.PI * y) / 140);

describe('strokes (prompts/02 Step 4)', () => {
  it('a full stroke from base to rim replaces the profile and sets the height', () => {
    const p = applyStroke(cup, silhouette(vase, 140), opts)!;
    expect(p.heightMm).toBeCloseTo(140, 6);
    const s = { ...cup, ...p };
    for (const y of [10, 50, 70, 100, 130]) expect(radiusAt(s, y)).toBeCloseTo(vase(y), 0);
  });

  it('draws the same from either side of the axis, and top to bottom', () => {
    const a = applyStroke(cup, silhouette(vase, 140), opts)!;
    const left = applyStroke(cup, silhouette(vase, 140, 2, -1), opts)!;
    const down = applyStroke(cup, silhouette(vase, 140).reverse(), opts)!;
    for (let i = 0; i < a.radii.length; i++) {
      expect(left.radii[i]).toBeCloseTo(a.radii[i], 6);
      expect(down.radii[i]).toBeCloseTo(a.radii[i], 0); // sampled from the other end: within a fraction of a mm
    }
  });

  it('a stroke that doubles back keeps the outermost radius at each height', () => {
    const pts = [...silhouette(() => 30, 140), ...silhouette(() => 20, 140).reverse()];
    const p = applyStroke(cup, pts, opts)!;
    expect(Math.min(...p.radii)).toBeCloseTo(30, 6);
  });

  it('a partial stroke changes only its own height range, blended at its ends', () => {
    const H = cup.heightMm;
    const neck = silhouette(() => 18, 30).map(p => ({ x: p.x, y: p.y + 45 })); // y 45..75
    const p = applyStroke(cup, neck, opts)!;
    expect(p.heightMm).toBe(H);
    const s = { ...cup, ...p };
    expect(radiusAt(s, 20)).toBeCloseTo(radiusAt(cup, 20), 6); // below: untouched
    expect(radiusAt(s, 85)).toBeCloseTo(radiusAt(cup, 85), 6); // above: untouched
    expect(radiusAt(s, 60)).toBeCloseTo(18, 0); // middle of the stroke: the stroke
    // the ends blend: no step at the stroke's edges
    let maxStep = 0;
    for (let i = 1; i < s.radii.length; i++) maxStep = Math.max(maxStep, Math.abs(s.radii[i] - s.radii[i - 1]));
    expect(maxStep).toBeLessThan(3);
  });

  it('a stroke ending near the bottom snaps to the base', () => {
    const p = applyStroke(cup, silhouette(() => 25, 60).map(q => ({ x: q.x, y: q.y + 6 })), opts)!; // 6..66
    expect(p.radii[0]).toBeCloseTo(25, 6);
  });

  it('a stroke that goes above the rim makes the form taller', () => {
    const H = cup.heightMm;
    const p = applyStroke(cup, silhouette(() => 28, 50).map(q => ({ x: q.x, y: q.y + H - 20 })), opts)!; // H-20..H+30
    expect(p.heightMm).toBeCloseTo(H + 30, 6);
    expect(radiusAt({ ...cup, ...p }, 20)).toBeCloseTo(radiusAt(cup, 20), 3);
  });

  it('a stroke with gaps is filled with straight lines', () => {
    const pts = [{ x: 20, y: 0 }, { x: 20, y: 30 }, { x: 40, y: 90 }, { x: 40, y: 140 }];
    const p = applyStroke(cup, pts, opts)!;
    const s = { ...cup, ...p };
    expect(radiusAt(s, 60)).toBeCloseTo(30, 0);
  });

  it('smoothing takes hand jitter out of a stroke', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5);
    const jittery = silhouette(vase, 140, 1).map(p => ({ x: p.x + rnd() * 4, y: p.y + rnd() * 2 }));
    const rough = (r: number[]) => r.slice(2).reduce((m, v, i) => Math.max(m, Math.abs(r[i] - 2 * r[i + 1] + v)), 0);
    const raw = applyStroke(cup, jittery, { ...opts, smoothMm: 0 })!;
    const smooth = applyStroke(cup, jittery, { ...opts, smoothMm: 4 })!;
    expect(rough(smooth.radii)).toBeLessThan(rough(raw.radii) / 2);
  });

  it('there is no minimum length beyond a few mm', () => {
    expect(applyStroke(cup, [{ x: 20, y: 50 }, { x: 20, y: 52 }], opts)).toBeNull();
    expect(applyStroke(cup, [{ x: 20, y: 50 }, { x: 21, y: 58 }], opts)).not.toBeNull();
  });

  it('respects the limits', () => {
    const p = applyStroke(cup, silhouette(() => 0.5, 140), opts)!;
    expect(Math.min(...p.radii)).toBeGreaterThanOrEqual(limits.minR - 1e-9);
  });
});

describe('stroke helpers', () => {
  it('resamples at even spacing and keeps the ends', () => {
    const r = resampleStroke([{ x: 0, y: 0 }, { x: 0, y: 10 }]);
    expect(r).toHaveLength(11);
    expect(r[10]).toEqual({ x: 0, y: 10 });
  });

  it('smoothing keeps the endpoints', () => {
    const pts = resampleStroke([{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 20 }]);
    const s = smoothStroke(pts, 3);
    expect(s[0]).toEqual(pts[0]);
    expect(s[s.length - 1]).toEqual(pts[pts.length - 1]);
  });
});

describe('pen', () => {
  it('bridges a pinch dropout shorter than the bridge time', () => {
    const p = new Pen();
    expect(p.update(true, 0).started).toBe(true);
    expect(p.update(false, 50).down).toBe(true);
    expect(p.update(false, PEN_BRIDGE_MS - 10).down).toBe(true);
    expect(p.update(true, PEN_BRIDGE_MS).started).toBe(false);
  });

  it('ends the stroke after a longer release', () => {
    const p = new Pen();
    p.update(true, 0);
    const e = p.update(false, PEN_BRIDGE_MS + 50);
    expect(e.ended).toBe(true);
    expect(e.down).toBe(false);
  });
});
