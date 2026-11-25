import { describe, expect, it } from 'vitest';
import { PRINTERS, shapeLimits, touchShape, type Contact, type Shape, type TouchMemory, type TouchParams } from '../src/geometry';
import { easeAmount, easeHeight, falloff, falloffRows, press, pull, smooth } from '../src/geometry/sculpt';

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

describe('touch shaping obeys the shaping rules (SPEC.md 4.4)', () => {
  const P: TouchParams = { strength: 10, contactMm: 6, falloffMm: 9, volume: 0, autoSmooth: 0, grabReachMm: 15 };
  const DT = 1 / 60;
  /** Run one contact through a path of positions, one frame each. */
  function run(s: Shape, kind: Contact['kind'], path: [number, number][], spinRate = 1): Shape {
    const memory: TouchMemory = new Map();
    path.forEach(([x, y], k) => {
      s = touchShape(s, [{ id: 'a', group: 'a', kind, x, y }], memory, { dt: DT, nowMs: k * DT * 1000, spinRate, params: P, limits }).shape;
    });
    return s;
  }
  const hold = (p: [number, number], frames: number) => Array.from({ length: frames }, () => p);
  /** a fingertip that comes in from outside the wall, then holds at x */
  const pushIn = (x: number, y: number, frames: number): [number, number][] => [[x + 60, y], ...hold([x, y], frames)];

  it('does nothing while the wheel is stopped', () => {
    const s = shape();
    expect(run(s, 'tip', pushIn(15, 50, 30), 0)).toBe(s);
    expect(run(s, 'pinch', [[30, 50], ...hold([45, 50], 30)], 0)).toBe(s);
    expect(run(s, 'palm', [[0, 130], ...hold([0, 70], 30)], 0)).toBe(s);
    expect(easeAmount(5, DT, 0)).toBe(0);
  });

  it('shapes faster when spinning faster', () => {
    const slow = run(shape(), 'tip', pushIn(15, 50, 5), 0.3);
    const fast = run(shape(), 'tip', pushIn(15, 50, 5), 1);
    expect(fast.radii[100]).toBeLessThan(slow.radii[100]);
    expect(slow.radii[100]).toBeLessThan(30);
  });

  it('keeps radii within the limits', () => {
    const squeezed = run(shape(), 'tip', pushIn(0, 50, 600));
    expect(Math.min(...squeezed.radii)).toBeCloseTo(limits.minR, 6);
    const pulled = run(shape(), 'pinch', [[30, 50], ...hold([900, 50], 600)]);
    expect(Math.max(...pulled.radii)).toBeLessThanOrEqual(limits.maxR);
    expect(Math.max(...pulled.radii)).toBeGreaterThan(30);
  });

  it('height follows a pinch at the rim', () => {
    const s = run(shape(), 'pinch', [[30, 100], ...hold([30, 130], 300)]);
    expect(s.heightMm).toBeCloseTo(130, 1);
  });
});
