// Stop/start gesture (prompts/02 Step 2): both hands in fists, held for a moment, toggles the
// wheel. Fires once per hold; the fists have to open before it can fire again. Pure.

export const FIST_HOLD_S = 0.7;

export class FistHold {
  private held = 0;
  private armed = true;

  /** Call every frame. Returns true on the frame the hold completes. */
  update(bothFists: boolean, dt: number): boolean {
    if (!bothFists) {
      this.held = 0;
      this.armed = true;
      return false;
    }
    this.held += dt;
    if (this.armed && this.held >= FIST_HOLD_S) {
      this.armed = false;
      return true;
    }
    return false;
  }

  /** 0..1 through the current hold, for feedback. */
  get progress(): number {
    return this.armed ? Math.min(1, this.held / FIST_HOLD_S) : 0;
  }
}
