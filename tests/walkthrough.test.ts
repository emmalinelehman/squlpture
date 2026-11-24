import { describe, expect, it } from 'vitest';
import { SPIN_STEP_RPM, STEPS, Walkthrough, type WalkthroughInput } from '../src/app/walkthrough';
import { LOW_LIGHT, OK_LIGHT, isLowLight, meanLuma } from '../src/tracking/light';

const idle: WalkthroughInput = { swiping: false, rpm: 0, tool: null, changed: false };
function run(w: Walkthrough, input: Partial<WalkthroughInput>, seconds: number): void {
  for (let i = 0, n = Math.round(seconds * 60); i < n; i++) w.update({ ...idle, ...input }, 1 / 60);
}

describe('gesture walkthrough', () => {
  it('has four steps: spin, press, pull, smooth', () => {
    expect(STEPS.map(s => s.id)).toEqual(['spin', 'press', 'pull', 'smooth']);
  });

  it('advances only when the user does each gesture', () => {
    const w = new Walkthrough();
    run(w, { rpm: 20 }, 5);
    expect(w.step?.id).toBe('spin');
    run(w, { swiping: true, rpm: SPIN_STEP_RPM + 5 }, 0.5);
    expect(w.step?.id).toBe('press');
    run(w, { tool: 'pull', changed: true, rpm: 30 }, 2); // the wrong gesture
    expect(w.step?.id).toBe('press');
    run(w, { tool: 'press', changed: false, rpm: 30 }, 2); // pointing, but not touching the form
    expect(w.step?.id).toBe('press');
    run(w, { tool: 'press', changed: true, rpm: 30 }, 1);
    expect(w.step?.id).toBe('pull');
    run(w, { tool: 'height', changed: true, rpm: 30 }, 1); // raising the rim counts as a pull
    expect(w.step?.id).toBe('smooth');
    run(w, { tool: 'smooth', rpm: 0 }, 2); // the wheel must turn
    expect(w.done).toBe(false);
    run(w, { tool: 'smooth', rpm: 30 }, 1);
    expect(w.done).toBe(true);
    expect(w.step).toBeNull();
  });

  it('the spin step needs the wheel actually turning', () => {
    const w = new Walkthrough();
    run(w, { swiping: true, rpm: 2 }, 1);
    expect(w.step?.id).toBe('spin');
    expect(w.fraction).toBe(1);
  });

  it('can be skipped', () => {
    const w = new Walkthrough();
    w.skip();
    expect(w.done).toBe(true);
    expect(w.update(idle, 1)).toBe(false);
  });

  it('names the right hands for the default and swapped roles', () => {
    expect(STEPS[0].text('left', 'right')).toContain('left hand');
    expect(STEPS[1].text('left', 'right')).toContain('right hand');
    expect(STEPS[1].text('right', 'left')).toContain('left hand');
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
