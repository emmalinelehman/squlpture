import { describe, expect, it } from 'vitest';
import { IDLE_RPM, REDUCED_IDLE_RPM, idleRpm, resolveReducedMotion, rpmAfterMotionChange } from '../src/app/motion';

describe('reduced motion (SPEC.md 8)', () => {
  it('slows the idle spin', () => {
    expect(idleRpm(false)).toBe(IDLE_RPM);
    expect(idleRpm(true)).toBe(REDUCED_IDLE_RPM);
    expect(REDUCED_IDLE_RPM).toBeLessThan(IDLE_RPM / 2);
    expect(REDUCED_IDLE_RPM).toBeGreaterThanOrEqual(3); // still fast enough to shape
  });

  it('follows the system preference until the user chooses', () => {
    expect(resolveReducedMotion(null, true)).toBe(true);
    expect(resolveReducedMotion(undefined, false)).toBe(false);
    expect(resolveReducedMotion(false, true)).toBe(false);
    expect(resolveReducedMotion(true, false)).toBe(true);
    expect(resolveReducedMotion('yes', false)).toBe(false);
  });

  it('changes an untouched idle spin, but keeps a speed the user set', () => {
    expect(rpmAfterMotionChange(IDLE_RPM, true)).toBe(REDUCED_IDLE_RPM);
    expect(rpmAfterMotionChange(REDUCED_IDLE_RPM, false)).toBe(IDLE_RPM);
    expect(rpmAfterMotionChange(45, true)).toBe(45);
    expect(rpmAfterMotionChange(0, true)).toBe(0);
    expect(rpmAfterMotionChange(null, true)).toBeNull();
  });
});
