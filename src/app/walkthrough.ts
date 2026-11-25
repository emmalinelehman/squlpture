// First-run walkthrough (SPEC.md 4.7): each step is completed by doing it.
// Pure state machine; the card that shows it is ui/onboarding.ts.

export type StepId = 'touch' | 'grow' | 'widen' | 'speed' | 'stop';

/** `hollow`: the form has an opening to reach into. */
export type Step = { id: StepId; title: string; text: (hollow: boolean) => string };

export const STEPS: Step[] = [
  { id: 'touch', title: 'Touch', text: () => 'Bring a fingertip in from the side and push it into the spinning form. Any finger, either hand.' },
  { id: 'grow', title: 'Squeeze', text: () => 'Squeeze the form between both hands. It grows taller, like clay.' },
  { id: 'widen', title: 'Widen', text: hollow => hollow
    ? 'Reach down through the opening and push the wall outward from inside.'
    : 'Pinch the wall and pull it outward.' },
  { id: 'speed', title: 'Speed', text: () => 'Swipe an open hand sideways beside the form, clear of it, to change the speed.' },
  { id: 'stop', title: 'Stop and start', text: () => 'Hold up two fists to stop the wheel. Do it again to start it.' },
];

/** What is happening this frame. */
export type WalkthroughInput = {
  /** an open hand is swiping beside the form */
  swiping: boolean;
  /** a touch pushed the wall in / out this frame */
  pushedIn: boolean;
  pushedOut: boolean;
  /** height change this frame, mm */
  heightDelta: number;
  /** the wheel is stopped on purpose */
  paused: boolean;
};

/** seconds of doing a step that complete it (the stop step is an event, not a duration) */
const NEED_S: Record<StepId, number> = { touch: 0.5, grow: 0.4, widen: 0.5, speed: 0.2, stop: 1 };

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
    if (s.id === 'stop') {
      // stop the wheel (half way), then start it again
      if (input.paused) this.progress = 0.5;
      else if (this.progress > 0) this.progress = 1;
    } else {
      const doing =
        s.id === 'touch' ? input.pushedIn :
        s.id === 'grow' ? input.heightDelta > 0 :
        s.id === 'widen' ? input.pushedOut :
        input.swiping;
      if (doing) this.progress += dt;
    }
    if (this.progress < NEED_S[s.id]) return false;
    this.index++;
    this.progress = 0;
    return true;
  }

  skip(): void {
    this.index = STEPS.length;
  }
}
