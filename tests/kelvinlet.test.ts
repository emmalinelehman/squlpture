// The brush that moves clay: a regularized Kelvinlet (tri-scale), cut off at its reach.
import { describe, expect, it } from 'vitest';
import { REACH, kelvinlet, kelvinletAt } from '../src/geometry/kelvinlet';

const at = (k: ReturnType<typeof kelvinlet>, r: [number, number, number], d: [number, number, number]) => {
  const out = [0, 0, 0];
  kelvinletAt(k, r[0], r[1], r[2], d[0], d[1], d[2], out);
  return out;
};
const divergence = (k: ReturnType<typeof kelvinlet>, p: [number, number, number], d: [number, number, number]) => {
  const h = 1e-4;
  let sum = 0;
  for (let a = 0; a < 3; a++) {
    const hi: [number, number, number] = [...p], lo: [number, number, number] = [...p];
    hi[a] += h; lo[a] -= h;
    sum += (at(k, hi, d)[a] - at(k, lo, d)[a]) / (2 * h);
  }
  return sum;
};

describe('the Kelvinlet brush', () => {
  it('moves the clay at its center by exactly what is asked, less further out, nothing beyond its reach', () => {
    for (const eps of [1, 4.2, 13]) {
      const k = kelvinlet(eps, 0.5);
      const c = at(k, [0, 0, 0], [0.3, -1.2, 0.5]);
      // (less the slight lift against the push that balances it: about 1.5%)
      expect(c[0]).toBeCloseTo(0.3, 1); expect(c[1] / -1.2).toBeGreaterThan(0.97); expect(c[1] / -1.2).toBeLessThanOrEqual(1);
      expect(k.reach).toBe(REACH * eps);
      let last = Infinity;
      for (const t of [0, 0.2, 0.5, 1, 1.5, 2, 2.9]) {
        const u = at(k, [t * eps, 0, 0], [1, 0, 0])[0];
        expect(u).toBeLessThanOrEqual(last + 1e-9);
        last = u;
      }
      expect(at(k, [0.5 * eps, 0, 0], [1, 0, 0])[0]).toBeGreaterThan(0.5); // a dent about half the radius wide
      expect(at(k, [eps, 0, 0], [1, 0, 0])[0]).toBeLessThan(0.3);
      expect(at(k, [REACH * eps, 0, 0], [1, 0, 0])).toEqual([0, 0, 0]);
      expect(at(k, [0, 2.2 * eps, 2.2 * eps], [1, 1, 1])).toEqual([0, 0, 0]);
    }
  });

  it('twice the push moves everything twice as far, and brushes add up', () => {
    const k = kelvinlet(5, 0.5), r: [number, number, number] = [3, -2, 1];
    const a = at(k, r, [1, 0.5, 0]), b = at(k, r, [2, 1, 0]), c = at(k, r, [0, 0, 1]), ab = at(k, r, [1, 0.5, 1]);
    for (let q = 0; q < 3; q++) { expect(b[q]).toBeCloseTo(2 * a[q], 12); expect(ab[q]).toBeCloseTo(a[q] + c[q], 12); }
  });

  it('keeps volume: clay that is pushed in flows aside (no divergence where the brush is at full strength)', () => {
    const k = kelvinlet(4.2, 0.5);
    // a flat lift is part of the brush everywhere; its divergence is tiny next to the flow's
    for (const p of [[0.5, 0.2, 0.1], [3, 1, -2], [5, -4, 2], [1, 6, 3]] as [number, number, number][]) {
      expect(Math.abs(divergence(k, p, [1, 0.3, 0]))).toBeLessThan(2e-3);
    }
    // letting the clay compress (Poisson's ratio 0), it does not
    const soft = kelvinlet(4.2, 0);
    expect(Math.abs(divergence(soft, [3, 1, -2], [1, 0.3, 0]))).toBeGreaterThan(0.01);
  });

  it('as much comes out around a dent as goes in, within the brush’s reach', () => {
    for (const eps of [2, 8.4]) {
      const k = kelvinlet(eps, 0.5);
      // through the plane square to the push, at the brush's center
      let into = 0, out = 0;
      const h = eps / 40;
      for (let y = -k.reach; y <= k.reach; y += h) for (let z = -k.reach; z <= k.reach; z += h) {
        const u = at(k, [0, y, z], [1, 0, 0])[0] * h * h;
        if (u > 0) into += u; else out -= u;
      }
      expect(into).toBeGreaterThan(0);
      expect(Math.abs(into - out) / into).toBeLessThan(0.01);
      expect(k.back).toBeGreaterThan(0.005); // the lift that makes up for the far flow that was cut off
      expect(k.back).toBeLessThan(0.03);
    }
    expect(kelvinlet(3, 0).back).toBe(0); // foam needs none
  });
});
