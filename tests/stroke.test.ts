import { describe, expect, it } from 'vitest';
import {
  MIN_STROKE_FRACTION, PRESETS, PRINTERS, ROWS, bounds, buildExportMesh, checkWatertight, presetShape, radiusAt, shapeLimits,
  signedVolume, strokeToProfile, type Shape, type StrokePoint,
} from '../src/geometry';

const printer = PRINTERS.filament;
const lump = presetShape('lump', { wallMm: printer.wallMm, floorMm: printer.floorMm, mode: 'hollow' });
const limits = shapeLimits(lump, printer);
const opts = { rows: ROWS, currentHeightMm: lump.heightMm, limits };

/** The vase preset's silhouette as a hand would sketch it: `n` points, with a little wobble. */
function vaseStroke(n: number, { side = 1, topDown = false, wobble = 0 } = {}): StrokePoint[] {
  const { heightMm, radius } = PRESETS.vase;
  const pts = Array.from({ length: n }, (_, i) => {
    const u = i / (n - 1);
    return { x: side * (radius(u) + wobble * Math.sin(i * 12.9898)), y: u * heightMm };
  });
  return topDown ? pts.reverse() : pts;
}

function maxError(profile: { heightMm: number; radii: number[] }): number {
  const { heightMm, radius } = PRESETS.vase;
  let worst = 0;
  for (let i = 0; i < profile.radii.length; i++) {
    const u = ((i / (profile.radii.length - 1)) * profile.heightMm) / heightMm;
    worst = Math.max(worst, Math.abs(profile.radii[i] - radius(u)));
  }
  return worst;
}

describe('spin drawing: stroke to profile (SPEC.md 4.5)', () => {
  it('a sketched vase silhouette gives a recognizable vase', () => {
    const p = strokeToProfile(vaseStroke(120, { wobble: 0.8 }), opts)!;
    expect(p.heightMm).toBeCloseTo(PRESETS.vase.heightMm, 6);
    expect(p.radii).toHaveLength(ROWS);
    expect(maxError(p)).toBeLessThan(2.5);
    // belly wider than the base and the neck, lip flares again
    const at = (u: number) => p.radii[Math.round(u * (ROWS - 1))];
    expect(at(0.33)).toBeGreaterThan(at(0) + 10);
    expect(at(0.33)).toBeGreaterThan(at(0.8) + 15);
    expect(at(1)).toBeGreaterThan(at(0.8));
  });

  it('gives the same shape drawn on either side of the axis, upward or downward', () => {
    const a = strokeToProfile(vaseStroke(120), opts)!;
    const b = strokeToProfile(vaseStroke(120, { side: -1, topDown: true }), opts)!;
    expect(b.heightMm).toBe(a.heightMm);
    b.radii.forEach((r, i) => expect(r).toBeCloseTo(a.radii[i], 6));
  });

  it('fills the gaps of a fast, sparse stroke', () => {
    const p = strokeToProfile(vaseStroke(9), opts)!;
    expect(p.radii.every(Number.isFinite)).toBe(true);
    expect(maxError(p)).toBeLessThan(6);
  });

  it('ignores strokes shorter than 30% of the height', () => {
    const short = [{ x: 30, y: 10 }, { x: 32, y: 10 + lump.heightMm * (MIN_STROKE_FRACTION - 0.02) }];
    expect(strokeToProfile(short, opts)).toBeNull();
    expect(strokeToProfile([{ x: 30, y: 10 }], opts)).toBeNull();
    expect(strokeToProfile([], opts)).toBeNull();
    const sideways = [{ x: 10, y: 40 }, { x: 80, y: 42 }];
    expect(strokeToProfile(sideways, opts)).toBeNull();
  });

  it('continues straight down to the base below where the stroke ends', () => {
    const p = strokeToProfile([{ x: 30, y: 40 }, { x: 40, y: 120 }], opts)!;
    expect(p.heightMm).toBe(120);
    const shape = { heightMm: p.heightMm, radii: p.radii };
    expect(radiusAt(shape, 0)).toBeCloseTo(radiusAt(shape, 30), 0);
    expect(radiusAt(shape, 0)).toBeCloseTo(30, 0);
    expect(radiusAt(shape, 120)).toBeCloseTo(40, 0);
  });

  it('keeps the result inside the printer limits', () => {
    const wild = [{ x: 0.2, y: -30 }, { x: 400, y: 100 }, { x: 1, y: 900 }];
    const p = strokeToProfile(wild, opts)!;
    expect(p.heightMm).toBe(limits.maxH);
    for (const r of p.radii) {
      expect(r).toBeGreaterThanOrEqual(limits.minR);
      expect(r).toBeLessThanOrEqual(limits.maxR);
    }
  });

  it('a drawn shape exports watertight in both modes on both printers', () => {
    for (const pr of [PRINTERS.filament, PRINTERS.resin]) {
      for (const mode of ['hollow', 'solid'] as const) {
        const base: Shape = presetShape('lump', { wallMm: pr.wallMm, floorMm: pr.floorMm, mode });
        const lim = shapeLimits(base, pr);
        const p = strokeToProfile(vaseStroke(60, { wobble: 1.5 }), { rows: ROWS, currentHeightMm: base.heightMm, limits: lim })!;
        const shape: Shape = { ...base, ...p };
        const mesh = buildExportMesh(shape, pr, 48);
        expect(checkWatertight(mesh.indices, mesh.positions.length / 3).badEdges).toBe(0);
        expect(signedVolume(mesh)).toBeGreaterThan(0);
        const b = bounds(mesh.positions);
        expect(b.min[1]).toBe(0);
        expect(b.max[1]).toBeCloseTo(shape.heightMm, 9);
      }
    }
  });
});
