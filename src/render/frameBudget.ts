// Performance fallback trigger (SPEC.md 5): if frame time stays over 25 ms for 2 seconds,
// the app switches to a material without transmission. Pure.

export const FRAME_LIMIT_MS = 25;
export const FRAME_HOLD_S = 2;
/** a gap this long is a paused tab or a hitch, not the frame rate */
const IGNORE_ABOVE_MS = 250;

export class FrameBudget {
  private avg = 0;
  private overS = 0;
  private fired = false;

  constructor(private readonly limitMs = FRAME_LIMIT_MS, private readonly holdS = FRAME_HOLD_S) {}

  /** Feed one frame's duration. Returns true once, when the budget has been blown for long enough. */
  push(frameMs: number): boolean {
    if (this.fired || !(frameMs > 0) || frameMs > IGNORE_ABOVE_MS) return false;
    this.avg = this.avg === 0 ? frameMs : this.avg + (frameMs - this.avg) * 0.1; // smooths single slow frames
    this.overS = this.avg > this.limitMs ? this.overS + frameMs / 1000 : 0;
    if (this.overS < this.holdS) return false;
    this.fired = true;
    return true;
  }

  /** Start measuring again (after the material changes). */
  reset(): void {
    this.avg = 0;
    this.overS = 0;
    this.fired = false;
  }
}
