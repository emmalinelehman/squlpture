import { describe, expect, it } from 'vitest';
import { MIN_RUN_RPM, RPM, motorRpm, newSpin, rpmOf, stepSpin, togglePause, type Spin } from '../src/gestures/spin';
import { PalmMotion, SWIPE_GAIN, SWIPE_MIN, swipeSpin } from '../src/gestures/swipe';

const DT = 1 / 60;
function push(s: Spin, vx: number, seconds: number): Spin {
  for (let i = 0, n = Math.round(seconds / DT); i < n; i++) s = stepSpin(swipeSpin(s, vx, DT), DT);
  return s;
}
function coast(s: Spin, seconds: number): Spin {
  for (let i = 0, n = Math.round(seconds / DT); i < n; i++) s = stepSpin(s, DT);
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
  it('a swipe to the right speeds the wheel up, and it keeps that speed (prompts/02 Step 2)', () => {
    const s = push(newSpin(10), 1.25, 0.4);
    expect(rpmOf(s)).toBeGreaterThan(35);
    expect(rpmOf(s)).toBeLessThanOrEqual((1.25 * SWIPE_GAIN) / RPM + 1e-9);
    const later = coast(s, 20);
    expect(rpmOf(later)).toBeCloseTo(rpmOf(s), 6); // no coasting to a stop
  });

  it('a swipe to the left turns it backward, and it keeps running that way', () => {
    const s = push(newSpin(10), -1.25, 0.4);
    expect(rpmOf(s)).toBeLessThan(-35);
    expect(rpmOf(coast(s, 10))).toBeLessThan(-35);
  });

  it('a swipe starts a paused wheel', () => {
    const s = push(coast(togglePause(newSpin(30)), 2), 1.25, 0.4);
    expect(s.paused).toBe(false);
    expect(rpmOf(s)).toBeGreaterThan(35);
  });

  it('the kept speed never drops below the minimum run speed', () => {
    const s = push(newSpin(30), -0.55, 0.3); // a gentle opposite swipe
    expect(Math.abs(motorRpm(s))).toBeGreaterThanOrEqual(MIN_RUN_RPM - 1e-9);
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
    expect(Math.abs(rpmOf(push(newSpin(5), 50, 1)))).toBeLessThanOrEqual(90 + 1e-6);
  });
});
