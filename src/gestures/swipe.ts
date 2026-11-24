// Spin gesture (SPEC.md 4.3): an open palm swiping sideways pushes the turntable like a lazy
// Susan. The wheel then coasts with friction (see spin.ts). Pure.

import { MAX_RPM, RPM, type Spin } from './spin';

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
 *  turns it back. Afterwards the wheel coasts (the motor is released). */
export function swipeSpin(s: Spin, vx: number, dt: number): Spin {
  if (Math.abs(vx) < SWIPE_MIN) return s;
  const max = MAX_RPM * RPM;
  const target = Math.max(-max, Math.min(max, vx * SWIPE_GAIN));
  if ((target - s.velocity) * Math.sign(target) <= 0) return s;
  return { ...s, velocity: target + (s.velocity - target) * Math.exp(-dt / COUPLING_TAU), motor: null };
}
