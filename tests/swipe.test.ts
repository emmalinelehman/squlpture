import { describe, expect, it } from 'vitest';
import { RPM, newSpin, rpmOf, stepSpin, type Spin } from '../src/gestures/spin';
import { PalmMotion, SWIPE_GAIN, SWIPE_MIN, swipeSpin } from '../src/gestures/swipe';

const DT = 1 / 60;
function push(s: Spin, vx: number, seconds: number): Spin {
  for (let i = 0, n = Math.round(seconds / DT); i < n; i++) s = stepSpin(swipeSpin(s, vx, DT), DT);
  return s;
}
function coast(s: Spin, seconds: number, braking = false): Spin {
  for (let i = 0, n = Math.round(seconds / DT); i < n; i++) s = stepSpin(s, DT, braking);
  return s;
}

describe('palm velocity', () => {
  it('measures sideways speed in view widths per second', () => {
    const m = new PalmMotion();
    let v = 0;
    for (let i = 0; i < 12; i++) v = m.update(0.2 + i * 0.03, i * 33.3); // 0.9 widths/s
    expect(v).toBeCloseTo(0.9, 1);
  });

  it('starts from zero after a reset or a long gap', () => {
    const m = new PalmMotion();
    m.update(0.1, 0);
    m.update(0.3, 33);
    expect(m.vx).toBeGreaterThan(0);
    expect(m.update(0.9, 1000)).toBe(0);
    m.update(0.95, 1033);
    m.reset();
    expect(m.update(0.1, 1066)).toBe(0);
  });
});

describe('swipe to spin', () => {
  it('a swipe to the right spins the wheel forward, then it coasts and stops', () => {
    let s = push(newSpin(0), 1.25, 0.4);
    expect(s.motor).toBeNull();
    expect(rpmOf(s)).toBeGreaterThan(35);
    expect(rpmOf(s)).toBeLessThanOrEqual((1.25 * SWIPE_GAIN) / RPM + 1e-9);
    const later = coast(s, 1);
    expect(rpmOf(later)).toBeLessThan(rpmOf(s));
    expect(rpmOf(later)).toBeGreaterThan(10); // momentum
    s = coast(s, 20);
    expect(s.velocity).toBe(0);
  });

  it('a swipe to the left spins it backward', () => {
    expect(rpmOf(push(newSpin(0), -1.25, 0.4))).toBeLessThan(-35);
  });

  it('ignores slow hand movement', () => {
    const s = newSpin(20);
    expect(swipeSpin(s, SWIPE_MIN * 0.9, DT)).toBe(s);
    expect(swipeSpin(s, -SWIPE_MIN * 0.9, DT)).toBe(s);
  });

  it('never slows a wheel that already turns faster the same way', () => {
    const s = newSpin(60);
    expect(swipeSpin(s, 0.6, DT)).toBe(s); // 0.6 widths/s is about 23 rpm
  });

  it('an opposite swipe slows the wheel and then reverses it', () => {
    const s = push(newSpin(40), -1, 0.05);
    expect(rpmOf(s)).toBeLessThan(40);
    expect(rpmOf(push(newSpin(40), -1, 0.5))).toBeLessThan(0);
  });

  it('stays within the speed range', () => {
    expect(Math.abs(rpmOf(push(newSpin(0), 50, 1)))).toBeLessThanOrEqual(90 + 1e-6);
  });

  it('a fist brakes the wheel to a stop', () => {
    const s = coast(push(newSpin(0), 1.5, 0.4), 1, true);
    expect(s.velocity).toBe(0);
  });
});
