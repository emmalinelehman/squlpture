import { describe, expect, it } from 'vitest';
import {
  PRESETS, PRINTERS, ROWS, checkWatertight, clampShape, presetShape, profileOf, radiusAt, resampleSpline, revolve,
  rowY, shapeLimits, shapeOutline, signedVolume, type PresetId, type Shape,
} from '../src/geometry';

const filament = PRINTERS.filament, resin = PRINTERS.resin;
const hollowRest = { wallMm: 2, floorMm: 2.5, mode: 'hollow' as const };

describe('shape model', () => {
  const shape: Shape = { heightMm: 100, radii: [10, 20, 30, 40, 50], ...hollowRest };

  it('spaces rows evenly from base to rim', () => {
    expect(rowY(shape, 0)).toBe(0);
    expect(rowY(shape, 2)).toBe(50);
    expect(rowY(shape, 4)).toBe(100);
    expect(profileOf(shape).map(p => p.y)).toEqual([0, 25, 50, 75, 100]);
  });

  it('interpolates radius by height, clamped at the ends', () => {
    expect(radiusAt(shape, 12.5)).toBeCloseTo(15);
    expect(radiusAt(shape, -5)).toBe(10);
    expect(radiusAt(shape, 500)).toBe(50);
  });
});

describe('limits (SPEC.md 4.4)', () => {
  it('hollow: min radius is minOpening / 2 + wall; max is half the smaller bed side', () => {
    expect(shapeLimits({ mode: 'hollow', wallMm: 2 }, filament)).toMatchObject({ minR: 6, maxR: 125, minH: 20, maxH: 250 });
    expect(shapeLimits({ mode: 'hollow', wallMm: 1.6 }, resin)).toMatchObject({ minR: 5.6, maxR: 34, maxH: 150 });
  });

  it('clamps radii and height', () => {
    const s = clampShape({ heightMm: 400, radii: [1, 50, 200], ...hollowRest }, shapeLimits(hollowRest, resin));
    expect(s.heightMm).toBe(150);
    expect(s.radii).toEqual([4 + 2, 34, 34]);
  });
});

describe('spline resample', () => {
  it('passes through every input sample', () => {
    const v = [3, 7, 4, 9, 9, 2];
    const out = resampleSpline(v, (v.length - 1) * 4 + 1);
    v.forEach((x, i) => expect(out[i * 4]).toBeCloseTo(x, 12));
  });

  it('reproduces a straight line exactly', () => {
    const out = resampleSpline([10, 12, 14, 16], 31);
    out.forEach((x, k) => expect(x).toBeCloseTo(10 + (6 * k) / 30, 10));
  });

  it('keeps the end values', () => {
    const out = resampleSpline([5, 30, 1, 22], 17);
    expect(out[0]).toBe(5);
    expect(out[16]).toBe(22);
  });
});

describe.each(Object.keys(PRESETS) as PresetId[])('preset %s', id => {
  it.each([
    ['filament', filament],
    ['resin', resin],
  ] as const)('is valid, in limits and watertight on %s', (_, printer) => {
    for (const mode of ['hollow', 'solid'] as const) {
      const raw = presetShape(id, { wallMm: printer.wallMm, floorMm: printer.floorMm, mode });
      const limits = shapeLimits(raw, printer);
      const s = clampShape(raw, limits);
      expect(s.radii).toHaveLength(ROWS);
      expect(s.heightMm).toBeLessThanOrEqual(limits.maxH);
      for (const r of s.radii) {
        expect(r).toBeGreaterThanOrEqual(limits.minR);
        expect(r).toBeLessThanOrEqual(limits.maxR);
      }
      const mesh = revolve(shapeOutline(s, printer.minOpeningMm), 48);
      expect(checkWatertight(mesh.indices, mesh.positions.length / 3).ok).toBe(true);
      expect(signedVolume(mesh)).toBeGreaterThan(0);
    }
  });

  it('fits the filament printer without clamping', () => {
    const raw = presetShape(id, { wallMm: filament.wallMm, floorMm: filament.floorMm, mode: 'hollow' });
    expect(clampShape(raw, shapeLimits(raw, filament))).toEqual(raw);
  });
});
