// First-run gesture walkthrough (SPEC.md 4.7): four steps, each completed by doing the gesture.
// Pure state machine; the card that shows it is ui/onboarding.ts.

import type { Tool } from './tools';

export type StepId = 'spin' | 'press' | 'pull' | 'smooth';

export type Step = { id: StepId; title: string; text: (spinHand: string, shapeHand: string) => string };

export const STEPS: Step[] = [
  { id: 'spin', title: 'Spin', text: spin => `Swipe your open ${spin} hand sideways, like turning a lazy Susan. A fist brakes.` },
  { id: 'press', title: 'Press', text: (_, shape) => `Point with your ${shape} hand and push your fingertip into the spinning form.` },
  { id: 'pull', title: 'Pull', text: (_, shape) => `Pinch the wall with your ${shape} hand and draw it outward. Pinch at the rim to raise it.` },
  { id: 'smooth', title: 'Smooth', text: (_, shape) => `Hold your open ${shape} hand beside the form to smooth it.` },
];

/** What is happening this frame. */
export type WalkthroughInput = {
  /** the spin hand is swiping */
  swiping: boolean;
  /** wheel speed, rpm */
  rpm: number;
  /** the tool acting on the form right now (mouse or hand), or null */
  tool: Tool | null;
  /** the form changed this frame */
  changed: boolean;
};

/** seconds of doing a gesture that complete its step */
const NEED_S: Record<StepId, number> = { spin: 0.2, press: 0.6, pull: 0.6, smooth: 0.8 };
/** the wheel must reach this speed for the spin step, rpm */
export const SPIN_STEP_RPM = 15;

export class Walkthrough {
  index = 0;
  private progress = 0;

  get done(): boolean {
    return this.index >= STEPS.length;
  }

  get step(): Step | null {
    return STEPS[this.index] ?? null;
  }

  /** 0..1 through the current step */
  get fraction(): number {
    const s = this.step;
    return s ? Math.min(1, this.progress / NEED_S[s.id]) : 1;
  }

  /** Returns true when a step was completed this frame. */
  update(input: WalkthroughInput, dt: number): boolean {
    const s = this.step;
    if (!s) return false;
    const doing =
      s.id === 'spin' ? input.swiping :
      s.id === 'press' ? input.tool === 'press' && input.changed :
      s.id === 'pull' ? (input.tool === 'pull' || input.tool === 'height') && input.changed :
      input.tool === 'smooth' && Math.abs(input.rpm) > 0;
    if (doing) this.progress += dt;
    const complete = this.progress >= NEED_S[s.id] && (s.id !== 'spin' || Math.abs(input.rpm) >= SPIN_STEP_RPM);
    if (!complete) return false;
    this.index++;
    this.progress = 0;
    return true;
  }

  skip(): void {
    this.index = STEPS.length;
  }
}
