// First-run walkthrough (SPEC.md 4.7): each step is completed by doing it.
// Pure state machine; the card that shows it is ui/onboarding.ts.

export type StepId = 'push' | 'stop' | 'scoop' | 'grab' | 'turn';

export type Step = { id: StepId; title: string; text: string };

export const STEPS: Step[] = [
  { id: 'push', title: 'Push', text: 'Bring a fingertip in from the side and press it into the spinning clay. It cuts a ring all the way round.' },
  { id: 'stop', title: 'Stop the wheel', text: 'Hold up two fists, or press Space. On a stopped form a touch shapes only the spot under your fingers.' },
  { id: 'scoop', title: 'Scoop', text: 'Curl all your fingers into a hook and dig into the clay from the side or the top. A curled hand carries clay away.' },
  { id: 'grab', title: 'Pinch and pull', text: 'Pinch the surface and pull. The clay comes with you.' },
  { id: 'turn', title: 'Turn it', text: 'Swipe an open hand beside the form to turn another side toward your fingers.' },
];

/** What is happening this frame. */
export type WalkthroughInput = {
  /** a pushing finger, a scooping finger, a pinch is changing the clay */
  pushing: boolean;
  scooping: boolean;
  grabbing: boolean;
  /** an open hand is swiping beside the form */
  swiping: boolean;
  /** the wheel is stopped on purpose */
  paused: boolean;
};

/** seconds of doing a step that complete it */
const NEED_S: Record<StepId, number> = { push: 0.5, stop: 0.3, scoop: 0.5, grab: 0.4, turn: 0.2 };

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
      s.id === 'push' ? input.pushing :
      s.id === 'stop' ? input.paused :
      s.id === 'scoop' ? input.scooping :
      s.id === 'grab' ? input.grabbing :
      input.swiping;
    if (doing) this.progress += dt;
    if (this.progress < NEED_S[s.id]) return false;
    this.index++;
    this.progress = 0;
    return true;
  }

  skip(): void {
    this.index = STEPS.length;
  }
}
