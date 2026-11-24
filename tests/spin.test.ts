import { describe, expect, it } from 'vitest';
import { FULL_SHAPING_RPM, MIN_SHAPING_RPM, RPM, addImpulse, newSpin, rpmOf, setMotorRpm, shapingRate, stepSpin, type Spin } from '../src/gestures/spin';

function run(s: Spin, seconds: number, braking = false, dt = 1 / 60): Spin {
  for (let i = 0, n = Math.round(seconds / dt); i < n; i++) s = stepSpin(s, dt, braking);
  return s;
}

describe('turntable', () => {
  it('eases up to the motor speed without overshoot', () => {
    let s = setMotorRpm(newSpin(0), 60);
    let prev = 0;
    for (let i = 0; i < 180; i++) {
      s = stepSpin(s, 1 / 60);
      expect(rpmOf(s)).toBeGreaterThanOrEqual(prev);
      expect(rpmOf(s)).toBeLessThanOrEqual(60 + 1e-9);
      prev = rpmOf(s);
    }
    expect(rpmOf(s)).toBeCloseTo(60, 1);
  });

  it('clamps the motor to the speed range', () => {
    expect(rpmOf(run(setMotorRpm(newSpin(), 500), 5))).toBeCloseTo(90, 3);
    expect(rpmOf(run(setMotorRpm(newSpin(), -500), 5))).toBeCloseTo(-90, 3);
  });

  it('coasts after an impulse, slows with friction and stops', () => {
    let s = addImpulse(newSpin(0), 60 * RPM);
    expect(s.motor).toBeNull();
    const after1 = run(s, 1);
    expect(rpmOf(after1)).toBeLessThan(60);
    expect(rpmOf(after1)).toBeGreaterThan(20); // momentum, like a lazy Susan
    s = run(s, 20);
    expect(s.velocity).toBe(0);
  });

  it('brakes to a stop quickly', () => {
    const s = run(newSpin(60), 1, true);
    expect(s.velocity).toBe(0);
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

  it('scales with spin speed in either direction, capped at 1', () => {
    expect(shapingRate(30 * RPM)).toBeCloseTo(30 / FULL_SHAPING_RPM);
    expect(shapingRate(-30 * RPM)).toBeCloseTo(30 / FULL_SHAPING_RPM);
    expect(shapingRate(FULL_SHAPING_RPM * RPM)).toBe(1);
    expect(shapingRate(200 * RPM)).toBe(1);
  });
});
