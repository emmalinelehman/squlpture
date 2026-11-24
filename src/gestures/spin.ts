// Turntable physics (SPEC.md 4.3, 4.4). Pure: no DOM, no Three.js.
// Velocity is in rad/s; positive turns the front of the form to the right as seen by the user.

export type Spin = {
  angle: number;
  velocity: number;
  /** target speed the wheel eases toward (slider, arrow keys). null = coasting with friction. */
  motor: number | null;
};

export const RPM = (2 * Math.PI) / 60; // rad/s per rpm
export const MAX_RPM = 90;
/** speed at which shaping runs at full strength */
export const FULL_SHAPING_RPM = 60;
/** below this the form does not change */
export const MIN_SHAPING_RPM = 3;

/** time constant (s) for the wheel to reach the motor speed */
const MOTOR_TAU = 0.3;
/** coasting friction (1/s): a lazy Susan, not a flywheel */
const FRICTION = 0.55;
/** braking (1/s) when a fist holds the wheel */
const BRAKE = 6;
/** coasting below this (rad/s) stops */
const STOP_BELOW = 0.05;

export function newSpin(rpm = 0): Spin {
  return { angle: 0, velocity: rpm * RPM, motor: rpm * RPM };
}

export function stepSpin(s: Spin, dt: number, braking = false): Spin {
  let v = s.velocity;
  if (braking) {
    v *= Math.exp(-BRAKE * dt);
    if (Math.abs(v) < STOP_BELOW * 4) v = 0;
  } else if (s.motor !== null) {
    v = s.motor + (v - s.motor) * Math.exp(-dt / MOTOR_TAU);
    if (Math.abs(v - s.motor) < 1e-4) v = s.motor;
  } else {
    v *= Math.exp(-FRICTION * dt);
    if (Math.abs(v) < STOP_BELOW) v = 0;
  }
  const max = MAX_RPM * RPM * 1.5;
  v = Math.max(-max, Math.min(max, v));
  // integrate with the average velocity over the step
  return { angle: wrapAngle(s.angle + ((s.velocity + v) / 2) * dt), velocity: v, motor: braking ? null : s.motor };
}

export function setMotorRpm(s: Spin, rpm: number): Spin {
  const r = Math.max(-MAX_RPM, Math.min(MAX_RPM, rpm));
  return { ...s, motor: r * RPM };
}

/** A swipe: adds speed and lets the wheel coast. */
export function addImpulse(s: Spin, dv: number): Spin {
  return { ...s, velocity: s.velocity + dv, motor: null };
}

export function rpmOf(s: Spin): number {
  return s.velocity / RPM;
}

/** How strongly shaping acts at this speed, 0..1. The form only changes while it spins. */
export function shapingRate(velocity: number): number {
  const rpm = Math.abs(velocity) / RPM;
  if (rpm < MIN_SHAPING_RPM) return 0;
  return Math.min(1, rpm / FULL_SHAPING_RPM);
}

function wrapAngle(a: number): number {
  const t = Math.PI * 2;
  return ((a % t) + t) % t;
}
