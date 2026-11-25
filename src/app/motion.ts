// Reduced-motion setting (SPEC.md 8): slows the idle spin and turns off decorative motion
// (camera easing, eased UI transitions). Follows the system preference until the user chooses. Pure.

/** wheel speed when the app starts, rpm (the tuning panel's Start speed overrides it) */
export const IDLE_RPM = 30;
export const REDUCED_IDLE_RPM = 5; // a step of the spin slider

export function idleRpm(reduced: boolean, normal = IDLE_RPM): number {
  return reduced ? REDUCED_IDLE_RPM : normal;
}

/** The user's saved choice wins; without one, follow the system's "reduce motion" preference. */
export function resolveReducedMotion(saved: unknown, systemPrefers: boolean): boolean {
  return typeof saved === 'boolean' ? saved : systemPrefers;
}

/** Wheel speed after the setting changes: an untouched idle spin follows it, a speed the user chose stays. */
export function rpmAfterMotionChange(currentMotorRpm: number | null, reduced: boolean, normal = IDLE_RPM): number | null {
  if (currentMotorRpm === null) return null;
  return Math.abs(currentMotorRpm - idleRpm(!reduced, normal)) < 0.01 ? idleRpm(reduced, normal) : currentMotorRpm;
}
