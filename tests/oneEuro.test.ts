import { describe, expect, it } from 'vitest';
import { LandmarkSmoother, OneEuroFilter } from '../src/tracking/oneEuro';

describe('One Euro filter', () => {
  // deterministic noise
  const noise = (i: number) => (Math.sin(i * 12.9898) * 43758.5453) % 1;

  // The defaults favor low lag over stillness at rest (prompts/02 Step 1): shaping has to
  // follow the fingers closely, and auto-smoothing keeps leftover jitter out of the form.
  it('still steadies a hand at rest', () => {
    const f = new OneEuroFilter();
    const out: number[] = [];
    for (let i = 0; i < 120; i++) out.push(f.filter(0.5 + 0.003 * noise(i), i / 30));
    const tail = out.slice(40);
    const spreadIn = 0.006, spreadOut = Math.max(...tail) - Math.min(...tail);
    expect(spreadOut).toBeLessThan(spreadIn * 0.75);
  });

  it('follows a fast move with little lag', () => {
    const f = new OneEuroFilter();
    let y = 0;
    for (let i = 0; i < 30; i++) y = f.filter(0.2, i / 30);
    // move 0.5 of the frame in 0.25 s, then hold
    for (let i = 0; i <= 8; i++) y = f.filter(0.2 + 0.5 * (i / 8), (30 + i) / 30);
    expect(0.7 - y).toBeLessThan(0.02); // within 2% of the frame at the end of the move
    for (let i = 9; i < 12; i++) y = f.filter(0.7, (30 + i) / 30);
    expect(0.7 - y).toBeLessThan(0.005); // settled 0.1 s later
  });

  it('follows a slow drift within about 50 ms', () => {
    const f = new OneEuroFilter();
    let y = 0;
    for (let i = 0; i < 60; i++) y = f.filter(0.2 + (0.1 * i) / 30, i / 30); // 0.1 of the frame per second
    const lagS = (0.2 + (0.1 * 59) / 30 - y) / 0.1;
    expect(lagS).toBeLessThan(0.05);
  });

  it('takes new parameters live', () => {
    const f = new OneEuroFilter();
    f.filter(0, 0);
    f.setParams({ minCutoff: 1000, beta: 0, dCutoff: 1 }); // effectively no smoothing
    expect(f.filter(1, 1 / 30)).toBeGreaterThan(0.99);
  });

  it('smooths every landmark coordinate', () => {
    const s = new LandmarkSmoother();
    const a = s.smooth([{ x: 0.5, y: 0.5, z: 0 }], 0);
    expect(a[0]).toEqual({ x: 0.5, y: 0.5, z: 0 });
    const b = s.smooth([{ x: 0.6, y: 0.5, z: 0 }], 1 / 30);
    expect(b[0].x).toBeGreaterThan(0.5);
    expect(b[0].x).toBeLessThan(0.6);
  });
});
