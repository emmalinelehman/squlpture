// Turntable physics. Pure: no DOM, no Three.js.
// The wheel always runs at its motor speed unless explicitly paused (prompts/02 Step 2):
// it never coasts to a stop on its own. Velocity is in rad/s; positive turns the front of
// the form to the right as seen by the user.

export type Spin = {
  angle: number;
  velocity: number;
  /** run speed (rad/s) the wheel eases to while not paused; never near zero */
  motor: number;
  /** stopped on purpose (Space, the pause button, two fists); resumes at `motor` */
  paused: boolean;
};

export const RPM = (2 * Math.PI) / 60; // rad/s per rpm
export const MAX_RPM = 90;
/** a running wheel never goes slower than this; slower means pause */
export const MIN_RUN_RPM = 5;
/** default speed at which shaping runs at full strength (tunable: fullShapingRpm) */
export const FULL_SHAPING_RPM = 15;
/** below this the form does not change */
export const MIN_SHAPING_RPM = 3;

/** time constant (s) for the wheel to reach the motor speed */
const MOTOR_TAU = 0.3;
/** time constant (s) for a pause to bring the wheel to rest */
const PAUSE_TAU = 0.2;

export function newSpin(rpm = 30): Spin {
  const r = runRpm(rpm, 1);
  return { angle: 0, velocity: r * RPM, motor: r * RPM, paused: false };
}

export function stepSpin(s: Spin, dt: number): Spin {
  const target = s.paused ? 0 : s.motor;
  let v = target + (s.velocity - target) * Math.exp(-dt / (s.paused ? PAUSE_TAU : MOTOR_TAU));
  if (Math.abs(v - target) < 1e-3) v = target;
  const max = MAX_RPM * RPM * 1.5;
  v = Math.max(-max, Math.min(max, v));
  // integrate with the average velocity over the step
  return { ...s, angle: wrapAngle(s.angle + ((s.velocity + v) / 2) * dt), velocity: v };
}

/** Set the run speed. 0 pauses (the previous run speed is kept for resuming); any other
 *  speed runs, at least MIN_RUN_RPM in its direction. */
export function setMotorRpm(s: Spin, rpm: number): Spin {
  if (rpm === 0) return { ...s, paused: true };
  return { ...s, motor: runRpm(rpm, Math.sign(rpm)) * RPM, paused: false };
}

export function setPaused(s: Spin, paused: boolean): Spin {
  return { ...s, paused };
}

export function togglePause(s: Spin): Spin {
  return { ...s, paused: !s.paused };
}

export function rpmOf(s: Spin): number {
  return s.velocity / RPM;
}

export function motorRpm(s: Spin): number {
  return s.motor / RPM;
}

/** How strongly shaping acts at this speed, 0..1. The form only changes while it spins. */
export function shapingRate(velocity: number, fullRpm = FULL_SHAPING_RPM): number {
  const rpm = Math.abs(velocity) / RPM;
  if (rpm < MIN_SHAPING_RPM) return 0;
  return Math.min(1, rpm / Math.max(fullRpm, MIN_SHAPING_RPM));
}

/** A run speed in rpm: clamped to the range, never slower than MIN_RUN_RPM. */
export function runRpm(rpm: number, sign: number): number {
  const s = sign < 0 ? -1 : 1;
  return s * Math.min(MAX_RPM, Math.max(MIN_RUN_RPM, Math.abs(rpm)));
}

function wrapAngle(a: number): number {
  const t = Math.PI * 2;
  return ((a % t) + t) % t;
}
