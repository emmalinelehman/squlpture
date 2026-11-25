import { describe, expect, it } from 'vitest';
import { STEPS, Walkthrough, type WalkthroughInput } from '../src/app/walkthrough';
import { LOW_LIGHT, OK_LIGHT, isLowLight, meanLuma } from '../src/tracking/light';

const idle: WalkthroughInput = { swiping: false, pushedIn: false, pushedOut: false, heightDelta: 0, paused: false };
function run(w: Walkthrough, input: Partial<WalkthroughInput>, seconds: number): void {
  for (let i = 0, n = Math.round(seconds * 60); i < n; i++) w.update({ ...idle, ...input }, 1 / 60);
}

describe('walkthrough', () => {
  it('has five steps: touch, grow, widen, speed, stop', () => {
    expect(STEPS.map(s => s.id)).toEqual(['touch', 'grow', 'widen', 'speed', 'stop']);
  });

  it('advances only when the user does each step', () => {
    const w = new Walkthrough();
    run(w, {}, 5);
    expect(w.step?.id).toBe('touch');
    run(w, { pushedOut: true, swiping: true }, 2); // not a push in
    expect(w.step?.id).toBe('touch');
    run(w, { pushedIn: true }, 1);
    expect(w.step?.id).toBe('grow');
    run(w, { pushedIn: true, heightDelta: 0 }, 2); // touching, but the form is not growing
    expect(w.step?.id).toBe('grow');
    run(w, { pushedIn: true, heightDelta: 0.1 }, 1);
    expect(w.step?.id).toBe('widen');
    run(w, { pushedOut: true }, 1);
    expect(w.step?.id).toBe('speed');
    run(w, { swiping: true }, 0.5);
    expect(w.step?.id).toBe('stop');
    run(w, {}, 2); // still running
    expect(w.step?.id).toBe('stop');
    run(w, { paused: true }, 2); // stopped: half way
    expect(w.step?.id).toBe('stop');
    expect(w.fraction).toBe(0.5);
    run(w, { paused: false }, 0.1); // started again
    expect(w.done).toBe(true);
    expect(w.step).toBeNull();
  });

  it('can be skipped', () => {
    const w = new Walkthrough();
    w.skip();
    expect(w.done).toBe(true);
    expect(w.update(idle, 1)).toBe(false);
  });

  it('the widen step matches the form: reach inside a vessel, pinch a solid', () => {
    const widen = STEPS.find(s => s.id === 'widen')!;
    expect(widen.text(true)).toContain('opening');
    expect(widen.text(false)).toContain('Pinch');
  });
});

describe('low-light warning', () => {
  it('measures mean brightness', () => {
    expect(meanLuma(new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255]))).toBeCloseTo(127.5, 1);
    expect(meanLuma(new Uint8ClampedArray([]))).toBe(0);
  });

  it('warns in the dark, with hysteresis', () => {
    expect(isLowLight(LOW_LIGHT - 1, false)).toBe(true);
    expect(isLowLight(LOW_LIGHT + 1, false)).toBe(false);
    expect(isLowLight(OK_LIGHT - 1, true)).toBe(true);
    expect(isLowLight(OK_LIGHT + 1, true)).toBe(false);
  });
});
