import { describe, expect, it } from 'vitest';
import { PRINTERS, shapeLimits, type Shape } from '../src/geometry';
import { easeAmount, easeHeight, falloff, falloffRows, press, pull, smooth } from '../src/geometry/sculpt';
import { applyTool, toolForDrag } from '../src/app/tools';

const N = 200;
const flat = (r = 30) => new Array<number>(N).fill(r);
const shape = (radii = flat()): Shape => ({ heightMm: 100, radii, wallMm: 2, floorMm: 2.5, mode: 'hollow' });
const limits = shapeLimits({ mode: 'hollow', wallMm: 2 }, PRINTERS.filament);

describe('falloff', () => {
  it('is a gaussian about 6% of the height wide', () => {
    expect(falloffRows(N)).toBeCloseTo(0.06 * 199);
    const w = falloff(N, 100, 12);
    expect(w[100]).toBe(1);
    expect(w[112]).toBeCloseTo(Math.exp(-0.5));
    expect(w[88]).toBeCloseTo(w[112]);
    expect(w[150]).toBe(0);
  });
});

describe('press', () => {
  it('moves the wall in toward the fingertip, most at the center row', () => {
    const out = press(flat(), 100, 20, 0.5);
    expect(out[100]).toBeCloseTo(25);
    expect(out[90]).toBeGreaterThan(out[100]);
    expect(out[90]).toBeCloseTo(30 - 5 * Math.exp(-0.5 * (10 / falloffRows(N)) ** 2));
    expect(out[90]).toBeLessThan(30);
    expect(out[0]).toBe(30);
  });

  it('never pushes outward, and does nothing when the fingertip is outside the wall', () => {
    const radii = flat();
    radii[100] = 15;
    expect(press(radii, 100, 20, 1)).toEqual(radii);
    const out = press(flat(), 100, 20, 0.7);
    for (let i = 0; i < N; i++) expect(out[i]).toBeLessThanOrEqual(30);
  });

  it('leaves a smooth gaussian dent, with no ledges, when held in place', () => {
    let r = flat(40);
    for (let k = 0; k < 2000; k++) r = press(r, 100, 15, 0.2);
    expect(r[100]).toBeCloseTo(15, 6);
    const w = falloff(N, 100, falloffRows(N));
    for (let i = 0; i < N; i++) expect(r[i]).toBeCloseTo(40 - 25 * w[i], 6);
    // narrows monotonically toward the fingertip from both sides
    for (let i = 0; i < 100; i++) expect(r[i + 1]).toBeLessThanOrEqual(r[i]);
    for (let i = 100; i < N - 1; i++) expect(r[i + 1]).toBeGreaterThanOrEqual(r[i]);
  });

  it('eases rather than snapping', () => {
    let r = flat();
    const steps: number[] = [];
    for (let k = 0; k < 4; k++) { r = press(r, 100, 20, 0.3); steps.push(r[100]); }
    expect(steps[0]).toBeGreaterThan(20);
    expect(steps[3]).toBeLessThan(steps[0]);
    expect(steps[3]).toBeGreaterThan(20);
  });
});

describe('pull', () => {
  it('moves the wall out or in to follow the target', () => {
    expect(pull(flat(), 100, 40, 1)[100]).toBeCloseTo(40);
    expect(pull(flat(), 100, 22, 1)[100]).toBeCloseTo(22);
  });

  it('carries nearby detail along instead of flattening it', () => {
    const radii = flat().map((r, i) => r + (i === 104 ? 2 : 0));
    const out = pull(radii, 100, 40, 1);
    const w = falloff(N, 100, falloffRows(N));
    // every row moves by the same displacement times its falloff weight, bump included
    for (const i of [90, 103, 104, 110]) expect(out[i] - radii[i]).toBeCloseTo(10 * w[i], 9);
    expect(out[104]).toBeGreaterThan(out[103]);
  });
});

describe('smooth', () => {
  it('reduces a bump near the row and leaves far rows alone', () => {
    const radii = flat();
    radii[100] = 40;
    const out = smooth(radii, 100, 1);
    expect(out[100]).toBeLessThan(40);
    expect(out[100]).toBeGreaterThan(30);
    expect(out[10]).toBe(30);
  });

  it('keeps a straight profile straight', () => {
    const radii = Array.from({ length: N }, (_, i) => 20 + i * 0.05);
    const out = smooth(radii, 100, 1);
    for (let i = 20; i < 180; i++) expect(out[i]).toBeCloseTo(radii[i], 9);
  });
});

describe('height', () => {
  it('eases toward the target within limits', () => {
    expect(easeHeight(100, 140, 0.5, 20, 250)).toBe(120);
    expect(easeHeight(100, 900, 1, 20, 250)).toBe(250);
    expect(easeHeight(100, 0, 1, 20, 250)).toBe(20);
  });
});

describe('tools', () => {
  it('do nothing while the wheel is stopped', () => {
    const s = shape();
    for (const t of ['press', 'pull', 'smooth', 'height'] as const) {
      expect(applyTool(s, t, { x: 10, y: 50 }, 1 / 60, 0, limits)).toBe(s);
    }
    expect(easeAmount(5, 1 / 60, 0)).toBe(0);
  });

  it('shape faster when spinning faster', () => {
    const slow = applyTool(shape(), 'press', { x: 20, y: 50 }, 1 / 60, 0.3, limits);
    const fast = applyTool(shape(), 'press', { x: 20, y: 50 }, 1 / 60, 1, limits);
    expect(fast.radii[100]).toBeLessThan(slow.radii[100]);
    expect(slow.radii[100]).toBeLessThan(30);
  });

  it('press only acts where the pointer is inside the outline, on either side of the axis', () => {
    const s = shape();
    expect(applyTool(s, 'press', { x: 35, y: 50 }, 1 / 60, 1, limits)).toBe(s);
    expect(applyTool(s, 'press', { x: 10, y: 120 }, 1 / 60, 1, limits)).toBe(s);
    const left = applyTool(s, 'press', { x: -20, y: 50 }, 1 / 60, 1, limits);
    const right = applyTool(s, 'press', { x: 20, y: 50 }, 1 / 60, 1, limits);
    expect(left.radii).toEqual(right.radii);
  });

  it('keep radii within the limits', () => {
    let s = shape();
    for (let k = 0; k < 600; k++) s = applyTool(s, 'press', { x: 0, y: 50 }, 1 / 60, 1, limits);
    expect(Math.min(...s.radii)).toBeCloseTo(limits.minR, 6);
    for (let k = 0; k < 600; k++) s = applyTool(s, 'pull', { x: 900, y: 50 }, 1 / 60, 1, limits);
    expect(Math.max(...s.radii)).toBeLessThanOrEqual(limits.maxR);
  });

  it('height follows the pointer', () => {
    let s = shape();
    for (let k = 0; k < 300; k++) s = applyTool(s, 'height', { x: 0, y: 130 }, 1 / 60, 1, limits);
    expect(s.heightMm).toBeCloseTo(130, 1);
  });

  it('pick the drag tool from modifiers and the rim (SPEC.md 4.6)', () => {
    const s = shape();
    const none = { shift: false, alt: false };
    expect(toolForDrag('press', { x: 10, y: 50 }, s, none)).toBe('press');
    expect(toolForDrag('press', { x: 10, y: 50 }, s, { shift: true, alt: false })).toBe('pull');
    expect(toolForDrag('press', { x: 10, y: 50 }, s, { shift: false, alt: true })).toBe('smooth');
    expect(toolForDrag('press', { x: 10, y: 99 }, s, none)).toBe('height');
    expect(toolForDrag('smooth', { x: 10, y: 140 }, s, none)).toBe('height');
  });
});
