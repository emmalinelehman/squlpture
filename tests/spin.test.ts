import { describe, expect, it } from 'vitest';
import {
  FULL_SHAPING_RPM, MIN_RUN_RPM, MIN_SHAPING_RPM, RPM, motorRpm, newSpin, rpmOf, setMotorRpm, shapingRate, stepSpin, togglePause, type Spin,
} from '../src/gestures/spin';
import { FIST_HOLD_S, FistHold } from '../src/gestures/fistHold';

function run(s: Spin, seconds: number, dt = 1 / 60): Spin {
  for (let i = 0, n = Math.round(seconds / dt); i < n; i++) s = stepSpin(s, dt);
  return s;
}

describe('turntable (prompts/02 Step 2)', () => {
  it('starts running at its speed and keeps running', () => {
    const s = run(newSpin(30), 60);
    expect(rpmOf(s)).toBeCloseTo(30, 6);
    expect(s.paused).toBe(false);
  });

  it('eases up to a new speed without overshoot', () => {
    let s = setMotorRpm(newSpin(10), 60);
    let prev = rpmOf(s);
    for (let i = 0; i < 180; i++) {
      s = stepSpin(s, 1 / 60);
      expect(rpmOf(s)).toBeGreaterThanOrEqual(prev);
      expect(rpmOf(s)).toBeLessThanOrEqual(60 + 1e-9);
      prev = rpmOf(s);
    }
    expect(rpmOf(s)).toBeCloseTo(60, 1);
  });

  it('clamps the speed to the range and never runs slower than the minimum', () => {
    expect(rpmOf(run(setMotorRpm(newSpin(), 500), 5))).toBeCloseTo(90, 3);
    expect(rpmOf(run(setMotorRpm(newSpin(), -500), 5))).toBeCloseTo(-90, 3);
    expect(motorRpm(setMotorRpm(newSpin(), 1))).toBe(MIN_RUN_RPM);
    expect(motorRpm(setMotorRpm(newSpin(), -2))).toBe(-MIN_RUN_RPM);
  });

  it('pauses only when told to, and resumes at the same speed', () => {
    let s = run(togglePause(newSpin(40)), 2);
    expect(s.velocity).toBe(0);
    expect(s.paused).toBe(true);
    s = run(togglePause(s), 3);
    expect(rpmOf(s)).toBeCloseTo(40, 3);
  });

  it('a speed of 0 pauses and keeps the run speed for later', () => {
    const s = setMotorRpm(newSpin(25), 0);
    expect(s.paused).toBe(true);
    expect(motorRpm(s)).toBeCloseTo(25, 9);
  });

  it('advances the angle with the velocity and wraps it', () => {
    const s = run(newSpin(60), 0.25); // 1 rev/s
    expect(s.angle).toBeCloseTo(Math.PI / 2, 2);
    const t = run(newSpin(60), 1.25);
    expect(t.angle).toBeGreaterThanOrEqual(0);
    expect(t.angle).toBeLessThan(2 * Math.PI);
    expect(t.angle).toBeCloseTo(Math.PI / 2, 1);
  });
});

describe('shaping only while spinning', () => {
  it('is zero when stopped or barely moving', () => {
    expect(shapingRate(0)).toBe(0);
    expect(shapingRate((MIN_SHAPING_RPM - 0.1) * RPM)).toBe(0);
  });

  it('is at full strength from the full-shaping speed, in either direction', () => {
    expect(FULL_SHAPING_RPM).toBe(15);
    expect(shapingRate(30 * RPM)).toBe(1); // the default run speed
    expect(shapingRate(-30 * RPM)).toBe(1);
    expect(shapingRate(10 * RPM)).toBeCloseTo(10 / 15);
    expect(shapingRate(10 * RPM, 20)).toBeCloseTo(0.5);
  });
});

describe('two-fist hold', () => {
  it('fires once after the hold time, then needs the fists to open again', () => {
    const h = new FistHold();
    let fired = 0;
    for (let t = 0; t < FIST_HOLD_S * 3; t += 1 / 60) if (h.update(true, 1 / 60)) fired++;
    expect(fired).toBe(1);
    h.update(false, 1 / 60);
    for (let t = 0; t < FIST_HOLD_S + 0.05; t += 1 / 60) if (h.update(true, 1 / 60)) fired++;
    expect(fired).toBe(2);
  });

  it('a short fist does nothing', () => {
    const h = new FistHold();
    for (let t = 0; t < FIST_HOLD_S * 0.8; t += 1 / 60) expect(h.update(true, 1 / 60)).toBe(false);
    expect(h.progress).toBeGreaterThan(0.7);
    h.update(false, 1 / 60);
    expect(h.progress).toBe(0);
  });
});
