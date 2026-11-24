import { describe, expect, it } from 'vitest';
import { FrameBudget } from '../src/render/frameBudget';

function feed(b: FrameBudget, ms: number, seconds: number): boolean {
  let fired = false;
  for (let t = 0; t < seconds * 1000; t += ms) fired = b.push(ms) || fired;
  return fired;
}

describe('performance fallback trigger (SPEC.md 5)', () => {
  it('stays quiet at 60 fps and at 40 fps (25 ms)', () => {
    expect(feed(new FrameBudget(), 16.7, 30)).toBe(false);
    expect(feed(new FrameBudget(), 25, 30)).toBe(false);
  });

  it('fires once after frames stay over 25 ms for 2 seconds', () => {
    const b = new FrameBudget();
    expect(feed(b, 33, 1.5)).toBe(false);
    expect(feed(b, 33, 1.5)).toBe(true);
    expect(feed(b, 33, 5)).toBe(false);
  });

  it('a short slow spell does not fire', () => {
    const b = new FrameBudget();
    for (let i = 0; i < 20; i++) {
      expect(feed(b, 40, 1)).toBe(false);
      expect(feed(b, 16.7, 1)).toBe(false);
    }
  });

  it('ignores paused-tab gaps and single hitches', () => {
    const b = new FrameBudget();
    feed(b, 16.7, 1);
    expect(b.push(5000)).toBe(false);
    expect(b.push(120)).toBe(false);
    expect(feed(b, 16.7, 5)).toBe(false);
  });

  it('measures again after a reset', () => {
    const b = new FrameBudget();
    expect(feed(b, 40, 3)).toBe(true);
    b.reset();
    expect(feed(b, 40, 3)).toBe(true);
  });
});
