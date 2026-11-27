// Smoothing (a flat finger, a flat hand, F) and squash (a palm on top, two palms on the
// sides): what they do, and that the form stays a valid solid through all of it.
import { describe, expect, it } from 'vitest';
import {
  CELL_MM, ISO, PRINTERS, SQUASH_MIN, checkWatertight, clayFromShape, clayMesh, clayVolume, claysEqual, cloneClay, densityOf, fixBed,
  fromDense, insideClay, presetShape, sampleX, sampleY, sampleZ, sculpt, signedVolume, squashScale, toDense,
  type Clay, type ClayContact, type ClayMemory, type ClayParams, type PresetId, type SculptFrame,
} from '../src/geometry';

const P: ClayParams = { strength: 20, fingerMm: 7, scoopMm: 9, palmMm: 22, grabMm: 16, volume: 0.6, smooth: 1.5 };
const DT = 1 / 30;
const CELL = Number(process.env.CLAY_CELL ?? 2);
const preset = (id: PresetId, mode: 'solid' | 'hollow' = 'solid', cell = CELL) =>
  clayFromShape(presetShape(id, { wallMm: 4, floorMm: 4, mode }), PRINTERS.filament.minOpeningMm, cell);
const lump = preset('lump'); // 70 mm tall, about 35 mm radius at mid height

type Frame = ClayContact[];
function run(start: Clay, frames: Frame[], params: Partial<ClayParams> = {}, rpm = 0, memory: ClayMemory = new Map()) {
  const clay = cloneClay(start), all: SculptFrame[] = [];
  let angle = 0, t = 0;
  for (const contacts of frames) {
    const prevAngle = angle;
    angle = (angle + (rpm * 2 * Math.PI / 60) * DT) % (2 * Math.PI);
    all.push(sculpt(clay, contacts, memory, { dt: DT, nowMs: t, angle, prevAngle, params: { ...P, ...params } }));
    t += DT * 1000;
  }
  return { clay, all, last: all.at(-1)!, memory };
}
const c = (id: string, kind: ClayContact['kind'], x: number, y: number, dir?: [number, number]): ClayContact => ({ id, kind, x, y, dir });
const repeat = <T,>(f: T, k: number): T[] => Array.from({ length: k }, () => f);
const clayAt = (clay: Clay, deg: number, r: number, y: number) =>
  insideClay(clay, r * Math.cos((deg * Math.PI) / 180), y, r * Math.sin((deg * Math.PI) / 180));
function runsAt(clay: Clay, deg: number, y: number): [number, number][] {
  const out: [number, number][] = [];
  let start: number | null = null;
  for (let r = 0; r <= 80; r += 0.125) {
    const inside = clayAt(clay, deg, r, y);
    if (inside && start === null) start = r;
    if (!inside && start !== null) { out.push([start, r]); start = null; }
  }
  return out;
}
const outerR = (clay: Clay, deg: number, y: number) => runsAt(clay, deg, y).at(-1)?.[1] ?? 0;
const topAt = (clay: Clay, deg: number, r: number) => { let t = 0; for (let y = 0; y < 200; y += 0.125) if (clayAt(clay, deg, r, y)) t = y; return t; };
function pieces(clay: Clay): number {
  const { nx, ny, data } = toDense(clay), seen = new Uint8Array(data.length);
  let count = 0;
  for (let s = 0; s < data.length; s++) {
    if (data[s] <= ISO || seen[s]) continue;
    count++;
    const stack = [s];
    seen[s] = 1;
    while (stack.length) {
      const o = stack.pop()!;
      for (const d of [1, -1, nx, -nx, nx * ny, -nx * ny]) {
        const q = o + d;
        if (q >= 0 && q < data.length && !seen[q] && data[q] > ISO) { seen[q] = 1; stack.push(q); }
      }
    }
  }
  return count;
}
/** closed, consistently wound, positive volume, standing on the bed, nothing on the grid's edge */
function expectSound(clay: Clay) {
  const mesh = clayMesh(clay);
  expect(checkWatertight(mesh.indices, mesh.positions.length / 3).badEdges).toBe(0);
  expect(mesh.indices.length).toBeGreaterThan(0);
  expect(signedVolume(mesh)).toBeGreaterThan(0);
  let min = Infinity;
  for (let p = 1; p < mesh.positions.length; p += 3) min = Math.min(min, mesh.positions[p]);
  expect(min).toBeCloseTo(0, 6);
  const { nx, ny, nz, data } = toDense(clay);
  let edge = 0;
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    if (i === 0 || k === 0 || i === nx - 1 || j === ny - 1 || k === nz - 1) edge += data[i + nx * (j + ny * k)];
  }
  expect(edge).toBe(0);
}
/** the lump with a round bump of radius `r` mm stuck on its side at angle 0, height y */
function withBump(start: Clay, y: number, r: number): Clay {
  const d = toDense(start), R0 = outerR(start, 0, y);
  for (let k = 1; k < d.nz - 1; k++) for (let j = 1; j < d.ny - 1; j++) for (let i = 1; i < d.nx - 1; i++) {
    const dist = Math.hypot(sampleX(d, i) - R0, sampleY(d, j) - y, sampleZ(d, k));
    if (dist > r + 2 * d.cell) continue;
    const o = i + d.nx * (j + d.ny * k);
    d.data[o] = Math.max(d.data[o], densityOf(r - dist, d.cell));
  }
  fixBed(d);
  return fromDense(d);
}
/** a contact that starts well outside the form, then holds */
const approach = (kind: ClayContact['kind'], x: number, y: number, hold: number, dir?: [number, number]): Frame[] =>
  [[c('a', kind, x + 50, y, dir)], ...repeat([c('a', kind, x, y, dir)], hold)];

describe('smoothing', () => {
  const y = 35, R0 = outerR(lump, 0, y);

  it.each([0, 30])('evens out a bump under the pad and keeps the shape and the volume (wheel at %i rpm)', rpm => {
    const bumpy = withBump(lump, y, 5);
    expect(outerR(bumpy, 0, y) - R0).toBeGreaterThan(4.5);
    const { clay, all } = run(bumpy, approach('smooth', R0 + 3, y, 90), {}, rpm);
    expect(all.some(f => f.acting.has('a'))).toBe(true);
    expect(outerR(clay, 0, y) - R0).toBeLessThan(2); // the bump is mostly gone
    expect(Math.abs(clayVolume(clay) / clayVolume(bumpy) - 1)).toBeLessThan(0.004); // its clay went into the surface around it
    expect(Math.abs(outerR(clay, 180, y) - R0)).toBeLessThan(rpm ? 0.5 : 0.01); // the far side: untouched (stopped), or level with the rest
    expect(pieces(clay)).toBe(1);
    expectSound(clay);
  });

  it.each([0, 30])('never shrinks the form: 5 s of smoothing a smooth wall leaves it where it was (wheel at %i rpm)', rpm => {
    const { clay } = run(lump, approach('smooth', R0 + 2, y, 150), {}, rpm);
    // (under a pad held still on a round wall, at most the slight flat a finger would leave)
    for (const deg of [0, 90, 180, 270]) expect(Math.abs(outerR(clay, deg, y) - R0)).toBeLessThan(deg === 0 && !rpm ? 0.7 : 0.5);
    expect(Math.abs(clayVolume(clay) / clayVolume(lump) - 1)).toBeLessThan(0.003);
    expectSound(clay);
  });

  it.each([0, 30])('never thins a wall: 5 s on a cup wall, from outside and from inside (wheel at %i rpm)', rpm => {
    const cup = preset('cup', 'hollow');
    const wall = runsAt(cup, 0, 45).at(-1)!, t0 = wall[1] - wall[0];
    const outside = run(cup, approach('smooth', wall[1] + 2, 45, 150), {}, rpm).clay;
    // the inside: down through the opening, then out to the wall
    const inside = run(cup, [[c('a', 'smooth', 0, 130)], [c('a', 'smooth', 0, 45)], ...repeat([c('a', 'smooth', wall[0] - 2, 45)], 150)], {}, rpm).clay;
    for (const clay of [outside, inside]) {
      for (const deg of [0, 90, 180]) for (const h of [35, 45, 55]) {
        const runs = runsAt(clay, deg, h);
        expect(runs).toHaveLength(1); // no hole
        // a pad held still leaves the slight flat a finger would, on both faces: under 1 mm in
        // all, and never under the minimum wall (two cells)
        expect(runs[0][1] - runs[0][0]).toBeGreaterThan(Math.max(2 * CELL - 0.3, t0 - 1));
      }
      expect(pieces(clay)).toBe(1);
      expectSound(clay);
    }
  });

  it('a wall at the minimum thickness loses no clay to smoothing, even with a bump on it', () => {
    // a cup wall of exactly the minimum (two cells), with a bump: the bump may go, the wall stays
    const thin = clayFromShape(presetShape('cup', { wallMm: 2 * CELL, floorMm: 4, mode: 'hollow' }), PRINTERS.filament.minOpeningMm, CELL);
    const wall = runsAt(thin, 0, 45).at(-1)!;
    const { clay } = run(withBump(thin, 45, 4), approach('smooth', wall[1] + 2, 45, 150));
    for (const deg of [0, 20, 340]) for (const h of [41, 45, 49]) {
      const runs = runsAt(clay, deg, h);
      expect(runs).toHaveLength(1);
      expect(runs[0][1] - runs[0][0]).toBeGreaterThan(2 * CELL - 0.5 * CELL);
    }
    expectSound(clay);
  });

  it('a finger lying flat on the surface smooths; the same finger end on pushes a dent', () => {
    // the lump's wall is close to vertical at this height: a finger pointing up lies along it
    const flat = run(lump, approach('push', R0 - 2, y, 60, [0, 1])).clay;
    expect(Math.abs(outerR(flat, 0, y) - R0)).toBeLessThan(0.7);
    const tip = run(lump, approach('push', R0 - 2, y, 60, [-1, 0])).clay;
    expect(R0 - outerR(tip, 0, y)).toBeGreaterThan(2);
    // no direction given (the mouse): a tip
    expect(R0 - outerR(run(lump, approach('push', R0 - 2, y, 60)).clay, 0, y)).toBeGreaterThan(2);
    // a flat finger does smooth: a bump under it goes down
    const bumpy = withBump(lump, y, 5);
    expect(outerR(run(bumpy, approach('push', R0 + 3, y, 90, [0, 1])).clay, 0, y) - R0).toBeLessThan(2.5);
  });

  it('flat or not is decided at 30 degrees from the surface, with slack so it does not flicker', () => {
    const at = (deg: number): [number, number] => [-Math.sin((deg * Math.PI) / 180), Math.cos((deg * Math.PI) / 180)];
    const dent = (frames: Frame[]) => R0 - outerR(run(lump, frames).clay, 0, y);
    expect(dent(approach('push', R0 - 2, y, 60, at(20)))).toBeLessThan(0.7); // flat
    expect(dent(approach('push', R0 - 2, y, 60, at(50)))).toBeGreaterThan(2); // a tip
    // in between (36 degrees from upright, about 31 from the wall, which leans the same way)
    // a finger that was flat stays flat: 10 degrees of slack
    const from10 = (deg: number) => [[c('a', 'push', R0 + 50, y, at(10))], ...repeat([c('a', 'push', R0 + 1, y, at(10))], 5), ...repeat([c('a', 'push', R0 - 2, y, at(deg))], 60)];
    expect(dent(from10(36))).toBeLessThan(0.7);
    expect(dent(from10(55))).toBeGreaterThan(2); // past the slack it is a tip again
    // the angle is a setting
    expect(R0 - outerR(run(lump, approach('push', R0 - 2, y, 60, at(50)), { flatAngleDeg: 60 }).clay, 0, y)).toBeLessThan(0.7);
  });

  it('a flat hand smooths a wide band; an open hand end on still pushes', () => {
    const bumpy = withBump(withBump(lump, 27, 4), 43, 4);
    const R25 = outerR(lump, 0, 27), R45 = outerR(lump, 0, 43);
    // the palm's surface is its center here: within reach of the wall, hand pointing up
    const { clay } = run(bumpy, approach('palm', R0 + 3, y, 120, [0, 1]));
    expect(outerR(clay, 0, 27) - R25).toBeLessThan(2); // both bumps, 16 mm apart, under one palm
    expect(outerR(clay, 0, 43) - R45).toBeLessThan(2);
    expect(Math.abs(clayVolume(clay) / clayVolume(bumpy) - 1)).toBeLessThan(0.005);
    expectSound(clay);
    const pushed = run(lump, approach('palm', R0 + 16, y, 60, [-1, 0])).clay;
    expect(R0 - outerR(pushed, 0, y)).toBeGreaterThan(2);
    // pad or push is decided when the palm lands and holds until it lifts, whatever it reads after
    const landFlat: Frame[] = [[c('a', 'palm', R0 + 53, y, [0, 1])], ...repeat([c('a', 'palm', R0 + 3, y, [0, 1])], 5), ...repeat([c('a', 'palm', R0 + 3, y, [-1, 0])], 40)];
    expect(Math.abs(outerR(run(lump, landFlat).clay, 0, y) - R0)).toBeLessThan(1.2);
  });

  it('smoothing is faster at a higher speed setting, and does nothing away from the surface', () => {
    const bumpy = withBump(lump, y, 5);
    const left = (flatSmooth: number) => outerR(run(bumpy, approach('smooth', R0 + 3, y, 20), { flatSmooth }).clay, 0, y) - R0;
    expect(left(8)).toBeLessThan(left(2) - 0.5);
    const far = run(bumpy, approach('smooth', R0 + 5 + 12, y, 60));
    expect(claysEqual(far.clay, bumpy)).toBe(true);
    expect(far.last.acting.size).toBe(0);
  });
});

describe('squash', () => {
  const top = topAt(lump, 0, 0), R0 = outerR(lump, 0, 20);
  /** an open palm comes down over the axis to `to` mm, holds, then goes */
  const pressDown = (to: number, hold = 10, x = 0): Frame[] => {
    const path: Frame[] = [];
    for (let y = top + 60; y > to; y -= 2) path.push([c('p', 'palm', x, y)]);
    return [...path, ...repeat([c('p', 'palm', x, to)], hold), ...repeat([], 10)];
  };
  /** two open palms close in from the sides at height y to `gap` mm apart, hold, then go */
  const squeeze = (y: number, gap: number, hold = 10): Frame[] => {
    const path: Frame[] = [];
    for (let x = 60 + gap / 2; x > gap / 2; x -= 2) path.push([c('l', 'palm', -x, y), c('r', 'palm', x, y)]);
    return [...path, ...repeat([c('l', 'palm', -gap / 2, y), c('r', 'palm', gap / 2, y)], hold), ...repeat([], 10)];
  };

  it.each([0, 30])('a palm pressed down on the top makes the form shorter and wider, with the same clay (wheel at %i rpm)', rpm => {
    const frames = pressDown(45);
    const { clay, all } = run(lump, frames, {}, rpm);
    // while the palm presses the clay itself is untouched: the form is shown scaled
    const pressing = all.filter(f => f.squash);
    expect(pressing.length).toBeGreaterThan(10);
    expect(pressing.every(f => !f.changed)).toBe(true);
    for (let n = 1; n < pressing.length; n++) expect(pressing[n].squash!.y).toBeLessThanOrEqual(pressing[n - 1].squash!.y); // it only goes down
    expect(pressing.at(-1)!.squash!.y).toBeCloseTo(45 / top, 1);
    expect(pressing.at(-1)!.acting.has('p')).toBe(true);
    // when the palm goes, the clay is resampled once
    const baked = all.filter(f => f.baked);
    expect(baked).toHaveLength(1);
    expect(baked[0].changed).toBe(true);
    expect(all.at(-1)!.squash).toBeNull();
    const s = baked[0].baked!;
    expect(s.y).toBeCloseTo(45 / top, 1);
    expect(s.xz).toBeCloseTo(1 / Math.sqrt(s.y), 6);
    expect(Math.abs(topAt(clay, 0, 0) - 45)).toBeLessThan(1.5);
    expect(Math.abs(outerR(clay, 0, 20 * s.y) - R0 * s.xz)).toBeLessThan(1);
    expect(Math.abs(outerR(clay, 90, 20 * s.y) - R0 * s.xz)).toBeLessThan(1); // all round
    expect(Math.abs(clayVolume(clay) / clayVolume(lump) - 1)).toBeLessThan(0.02);
    expect(pieces(clay)).toBe(1);
    expectSound(clay);
  });

  it('two palms pressed in from the sides make it narrower and taller, with the same clay', () => {
    const y = 30, W = outerR(lump, 0, y) + outerR(lump, 180, y);
    const { clay, all } = run(lump, squeeze(y, W - 12));
    // palms placed for a squeeze never dent: nothing changes until they let go
    expect(all.filter(f => f.changed)).toHaveLength(1);
    const s = all.find(f => f.baked)!.baked!;
    expect(s.xz).toBeCloseTo((W - 12) / W, 1);
    expect(s.y).toBeCloseTo(s.xz ** -2, 6);
    expect(Math.abs(topAt(clay, 0, 0) - top * s.y)).toBeLessThan(2);
    expect(Math.abs(outerR(clay, 0, 20 * s.y) - R0 * s.xz)).toBeLessThan(1);
    expect(Math.abs(clayVolume(clay) / clayVolume(lump) - 1)).toBeLessThan(0.02);
    expect(pieces(clay)).toBe(1);
    expectSound(clay);
  });

  it('how much of the volume is kept is a setting', () => {
    const none = run(lump, pressDown(45), { squashVolume: 0 }).clay;
    expect(Math.abs(outerR(none, 0, 12) - outerR(lump, 0, 12 * top / 45))).toBeLessThan(1); // shorter, no wider
    expect(clayVolume(none) / clayVolume(lump)).toBeLessThan(0.7);
    const half = run(lump, pressDown(45), { squashVolume: 0.5 }).all.find(f => f.baked)!.baked!;
    expect(half.xz).toBeCloseTo(half.y ** -0.25, 6);
    expect(squashScale('squeeze', 0.8, 1)).toEqual({ y: 0.8 ** -2, xz: 0.8 });
  });

  it('follows the palm no faster than the squash speed, and one squash goes no further than half', () => {
    const fast: Frame[] = [[c('p', 'palm', 0, top + 60)], [c('p', 'palm', 0, top + 2)], ...repeat([c('p', 'palm', 0, top - 12)], 3)];
    const { all } = run(lump, fast, { squashSpeed: 60 });
    expect(all.at(-1)!.squash!.y).toBeGreaterThan(1 - (3 * 60 * DT) / top - 0.002); // 60 mm/s for 3 frames
    expect(all.at(-1)!.squash!.y).toBeLessThan(1);
    const deep = run(lump, pressDown(8, 30));
    expect(deep.all.find(f => f.baked)!.baked!.y).toBeCloseTo(SQUASH_MIN, 6);
    expectSound(deep.clay);
  });

  it('lifting the palm lets go; pressing again goes on from the new shape', () => {
    const once = pressDown(50, 4);
    const lifted: Frame[] = [];
    for (let y = 50; y <= 80; y += 5) lifted.push([c('p', 'palm', 0, y)]);
    const again: Frame[] = [];
    for (let y = 80; y > 40; y -= 2) again.push([c('p', 'palm', 0, y)]);
    const { clay, all } = run(lump, [...once.slice(0, -10), ...lifted, ...again, ...repeat([c('p', 'palm', 0, 40)], 4), ...repeat([], 10)]);
    expect(all.filter(f => f.baked)).toHaveLength(2);
    expect(Math.abs(topAt(clay, 0, 0) - 40)).toBeLessThan(1.5);
    expect(Math.abs(clayVolume(clay) / clayVolume(lump) - 1)).toBeLessThan(0.03);
    expectSound(clay);
  });

  it('a palm resting over the top, or one that comes in from the side, does not squash or dent', () => {
    // the palm's 22 mm reach overlaps the top, but its center stays above it
    const hover = run(lump, [...pressDown(top + 6).slice(0, -10), ...repeat([c('p', 'palm', 0, top + 6)], 40)]);
    expect(claysEqual(hover.clay, lump)).toBe(true);
    expect(hover.all.some(f => f.squash || f.baked)).toBe(false);
    // from the side, just under the top edge: a palm push as before, not a squash
    const side: Frame[] = [];
    for (let x = 90; x > 20; x -= 2) side.push([c('p', 'palm', x, top - 6)]);
    const r = run(lump, side);
    expect(r.all.some(f => f.squash || f.baked)).toBe(false);
  });

  it('one palm on the side still pushes; fingers do nothing while a squash is on', () => {
    const y = 30, R = outerR(lump, 0, y);
    const one: Frame[] = [];
    for (let x = R + 60; x > R + 14; x -= 2) one.push([c('r', 'palm', x, y)]);
    const pushed = run(lump, [...one, ...repeat([c('r', 'palm', R + 14, y)], 40)]);
    expect(R - outerR(pushed.clay, 0, y)).toBeGreaterThan(2);
    // a finger pressed into the side during a squash leaves no dent of its own
    const down = pressDown(50, 30).slice(0, -10);
    const withFinger = down.map((f, n) => (n > down.length - 25 ? [...f, c('f', 'push', n === down.length - 24 ? 90 : R - 4, 20)] : f));
    const a = run(lump, [...withFinger, ...repeat([], 10)]).clay, b = run(lump, [...down, ...repeat([], 10)]).clay;
    expect(claysEqual(a, b)).toBe(true);
  });

  it('a wide form stops widening at the edge of the working volume', () => {
    // 70 mm radius at the rim, 80 mm of room; walls of four cells, so they survive the stretch
    const bowl = clayFromShape(presetShape('bowl', { wallMm: 4 * CELL, floorMm: 4 * CELL, mode: 'hollow' }), PRINTERS.filament.minOpeningMm, CELL);
    const rim = topAt(bowl, 0, 66);
    expect(rim).toBeGreaterThan(55);
    const frames: Frame[] = [];
    for (let y = rim + 60; y > rim - 30; y -= 2) frames.push([c('p', 'palm', 66, y)]);
    const { clay, all } = run(bowl, [...frames, ...repeat([], 10)]);
    const s = all.find(f => f.baked)!.baked!;
    expect(s.xz).toBeLessThan(77 / 70 + 0.01);
    expect(s.y).toBeGreaterThan(SQUASH_MIN);
    expectSound(clay); // nothing reached the edge
    expect(Math.abs(clayVolume(clay) / clayVolume(bowl) - 1)).toBeLessThan(0.04);
  });

  it.each([1, 2, 3, 4, 5, 6])('random squashes and squeezes #%i keep a hollow cup one valid solid', seed => {
    let x = seed * 104729;
    const rnd = () => ((x = (x * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    // walls of four cells: a squash thins them, and under two cells the grid can't hold them
    let clay = clayFromShape(presetShape(seed % 2 ? 'cup' : 'vase', { wallMm: 4 * CELL, floorMm: 4 * CELL, mode: 'hollow' }), PRINTERS.filament.minOpeningMm, CELL);
    const v0 = clayVolume(clay);
    const memory: ClayMemory = new Map();
    let bakes = 0;
    for (let round = 0; round < 3; round++) {
      // the rim: the highest clay, and how far out it is
      let h = 0, xr = 0;
      for (let r = 2; r < 78; r += 1) { const t = topAt(clay, 0, r); if (t > h) { h = t; xr = r; } }
      const rpm = rnd() < 0.5 ? 30 : 0;
      let frames: Frame[];
      if (rnd() < 0.5) {
        const to = h * (0.65 + rnd() * 0.3);
        frames = [];
        for (let y = h + 50; y > to; y -= 3) frames.push([c(`p${round}`, 'palm', xr, y)]);
        frames.push(...repeat([c(`p${round}`, 'palm', xr, to)], 5), ...repeat([], 10));
      } else {
        const y = h * (0.3 + rnd() * 0.4), W = outerR(clay, 0, y) + outerR(clay, 180, y), gap = W * (0.75 + rnd() * 0.2);
        frames = [];
        for (let d = 60 + gap / 2; d > gap / 2; d -= 3) frames.push([c(`l${round}`, 'palm', -d, y), c(`r${round}`, 'palm', d, y)]);
        frames.push(...repeat([c(`l${round}`, 'palm', -gap / 2, y), c(`r${round}`, 'palm', gap / 2, y)], 5), ...repeat([], 10));
      }
      const r = run(clay, frames, {}, rpm, memory);
      // (none when the form already fills the working volume: a vase can't be squeezed taller than it)
      expect(r.all.filter(f => f.baked).length).toBeLessThanOrEqual(1);
      bakes += r.all.filter(f => f.baked).length;
      clay = r.clay;
      expectSound(clay);
      expect(pieces(clay)).toBe(1);
    }
    expect(bakes).toBeGreaterThanOrEqual(2);
    expect(Math.abs(clayVolume(clay) / v0 - 1)).toBeLessThan(0.06);
  });
});

describe('at the app’s cell size', () => {
  it('the working grid is 1 mm', () => expect(CELL_MM).toBe(1));

  it('smoothing a bump and squashing the lump work the same at 1 mm cells', () => {
    const fine = preset('lump', 'solid', 1), y = 35, R = outerR(fine, 0, y);
    const bumpy = withBump(fine, y, 4);
    const smoothed = run(bumpy, approach('smooth', R + 2.5, y, 90)).clay;
    expect(outerR(smoothed, 0, y) - R).toBeLessThan(2);
    expect(Math.abs(clayVolume(smoothed) / clayVolume(bumpy) - 1)).toBeLessThan(0.004);
    expectSound(smoothed);
    const h = topAt(fine, 0, 0), frames: Frame[] = [];
    for (let py = h + 60; py > 45; py -= 2) frames.push([c('p', 'palm', 0, py)]);
    const squashed = run(fine, [...frames, ...repeat([c('p', 'palm', 0, 45)], 5), ...repeat([], 10)]).clay;
    expect(Math.abs(topAt(squashed, 0, 0) - 45)).toBeLessThan(1);
    expect(Math.abs(clayVolume(squashed) / clayVolume(fine) - 1)).toBeLessThan(0.015);
    expect(pieces(squashed)).toBe(1);
    expectSound(squashed);
  });
});
