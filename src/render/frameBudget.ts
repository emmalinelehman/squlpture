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

/** Graphics levels while the camera runs, cheapest first. Hand tracking and rendering share
 *  the GPU, and on an Intel Iris Plus Mac keeping it saturated reset it (and once hung the
 *  whole machine), so the app starts low and only goes up while frames keep up. */
export const GFX_LEVELS = [
  { ratio: 1, fps: 30 },
  { ratio: 1, fps: 60 },
  { ratio: 1.25, fps: 60 },
] as const;

/** Picks the graphics level from how late frames arrive. Steps down after half a second of
 *  late frames, and then never back up this session; steps up after 4 s of frames on time.
 *  Pure: fed the time between rendered frames. */
export class GraphicsGovernor {
  level: number;
  private avg = 1;
  private lateS = 0;
  private goodS = 0;
  /** stepped down once: stay at or below this level */
  private ceiling: number;

  constructor(start = 1, private readonly max = GFX_LEVELS.length - 1) {
    this.level = Math.min(start, max);
    this.ceiling = max;
  }

  /** Feed the time since the last rendered frame. Returns true when the level changed. */
  push(intervalMs: number): boolean {
    if (!(intervalMs > 0) || intervalMs > 250) return false; // a paused tab or a hitch
    const expected = 1000 / GFX_LEVELS[this.level].fps;
    this.avg += (intervalMs / expected - this.avg) * 0.15; // how late, smoothed over a few frames
    const s = intervalMs / 1000;
    this.lateS = this.avg > 1.3 ? this.lateS + s : 0;
    this.goodS = this.avg < 1.08 ? this.goodS + s : 0;
    if (this.lateS >= 0.5 && this.level > 0) {
      this.level--;
      this.ceiling = this.level;
      return this.settle();
    }
    if (this.goodS >= 4 && this.level < Math.min(this.max, this.ceiling)) {
      this.level++;
      return this.settle();
    }
    return false;
  }

  private settle(): true {
    this.avg = 1;
    this.lateS = this.goodS = 0;
    return true;
  }
}

/** While hands are tracked, frames are drawn at most this often. The hand model shares the
 *  GPU: with the scene at 60 fps it took 85 ms per detection (9 Hz), at 30 fps 53 ms (14 Hz)
 *  (perf reports, Intel Iris Plus Mac, 2026-11-25). Tracking rate is what sculpting feels. */
export const HANDS_FPS = 30;
/** keep the hands cap this long after the last hand, so a hand dropping out doesn't flip it */
export const HANDS_CAP_HOLD_MS = 2000;

/** The frame rate cap now: `maxFps` (0 = none), lowered to HANDS_FPS while hands are tracked. */
export function frameCap(maxFps: number, handsRecent: boolean): number {
  return maxFps && handsRecent ? Math.min(maxFps, HANDS_FPS) : maxFps;
}

/** The governor judges frames against its level's rate. Under a lower cap, scale the interval
 *  so a frame on time at the cap counts as on time (and a late one as late). */
export function governorInterval(intervalMs: number, capFps: number, levelFps: number): number {
  return capFps > 0 && capFps < levelFps ? (intervalMs * capFps) / levelFps : intervalMs;
}
