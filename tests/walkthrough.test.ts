import { describe, expect, it } from 'vitest';
import { STEPS, Walkthrough, type WalkthroughInput } from '../src/app/walkthrough';
import { LOW_LIGHT, OK_LIGHT, isLowLight, meanLuma } from '../src/tracking/light';

const idle: WalkthroughInput = { pushing: false, scooping: false, grabbing: false, swiping: false, paused: false };
function run(w: Walkthrough, input: Partial<WalkthroughInput>, seconds: number): void {
  for (let i = 0, n = Math.round(seconds * 60); i < n; i++) w.update({ ...idle, ...input }, 1 / 60);
}

describe('walkthrough', () => {
  it('has five steps: push, stop, scoop, grab, turn', () => {
    expect(STEPS.map(s => s.id)).toEqual(['push', 'stop', 'scoop', 'grab', 'turn']);
  });

  it('advances only when the user does each step', () => {
    const w = new Walkthrough();
    run(w, {}, 5);
    expect(w.step?.id).toBe('push');
    run(w, { scooping: true, swiping: true }, 2); // not a push
    expect(w.step?.id).toBe('push');
    run(w, { pushing: true }, 1);
    expect(w.step?.id).toBe('stop');
    run(w, { pushing: true }, 2); // still spinning
    expect(w.step?.id).toBe('stop');
    run(w, { paused: true }, 0.5);
    expect(w.step?.id).toBe('scoop');
    run(w, { paused: true, scooping: true }, 1);
    expect(w.step?.id).toBe('grab');
    run(w, { paused: true, grabbing: true }, 1);
    expect(w.step?.id).toBe('turn');
    run(w, { paused: true, swiping: true }, 0.5);
    expect(w.done).toBe(true);
    expect(w.step).toBeNull();
  });

  it('shows progress through a step', () => {
    const w = new Walkthrough();
    run(w, { pushing: true }, 0.25);
    expect(w.fraction).toBeCloseTo(0.5, 1);
  });

  it('can be skipped', () => {
    const w = new Walkthrough();
    w.skip();
    expect(w.done).toBe(true);
    expect(w.update(idle, 1)).toBe(false);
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
