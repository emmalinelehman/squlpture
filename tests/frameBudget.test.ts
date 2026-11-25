import { describe, expect, it } from 'vitest';
import { FrameBudget, GFX_LEVELS, GraphicsGovernor, HANDS_FPS, frameCap, governorInterval } from '../src/render/frameBudget';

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

describe('graphics governor while the camera runs', () => {
  const run = (g: GraphicsGovernor, ms: number, seconds: number) => {
    let changes = 0;
    for (let t = 0; t < seconds * 1000; t += ms) if (g.push(ms)) changes++;
    return changes;
  };

  it('starts at 1x 60 fps and goes up to 1.25x only after 4 s of frames on time', () => {
    const g = new GraphicsGovernor();
    expect(GFX_LEVELS[g.level]).toEqual({ ratio: 1, fps: 60 });
    run(g, 16.7, 3);
    expect(g.level).toBe(1);
    run(g, 16.7, 2);
    expect(GFX_LEVELS[g.level]).toEqual({ ratio: 1.25, fps: 60 });
  });

  it('steps down within a second of late frames, down to 30 fps, and never back up', () => {
    const g = new GraphicsGovernor(2);
    run(g, 40, 1);
    expect(g.level).toBe(1);
    run(g, 40, 1);
    expect(GFX_LEVELS[g.level]).toEqual({ ratio: 1, fps: 30 });
    run(g, 33.4, 60); // keeping up at 30 fps now
    expect(g.level).toBe(0);
  });

  it('after one step down it does not climb past where it was overloaded', () => {
    const g = new GraphicsGovernor(2);
    run(g, 40, 0.7);
    expect(g.level).toBe(1);
    run(g, 16.7, 60);
    expect(g.level).toBe(1);
  });

  it('a single hitch or a paused tab changes nothing', () => {
    const g = new GraphicsGovernor();
    run(g, 16.7, 1);
    g.push(120); g.push(5000);
    run(g, 16.7, 0.2);
    expect(g.level).toBe(1);
  });

  it('safe graphics: held at the bottom level', () => {
    const g = new GraphicsGovernor(0, 0);
    run(g, 33.4, 30);
    expect(GFX_LEVELS[g.level]).toEqual({ ratio: 1, fps: 30 });
  });
});

describe('the frame cap while hands are tracked', () => {
  it('lowers a 60 fps cap to 30 while hands are tracked, and leaves it otherwise', () => {
    expect(frameCap(60, true)).toBe(HANDS_FPS);
    expect(frameCap(60, false)).toBe(60);
    expect(frameCap(30, true)).toBe(30);
  });
  it('adds no cap where there was none (camera off, full graphics)', () => {
    expect(frameCap(0, true)).toBe(0);
  });
  it('tells the governor a frame on time at the cap is on time', () => {
    expect(governorInterval(33.3, 30, 60)).toBeCloseTo(16.65);
    expect(governorInterval(16.7, 60, 60)).toBe(16.7);
    expect(governorInterval(40, 0, 60)).toBe(40);
  });
  it('keeps a 60 fps governor level while capped frames arrive on time', () => {
    const g = new GraphicsGovernor(1);
    for (let i = 0; i < 300; i++) g.push(governorInterval(1000 / 30, 30, GFX_LEVELS[g.level].fps));
    expect(g.level).toBeGreaterThanOrEqual(1);
  });
});
