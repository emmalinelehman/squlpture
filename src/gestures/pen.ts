// Draw-mode pen (prompts/02 Step 4): down while pinching (or pointing), with short dropouts
// bridged so a stroke doesn't break when tracking loses the pinch for a frame or two. Pure.

export const PEN_BRIDGE_MS = 200;

export type PenEvent = { down: boolean; started: boolean; ended: boolean };

export class Pen {
  down = false;
  private lastOnMs = -Infinity;

  /** `on` = the pen pose is held this frame. */
  update(on: boolean, tMs: number): PenEvent {
    if (on) {
      this.lastOnMs = tMs;
      if (!this.down) { this.down = true; return { down: true, started: true, ended: false }; }
      return { down: true, started: false, ended: false };
    }
    if (this.down && tMs - this.lastOnMs > PEN_BRIDGE_MS) {
      this.down = false;
      return { down: false, started: false, ended: true };
    }
    return { down: this.down, started: false, ended: false };
  }

  reset(): void {
    this.down = false;
    this.lastOnMs = -Infinity;
  }
}
