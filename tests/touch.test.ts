import { describe, expect, it } from 'vitest';
import {
  FORGET_MS, PRINTERS, presetShape, radiusAt, shapeLimits, touchShape,
  type Contact, type Shape, type TouchMemory, type TouchParams,
} from '../src/geometry';

const printer = PRINTERS.filament; // roomy bed, so the size clamp stays out of the way
const cup: Shape = presetShape('cup', { wallMm: 2, floorMm: 2.5, mode: 'hollow' });
const limits = shapeLimits(cup, printer);
const P: TouchParams = { strength: 10, contactMm: 6, falloffMm: 9, volume: 0, autoSmooth: 0, grabReachMm: 15 };
const DT = 1 / 30;
const mid = cup.heightMm / 2;
const wallAt = (s: Shape, y: number) => radiusAt(s, y);

type Frame = Contact[];
/** Run frames of contacts; each frame is DT long. */
function run(shape: Shape, frames: Frame[], params: Partial<TouchParams> = {}, memory: TouchMemory = new Map(), spinRate = 1) {
  let s = shape, t = 0, last;
  for (const contacts of frames) {
    last = touchShape(s, contacts, memory, { dt: DT, nowMs: t, spinRate, params: { ...P, ...params }, limits });
    s = last.shape;
    t += DT * 1000;
  }
  return { shape: s, last: last!, memory };
}
const tip = (id: string, x: number, y: number, group = id.split('-')[0]): Contact => ({ id, group, kind: 'tip', x, y });
const repeat = <T,>(f: T, k: number): T[] => Array.from({ length: k }, () => f);
/** a fingertip approaching from outside, then holding at x */
const approach = (id: string, x: number, y: number, hold = 45): Frame[] =>
  [[tip(id, Math.sign(x) * (Math.abs(x) + 40), y)], ...repeat([tip(id, x, y)], hold)];

describe('touch shaping (prompts/02 Step 3)', () => {
  it('a fingertip coming from outside pushes the wall in toward it, locally', () => {
    const R0 = wallAt(cup, mid);
    const { shape } = run(cup, approach('right-8', R0 - 6, mid));
    expect(wallAt(shape, mid)).toBeLessThan(R0 - 8);
    expect(wallAt(shape, mid)).toBeGreaterThan(R0 - 6 - P.contactMm - 0.5); // never past the finger
    expect(wallAt(shape, 5)).toBeCloseTo(wallAt(cup, 5), 1); // the base is untouched
  });

  it('a fingertip brushing the outline acts: the finger has a size', () => {
    const R0 = wallAt(cup, mid);
    const { shape } = run(cup, approach('right-8', R0 + 2, mid));
    expect(wallAt(shape, mid)).toBeLessThan(R0 - 2);
  });

  it('works on either side of the axis', () => {
    const R0 = wallAt(cup, mid);
    const a = run(cup, approach('left-8', -(R0 - 6), mid)).shape;
    const b = run(cup, approach('right-8', R0 - 6, mid)).shape;
    expect(wallAt(a, mid)).toBeCloseTo(wallAt(b, mid), 6);
  });

  it('a hand that first appears in front of the form is ignored until it has come from outside', () => {
    const R0 = wallAt(cup, mid);
    const r = run(cup, repeat([tip('right-8', R0 - 10, mid)], 30));
    expect(r.last.modes.get('right-8')).toBe('idle');
    expect(r.shape.radii).toEqual(cup.radii);
    // it leaves the outline, comes back: now it pushes
    const again = run(r.shape, [[tip('right-8', R0 + 20, mid)], ...repeat([tip('right-8', R0 - 10, mid)], 30)], {}, r.memory);
    expect(wallAt(again.shape, mid)).toBeLessThan(R0 - 5);
  });

  it('two hands on opposite sides at one height act like one, not twice as hard', () => {
    const R0 = wallAt(cup, mid);
    const one = run(cup, approach('right-8', R0 - 6, mid, 3)).shape;
    const both = run(cup, [
      [tip('left-8', -(R0 + 40), mid), tip('right-8', R0 + 40, mid)],
      ...repeat([tip('left-8', -(R0 - 6), mid), tip('right-8', R0 - 6, mid)], 3),
    ]).shape;
    expect(wallAt(both, mid)).toBeCloseTo(wallAt(one, mid), 6);
  });

  it('several fingers on the same rows do not add up', () => {
    const R0 = wallAt(cup, mid);
    const one = run(cup, approach('right-8', R0 - 6, mid, 3)).shape;
    const three = run(cup, [
      ['8', '12', '16'].map(k => tip(`right-${k}`, R0 + 40, mid)),
      ...repeat(['8', '12', '16'].map(k => tip(`right-${k}`, R0 - 6, mid)), 3),
    ]).shape;
    expect(wallAt(three, mid)).toBeCloseTo(wallAt(one, mid), 6);
  });

  it('a flat hand (fingers spread up the side) shapes a wider band than one finger', () => {
    const R0 = wallAt(cup, mid);
    const one = run(cup, approach('right-8', R0 - 4, mid)).shape;
    const ys = [mid - 18, mid - 6, mid + 6, mid + 18];
    const flat = run(cup, [
      ys.map((y, k) => tip(`right-${k}`, R0 + 40, y)),
      ...repeat(ys.map((y, k) => tip(`right-${k}`, R0 - 4, y)), 45),
    ]).shape;
    const band = (s: Shape) => s.radii.filter((r, i) => cup.radii[i] - r > 1).length;
    expect(band(flat)).toBeGreaterThan(band(one) * 1.5);
  });

  it('a finger that comes down through the opening pushes the wall out', () => {
    const R0 = wallAt(cup, mid), H = cup.heightMm;
    const frames: Frame[] = [
      [tip('right-8', 5, H + 30)], // above the opening
      [tip('right-8', 8, H - 10)], // down into the vessel
      [tip('right-8', 10, mid)],
      ...repeat([tip('right-8', R0 + 6, mid)], 45), // push outward
    ];
    const r = run(cup, frames);
    expect(r.last.modes.get('right-8')).toBe('inside');
    expect(wallAt(r.shape, mid)).toBeGreaterThan(R0 + 8);
    expect(run(cup, frames.slice(0, 5)).last.pushedOut).toBe(true);
  });

  it('a pinch on the wall grabs it: the wall follows out and back in', () => {
    const R0 = wallAt(cup, mid);
    const pinch = (x: number): Contact => ({ id: 'right-pinch', group: 'right', kind: 'pinch', x, y: mid });
    const out = run(cup, [[pinch(R0 + 3)], ...repeat([pinch(R0 + 15)], 45)]);
    expect(out.last.modes.get('right-pinch')).toBe('grab');
    expect(wallAt(out.shape, mid)).toBeGreaterThan(R0 + 12);
    const back = run(out.shape, repeat([pinch(R0 - 8)], 45), {}, out.memory);
    expect(wallAt(back.shape, mid)).toBeLessThan(R0 - 5);
  });

  it('a pinch far from the wall does nothing', () => {
    const R0 = wallAt(cup, mid);
    const r = run(cup, repeat([{ id: 'right-pinch', group: 'right', kind: 'pinch', x: R0 + 40, y: mid } as Contact], 20));
    expect(r.last.modes.get('right-pinch')).toBe('idle');
    expect(r.shape.radii).toEqual(cup.radii);
  });

  it('a pinch at the rim pulled upward stretches the form taller', () => {
    const top = cup.radii[cup.radii.length - 1], H = cup.heightMm;
    const pinch = (y: number): Contact => ({ id: 'right-pinch', group: 'right', kind: 'pinch', x: top, y });
    const r = run(cup, [[pinch(H - 2)], ...repeat([pinch(H + 25)], 60)]);
    expect(r.last.modes.get('right-pinch')).toBe('grabRim');
    expect(r.shape.heightMm).toBeGreaterThan(H + 20);
  });

  it('an open palm coming down onto the top lowers the height', () => {
    const H = cup.heightMm;
    const palm = (y: number): Contact => ({ id: 'right-palm', group: 'right', kind: 'palm', x: 10, y });
    const r = run(cup, [[palm(H + 30)], [palm(H + 2)], ...repeat([palm(H - 25)], 60)]);
    expect(r.last.modes.get('right-palm')).toBe('top');
    expect(r.shape.heightMm).toBeLessThan(H - 20);
  });

  it('keeps volume when asked: squeezing in makes it taller, pressing down makes it wider', () => {
    const R0 = wallAt(cup, mid), H = cup.heightMm;
    const off = run(cup, approach('right-8', R0 - 8, mid), { volume: 0 }).shape;
    const on = run(cup, approach('right-8', R0 - 8, mid), { volume: 1 }).shape;
    expect(off.heightMm).toBe(H);
    expect(on.heightMm).toBeGreaterThan(H + 1);
    const palm = (y: number): Contact => ({ id: 'right-palm', group: 'right', kind: 'palm', x: 10, y });
    const pressed = run(cup, [[palm(H + 30)], [palm(H + 2)], ...repeat([palm(H - 25)], 60)], { volume: 1 }).shape;
    expect(Math.max(...pressed.radii)).toBeGreaterThan(Math.max(...cup.radii) + 2);
  });

  it('respects the shape limits', () => {
    const { shape } = run(cup, approach('right-8', 0, mid, 200));
    expect(Math.min(...shape.radii)).toBeGreaterThanOrEqual(limits.minR - 1e-9);
  });

  it('nothing changes while the wheel is stopped, but contacts are still tracked', () => {
    const R0 = wallAt(cup, mid);
    const r = run(cup, approach('right-8', R0 - 6, mid), {}, new Map(), 0);
    expect(r.shape.radii).toEqual(cup.radii);
    expect(r.last.modes.get('right-8')).toBe('outside');
  });

  it('auto-smoothing keeps a jittery touch smooth', () => {
    const R0 = wallAt(cup, mid);
    let seed = 1;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5);
    const frames: Frame[] = [[tip('right-8', R0 + 40, mid)]];
    for (let i = 0; i < 90; i++) frames.push([tip('right-8', R0 - 6 + rnd() * 4, mid + rnd() * 12)]);
    const roughness = (s: Shape) => {
      let m = 0;
      for (let i = 1; i < s.radii.length - 1; i++) m = Math.max(m, Math.abs(s.radii[i - 1] - 2 * s.radii[i] + s.radii[i + 1]));
      return m;
    };
    const raw = run(cup, frames, { autoSmooth: 0 }).shape;
    const smooth = run(cup, frames, { autoSmooth: 4 }).shape;
    expect(roughness(smooth)).toBeLessThan(roughness(raw));
  });

  it('forgets a contact after a dropout: one that comes back overlapping is ignored', () => {
    const R0 = wallAt(cup, mid);
    const memory: TouchMemory = new Map();
    const opts = (nowMs: number) => ({ dt: DT, nowMs, spinRate: 1, params: P, limits });
    touchShape(cup, [tip('right-8', R0 + 30, mid)], memory, opts(0));
    expect(touchShape(cup, [tip('right-8', R0 - 10, mid)], memory, opts(FORGET_MS - 50)).modes.get('right-8')).toBe('outside');
    expect(touchShape(cup, [tip('right-8', R0 - 10, mid)], memory, opts(2 * FORGET_MS + 100)).modes.get('right-8')).toBe('idle');
  });

  it('the mouse is trusted: a drag that starts inside the opening pushes out', () => {
    const R0 = wallAt(cup, mid);
    const mouse = (x: number): Contact => ({ id: 'mouse', group: 'mouse', kind: 'tip', x, y: mid, radiusMm: 1, trusted: true });
    const r = run(cup, [[mouse(10)], ...repeat([mouse(R0 + 4)], 45)]);
    expect(r.last.modes.get('mouse')).toBe('inside');
    expect(wallAt(r.shape, mid)).toBeGreaterThan(R0 + 3);
  });
});

describe('pressing down and dragging the clay', () => {
  const lump: Shape = presetShape('lump', { wallMm: 2, floorMm: 2.5, mode: 'solid' });
  const lim = shapeLimits(lump, printer);
  const runLump = (frames: Frame[], params: Partial<TouchParams> = {}) => {
    let s = lump, t = 0, last;
    const memory: TouchMemory = new Map();
    for (const contacts of frames) {
      last = touchShape(s, contacts, memory, { dt: DT, nowMs: t, spinRate: 1, params: { ...P, ...params }, limits: lim });
      s = last.shape;
      t += DT * 1000;
    }
    return { shape: s, last: last! };
  };

  it('fingertips coming down onto the top of a solid form press it squatter, not narrower', () => {
    const H = lump.heightMm, top = lump.radii[lump.radii.length - 1];
    const r = runLump([[tip('right-8', 5, H + 30)], [tip('right-8', 5, H + 3)], ...repeat([tip('right-8', 5, H - 20)], 60)], { volume: 0.6 });
    expect(r.last.modes.get('right-8')).toBe('top');
    expect(r.shape.heightMm).toBeLessThan(H - 15);
    expect(r.shape.radii[r.shape.radii.length - 1]).toBeGreaterThan(top); // wider, like clay
    expect(Math.max(...r.shape.radii)).toBeGreaterThan(Math.max(...lump.radii));
  });

  it('a finger sliding up the wall pulls the form taller; the base stays where it was', () => {
    const y0 = lump.heightMm * 0.4, x = radiusAt(lump, y0) - 2;
    const slide: Frame[] = [[tip('right-8', x + 40, y0)], ...repeat([tip('right-8', x, y0)], 20)];
    for (let k = 1; k <= 20; k++) slide.push([tip('right-8', x, y0 + k)]); // 20 mm up
    const still = runLump([...slide.slice(0, 21), ...repeat([tip('right-8', x, y0)], 20)], { lift: 1 }).shape;
    const off = runLump(slide, { lift: 0 }).shape;
    const on = runLump(slide, { lift: 1 }).shape;
    expect(off.heightMm).toBe(lump.heightMm);
    expect(on.heightMm).toBeGreaterThan(still.heightMm + 15);
    expect(on.heightMm).toBeLessThan(still.heightMm + 21);
    expect(on.radii[0]).toBeCloseTo(still.radii[0], 6);
  });

  it('sliding down packs it shorter than the same touch without drag, and keeps its volume', () => {
    const y0 = lump.heightMm * 0.7, x = radiusAt(lump, y0) - 1;
    const down: Frame[] = [[tip('right-8', x + 40, y0)], ...repeat([tip('right-8', x, y0)], 20)];
    for (let k = 1; k <= 15; k++) down.push([tip('right-8', x, y0 - k)]);
    const plain = runLump(down, { lift: 0, volume: 1 }).shape;
    const dragged = runLump(down, { lift: 1, volume: 1 }).shape;
    expect(dragged.heightMm).toBeLessThan(plain.heightMm - 3); // the pressing finger also squeezes clay upward
    // the packed clay bulges instead of vanishing: volume is about the same as without the drag
    const vol = (sh: Shape) => sh.heightMm * sh.radii.reduce((t, r) => t + r * r, 0);
    expect(Math.abs(vol(dragged) / vol(plain) - 1)).toBeLessThan(0.05);
    const lost = runLump(down, { lift: 1, volume: 0 }).shape;
    expect(vol(lost)).toBeLessThan(vol(runLump(down, { lift: 0, volume: 0 }).shape) * 0.97);
  });

  it('two hands sliding up together lift once, not twice', () => {
    const y0 = lump.heightMm * 0.4, x = radiusAt(lump, y0) - 2;
    const frames = (ids: string[]): Frame[] => {
      const at = (dx: number, y: number) => ids.map((id, k) => tip(id, (k ? -1 : 1) * (x + dx), y));
      const f: Frame[] = [at(40, y0), ...repeat(at(0, y0), 20)];
      for (let k = 1; k <= 10; k++) f.push(at(0, y0 + k));
      return f;
    };
    const one = runLump(frames(['right-8']), { lift: 1 }).shape;
    const two = runLump(frames(['right-8', 'left-8']), { lift: 1 }).shape;
    expect(two.heightMm).toBeCloseTo(one.heightMm, 6);
  });

  it('a finger moving near the form without touching it drags nothing', () => {
    const y0 = lump.heightMm * 0.4, x = radiusAt(lump, y0) + P.contactMm + 6;
    const f: Frame[] = [[tip('right-8', x + 40, y0)]];
    for (let k = 0; k <= 20; k++) f.push([tip('right-8', x, y0 + k)]);
    expect(runLump(f, { lift: 1 }).shape).toBe(lump);
  });
});
