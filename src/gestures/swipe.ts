// Spin gesture: an open palm swiping sideways beside the form changes the wheel's speed.
// The new speed sticks (prompts/02 Step 2): the wheel keeps running at it. Pure.

import { MAX_RPM, MIN_RUN_RPM, RPM, type Spin } from './spin';

/** Palm speed below this (view widths per second) is not a swipe. */
export const SWIPE_MIN = 0.5;
/** Wheel speed (rad/s) per unit of palm speed (view widths per second):
 *  crossing half the view in 0.4 s gives about 48 rpm. */
export const SWIPE_GAIN = 4;
/** How quickly the wheel catches up with the pushing hand, s. */
const COUPLING_TAU = 0.08;
/** Samples further apart than this start a new motion, ms. */
const MAX_GAP_MS = 200;

/** Sideways palm velocity from tracking samples, lightly smoothed. x is in view widths
 *  (mirrored like the display, so positive = moving right as the user sees it). */
export class PalmMotion {
  vx = 0;
  private lastX: number | null = null;
  private lastT = 0;

  update(x: number, tMs: number): number {
    const dt = tMs - this.lastT;
    if (this.lastX === null || dt <= 0 || dt > MAX_GAP_MS) {
      this.vx = 0;
    } else {
      const raw = (x - this.lastX) / (dt / 1000);
      this.vx += (raw - this.vx) * 0.6;
    }
    this.lastX = x;
    this.lastT = tMs;
    return this.vx;
  }

  reset(): void {
    this.vx = 0;
    this.lastX = null;
  }
}

/** One frame of a swipe. The hand only ever adds speed in the direction it moves: a wheel
 *  already turning faster that way is left alone, and a swipe the other way slows it, then
 *  turns it back. The motor follows, so the wheel keeps the new speed; a paused wheel starts. */
export function swipeSpin(s: Spin, vx: number, dt: number, gain = SWIPE_GAIN): Spin {
  if (Math.abs(vx) < SWIPE_MIN) return s;
  const max = MAX_RPM * RPM;
  const target = Math.max(-max, Math.min(max, vx * gain));
  const current = s.paused ? 0 : s.velocity;
  if ((target - current) * Math.sign(target) <= 0) return s;
  const v = target + (current - target) * Math.exp(-dt / COUPLING_TAU);
  // the run speed never drops below MIN_RUN_RPM: slowing to a stop is what pause is for
  const dir = Math.abs(v) < 1e-9 ? Math.sign(target) : Math.sign(v);
  return { ...s, velocity: v, motor: dir * Math.max(Math.abs(v), MIN_RUN_RPM * RPM), paused: false };
}
