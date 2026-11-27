// Free-form clay: the grid, its surface mesh, and the sculpting tools.
import { describe, expect, it } from 'vitest';
import {
  CLAY_FORGET_MS, PRESETS, PRINTERS, bounds, checkWatertight, clayBounds, clayFromShape, clayMesh, clayVolume, claysEqual, cloneClay,
  densityAt, emptyClay, insideClay, meshClay, outlineVolume, presetShape, sculpt, shapeOutline, signedVolume, toDense,
  type Clay, type ClayContact, type ClayMemory, type ClayParams, type PresetId,
} from '../src/geometry';

const P: ClayParams = { strength: 3, fingerMm: 7, scoopMm: 9, palmMm: 22, grabMm: 16, volume: 0, smooth: 0 };
const DT = 1 / 30;
const printer = PRINTERS.filament;
/** The tool tests run on 2 mm cells, 8 times fewer samples than the app's 1 mm, to stay
 *  fast; the tools work in mm and cells alike. CLAY_CELL=1 runs them all at the app's size
 *  (slow), and the last block here always does. */
const CELL = Number(process.env.CLAY_CELL ?? 2);
const SLOW = CELL < 2 ? 12 : 1;
const preset = (id: PresetId, mode: 'solid' | 'hollow' = 'solid', cell = CELL) =>
  clayFromShape(presetShape(id, { wallMm: 4, floorMm: 4, mode }), printer.minOpeningMm, cell);
const lump = preset('lump'); // 70 mm tall, about 35 mm radius at mid height

type Frame = ClayContact[];
/** Run frames of contacts on a copy. `rpm` spins the wheel; 0 leaves it stopped. */
function run(start: Clay, frames: Frame[], params: Partial<ClayParams> = {}, rpm = 0, memory: ClayMemory = new Map()) {
  const clay = cloneClay(start);
  let angle = 0, t = 0, last, snapshots = 0;
  for (const contacts of frames) {
    const prevAngle = angle;
    angle = (angle + (rpm * 2 * Math.PI / 60) * DT) % (2 * Math.PI);
    last = sculpt(clay, contacts, memory, { dt: DT, nowMs: t, angle, prevAngle, params: { ...P, ...params }, beforeChange: () => snapshots++ });
    t += DT * 1000;
  }
  return { clay, last: last!, memory, snapshots };
}
const c = (id: string, kind: ClayContact['kind'], x: number, y: number): ClayContact => ({ id, kind, x, y });
const repeat = <T,>(f: T, k: number): T[] => Array.from({ length: k }, () => f);
/** a contact that starts outside the form, then holds at x */
const approach = (kind: ClayContact['kind'], x: number, y: number, hold: number): Frame[] =>
  [[c('a', kind, x + 50, y)], ...repeat([c('a', kind, x, y)], hold)];
/** is there clay at this angle around the axis (degrees), radius and height? */
const clayAt = (clay: Clay, deg: number, r: number, y: number) =>
  insideClay(clay, r * Math.cos((deg * Math.PI) / 180), y, r * Math.sin((deg * Math.PI) / 180));

function expectSound(clay: Clay) {
  const mesh = clayMesh(clay);
  const w = checkWatertight(mesh.indices, mesh.positions.length / 3);
  expect(w.badEdges).toBe(0);
  expect(mesh.indices.length).toBeGreaterThan(0);
  expect(signedVolume(mesh)).toBeGreaterThan(0);
  return mesh;
}

describe('clay grid', () => {
  it.each(Object.keys(PRESETS) as PresetId[])('preset %s becomes clay of the right size, sitting on the bed', id => {
    const shape = presetShape(id, { wallMm: 4, floorMm: 4, mode: 'solid' });
    const clay = clayFromShape(shape, printer.minOpeningMm, CELL);
    const mesh = expectSound(clay);
    const b = bounds(mesh.positions);
    expect(b.min[1]).toBeCloseTo(0, 6);
    expect(b.max[1]).toBeCloseTo(shape.heightMm, 0);
    expect(b.width).toBeCloseTo(2 * Math.max(...shape.radii), 0);
    // the mesh, the grid and the exact solid of revolution agree on the volume
    const exact = outlineVolume(shapeOutline(shape, printer.minOpeningMm));
    expect(Math.abs(signedVolume(mesh) / exact - 1)).toBeLessThan(0.03);
    expect(Math.abs(clayVolume(clay) / exact - 1)).toBeLessThan(0.03);
  });

  it('a hollow preset is open at the top with clay only in its wall and floor', () => {
    const cup = preset('cup', 'hollow');
    expect(insideClay(cup, 0, 50, 0)).toBe(false); // the inside is air
    expect(insideClay(cup, 0, 2, 0)).toBe(true); // the floor
    expect(insideClay(cup, 31, 45, 0)).toBe(true); // the wall
    expectSound(cup);
  });

  it('the outermost samples are always air, and stay air while sculpting', () => {
    const r = run(lump, [[c('a', 'grab', 30, 60)], ...Array.from({ length: 80 }, (_, k) => [c('a', 'grab', 30 + k * 2, 60 + k * 3)])]).clay;
    const { nx, ny, nz, data } = toDense(r), was = toDense(lump).data;
    let edge = 0, bed = 0;
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      if (i === 0 || k === 0 || i === nx - 1 || j === ny - 1 || k === nz - 1) edge += data[i + nx * (j + ny * k)];
      else if (j === 0 && data[i + nx * (j + ny * k)] !== was[i + nx * (j + ny * k)]) bed++; // under the bed: untouched, air
    }
    expect(edge).toBe(0);
    expect(bed).toBe(0);
    expectSound(r);
  });

  it('reports its extent, and meshes a part of the grid on request', () => {
    const b = clayBounds(lump)!;
    expect(b.min[1]).toBe(0);
    expect(b.max[1]).toBeGreaterThan(68);
    expect(clayBounds(emptyClay())).toBeNull();
    const part = meshClay(lump, { i0: 0, j0: 0, k0: 0, i1: 80 / CELL, j1: 40 / CELL, k1: 80 / CELL });
    expect(part.indices.length).toBeGreaterThan(0);
    expect(part.indices.length).toBeLessThan(meshClay(lump).indices.length / 4);
  });

  it('surface normals point outward', () => {
    const mesh = meshClay(lump, undefined, true), n = mesh.normals!;
    let outward = 0, sides = 0;
    for (let p = 0; p < mesh.positions.length; p += 3) {
      const y = mesh.positions[p + 1];
      if (y < 15 || y > 45) continue; // the side wall
      sides++;
      if (n[p] * mesh.positions[p] + n[p + 2] * mesh.positions[p + 2] > 0) outward++;
    }
    expect(outward).toBe(sides);
  });
});

/** Clay along a line out from the axis at this angle (degrees) and height: [from, to] mm of
 *  each stretch of clay, outermost last. */
function runsAt(clay: Clay, deg: number, y: number): [number, number][] {
  const out: [number, number][] = [];
  let start: number | null = null;
  for (let r = 0; r <= 80; r += 0.25) {
    const inside = clayAt(clay, deg, r, y);
    if (inside && start === null) start = r;
    if (!inside && start !== null) { out.push([start, r]); start = null; }
  }
  return out;
}
const outerR = (clay: Clay, deg: number, y: number) => runsAt(clay, deg, y).at(-1)?.[1] ?? 0;
/** clay in one connected piece (6-neighbor flood fill over inside samples) */
function pieces(clay: Clay): number {
  const { nx, ny, nz, data } = toDense(clay), seen = new Uint8Array(data.length);
  let count = 0;
  for (let s = 0; s < data.length; s++) {
    if (data[s] <= 127.5 || seen[s]) continue;
    count++;
    const stack = [s];
    seen[s] = 1;
    while (stack.length) {
      const o = stack.pop()!;
      for (const d of [1, -1, nx, -nx, nx * ny, -nx * ny]) {
        const q = o + d;
        if (q >= 0 && q < data.length && !seen[q] && data[q] > 127.5) { seen[q] = 1; stack.push(q); }
      }
    }
  }
  void nz;
  return count;
}
/** every vertex near the bed is on it: the base is flat */
function flatBase(clay: Clay) {
  const m = clayMesh(clay);
  let min = Infinity;
  for (let p = 1; p < m.positions.length; p += 3) min = Math.min(min, m.positions[p]);
  expect(min).toBeCloseTo(0, 6); // on the bed, never below it
}
/** the highest clay straight up at this radius and angle */
const topAt = (clay: Clay, deg: number, r: number) => { let t = 0; for (let y = 0; y < 200; y += 0.25) if (clayAt(clay, deg, r, y)) t = y; return t; };

describe('sculpting: push moves clay, it never deletes it', () => {
  it('a finger from outside dents the stopped form only where it touches', () => {
    const R0 = outerR(lump, 0, 35);
    const { clay, last, snapshots } = run(lump, approach('push', R0 - 4, 35, 90));
    expect(last.states.get('a')).toBe('free');
    expect(outerR(clay, 0, 35)).toBeLessThan(R0 - 2.5); // dented here
    for (const deg of [90, 180, 270]) expect(outerR(clay, deg, 35)).toBeGreaterThan(R0 - 0.6); // not on the other sides
    expect(outerR(clay, 0, 8)).toBeGreaterThan(outerR(lump, 0, 8) - 0.6); // nor near the base
    expect(snapshots).toBeGreaterThan(0); // told before the first change of a frame, for the undo snapshot
    expectSound(clay);
    expect(pieces(clay)).toBe(1);
  });

  it('keeping volume, the clay pushed in comes back up around the dent', () => {
    const R0 = outerR(lump, 0, 35);
    const lost = run(lump, approach('push', R0 - 4, 35, 90), { volume: 0 }).clay;
    const kept = run(lump, approach('push', R0 - 4, 35, 90), { volume: 1 }).clay;
    expect(clayVolume(lost)).toBeLessThan(clayVolume(lump) - 300);
    expect(Math.abs(clayVolume(kept) / clayVolume(lump) - 1)).toBeLessThan(0.01);
    expectSound(kept);
  });

  it('a thin wall bends in as a whole: no holes, no thinning, while spinning for many turns', () => {
    const bowl = preset('bowl', 'hollow');
    const y = 35, R0 = outerR(bowl, 0, y);
    const wall0 = (([a, b]) => b - a)(runsAt(bowl, 0, y).at(-1)!);
    // a finger coming in from outside over 3 s, then holding 4 mm in, for 15 turns
    const path: Frame[] = [];
    for (let k = 0; k < 900; k++) path.push([c('a', 'push', Math.max(R0 - 4, R0 + 12 - k / 5.6), y)]);
    const { clay } = run(bowl, path, { volume: 0.6, smooth: 1.5 }, 30);
    for (const deg of [0, 72, 144, 216, 288]) {
      const runs = runsAt(clay, deg, y);
      expect(runs).toHaveLength(1); // one wall, not torn
      const [a, b] = runs[0];
      expect(b).toBeLessThan(R0 - 3); // pushed in
      expect(b - a).toBeGreaterThan(Math.min(wall0, 4) - 0.6); // and still as thick
    }
    expect(pieces(clay)).toBe(1);
    expect(insideClay(clay, 0, 50, 0)).toBe(false); // still open inside
    expectSound(clay);
  }, 20_000 * SLOW); // 30 s of throwing, 900 frames

  it.each([10, 20])('a finger pressed through a thin wall leaves the wall bent, not holed or pushed back (strength %s)', strength => {
    const cup = preset('cup', 'hollow');
    const y = 45, R0 = outerR(cup, 0, y);
    const path: Frame[] = [];
    // 45 mm/s on into the cup, 26 mm past the wall
    for (let k = 0; k < 24; k++) path.push([c('a', 'push', R0 + 10 - k * 1.5, y)]);
    const through = run(cup, [...path, ...repeat([c('a', 'push', R0 - 26, y)], 90)], { strength, volume: 0.6, smooth: 1.5 }).clay;
    const runs = runsAt(through, 0, y);
    expect(runs).toHaveLength(1);
    expect(runs[0][1]).toBeLessThan(R0 - 1); // bent in
    expect(runs[0][1] - runs[0][0]).toBeGreaterThan(1.7 * CELL); // the minimum wall: two cells // not thinned
    expect(pieces(through)).toBe(1);
    expectSound(through);
  });

  it('pushing near the base keeps the base flat on the bed', () => {
    const R0 = outerR(lump, 0, 4);
    const { clay } = run(lump, approach('push', R0 - 4, 4, 300), { volume: 0.6 }, 30);
    expect(outerR(clay, 0, 4)).toBeLessThan(R0 - 1);
    flatBase(clay);
    expectSound(clay);
  });

  it('works from the left side too', () => {
    const R0 = outerR(lump, 180, 35);
    const { clay } = run(lump, [[c('a', 'push', -80, 35)], ...repeat([c('a', 'push', -(R0 - 4), 35)], 90)]);
    expect(outerR(clay, 180, 35)).toBeLessThan(R0 - 2.5);
    expect(outerR(clay, 0, 35)).toBeGreaterThan(R0 - 0.6);
  });
});

/** Run contacts given as a function of time, sampled like hand tracking: they change only
 *  `trackHz` times a second and hold in between, while frames run at `fps`. Stopped wheel. */
function sampled(start: Clay, at: (t: number) => Frame, trackHz: number, fps: number, seconds: number, params: Partial<ClayParams> = {}) {
  const clay = cloneClay(start), memory: ClayMemory = new Map(), dt = 1 / fps;
  let contacts = at(0), lastSample = 0, acting = 0, frames = 0, skippedAfterTouch = 0;
  for (let f = 0; f * dt < seconds; f++) {
    const t = f * dt;
    if (t - lastSample >= 1 / trackHz - 1e-9) { lastSample = t; contacts = at(t); }
    const r = sculpt(clay, contacts, memory, { dt, nowMs: t * 1000, angle: 0, prevAngle: 0, params: { ...P, ...params } });
    frames++;
    if (r.acting.size) acting++;
    else if (acting > 0) skippedAfterTouch++;
  }
  return { clay, acting, frames, skippedAfterTouch };
}

/** The app's default strength (src/app/tuning.ts): the clay keeps up with a hand. */
const FEEL: Partial<ClayParams> = { strength: 20, volume: 0.6, smooth: 1.5 };

describe('throwing: on the spinning wheel it behaves like a potter\'s wheel', () => {
  const squeeze = (R: number, y: number, depth: number, frames: number) => [[c('l', 'push', -(R + 12), y), c('r', 'push', R + 12, y)],
    ...Array.from({ length: frames }, (_, k) => { const x = Math.max(R - depth, R + 12 - 1.5 * (k + 1)); return [c('l', 'push', -x, y), c('r', 'push', x, y)]; })];

  it('a push shapes the whole ring at once, evenly, not a groove that goes round', () => {
    const R0 = outerR(lump, 0, 35);
    // a sixth of a turn after the finger arrives, 4 mm in
    const { clay } = run(lump, approach('push', R0 - 4, 35, 10), FEEL, 30);
    const dents = [0, 60, 120, 180, 240, 300].map(d => R0 - outerR(clay, d, 35));
    expect(Math.min(...dents)).toBeGreaterThan(2);
    expect(Math.max(...dents) - Math.min(...dents)).toBeLessThan(0.6);
    expectSound(clay);
  });

  it('squeezing with both hands cones the form up: narrower, taller, the same clay', () => {
    const R0 = outerR(lump, 0, 30), top0 = topAt(lump, 0, 0);
    const { clay } = run(lump, squeeze(R0, 30, 10, 60), FEEL, 30);
    expect(outerR(clay, 90, 30)).toBeLessThan(R0 - 8);
    expect(topAt(clay, 0, 0)).toBeGreaterThan(top0 + 5);
    expect(Math.abs(clayVolume(clay) / clayVolume(lump) - 1)).toBeLessThan(0.01);
    flatBase(clay);
    expectSound(clay);
  });

  it('pushing a cup wall in collars it: the rim rises, the wall stays whole and as thick', () => {
    const cup = preset('cup', 'hollow');
    const R0 = outerR(cup, 0, 60), rim0 = topAt(cup, 0, R0 - 2);
    const { clay } = run(cup, squeeze(R0, 60, 6, 80), FEEL, 30);
    expect(outerR(clay, 45, 60)).toBeLessThan(R0 - 5); // narrowed
    expect(Math.max(...[0, 4, 8].map(d => topAt(clay, 0, R0 - 2 - d)))).toBeGreaterThan(rim0 + 0.3); // taller (the rest of the displaced clay thickens the wall; the volume check below holds)
    for (const deg of [0, 90, 180]) {
      const runs = runsAt(clay, deg, 60);
      expect(runs).toHaveLength(1);
      expect(runs[0][1] - runs[0][0]).toBeGreaterThan(3.5);
    }
    expect(Math.abs(clayVolume(clay) / clayVolume(cup) - 1)).toBeLessThan(0.05);
    expect(pieces(clay)).toBe(1);
    expectSound(clay);
  });

  it('pressing down at the center opens the lump, and the clay rises around the opening', () => {
    const top0 = topAt(lump, 0, 0), rim0 = topAt(lump, 0, 15);
    const frames: Frame[] = [[c('a', 'push', 0.5, top0 + 12)], ...Array.from({ length: 60 }, (_, k) => [c('a', 'push', 0.5, Math.max(top0 - 25, top0 + 10 - 1.5 * k))])];
    const { clay } = run(lump, frames, FEEL, 30);
    expect(topAt(clay, 0, 0)).toBeLessThan(top0 - 20); // opened
    expect(topAt(clay, 0, 15)).toBeGreaterThanOrEqual(rim0); // the clay went up around it, not away
    expect(Math.abs(clayVolume(clay) / clayVolume(lump) - 1)).toBeLessThan(0.01);
    expectSound(clay);
  });

  it('on a slow wheel (under 10 rpm) a touch still sweeps an arc, not the whole ring', () => {
    const R0 = outerR(lump, 0, 35);
    const { clay } = run(lump, approach('push', R0 - 4, 35, 15), FEEL, 5); // half a second at 5 rpm: 15 degrees
    expect(R0 - outerR(clay, 0, 35)).toBeGreaterThan(2);
    expect(R0 - outerR(clay, 180, 35)).toBeLessThan(0.3);
  });
});

describe('sculpting: it feels like clay (the default strength)', () => {
  it('on a spinning form, a fingertip held in cuts most of its depth on the first pass and all of it within two turns', () => {
    const R0 = outerR(lump, 0, 35);
    // in from outside at 60 mm/s to 10 mm past the surface, then held: 30 rpm, 2 s a turn
    const path = (frames: number) => [[c('a', 'push', R0 + 10, 35)], ...Array.from({ length: frames }, (_, k) => [c('a', 'push', Math.max(R0 - 10, R0 + 10 - 2 * k), 35)])];
    const ring = (clay: Clay) => [0, 45, 90, 135, 180, 225, 270, 315].map(d => R0 - outerR(clay, d, 35));
    const half = ring(run(lump, path(40), FEEL, 30).clay); // about half a turn after touching
    expect(Math.max(...half)).toBeGreaterThan(5);
    const two = run(lump, path(140), FEEL, 30).clay;
    for (const d of ring(two)) expect(d).toBeGreaterThan(8);
    expectSound(two);
  });

  it('the clay ends where the fingertip is: a light touch leaves a shallow groove, a near miss nothing', () => {
    const R0 = outerR(lump, 0, 35);
    const light = run(lump, approach('push', R0 - 1, 35, 60), FEEL, 30).clay; // 1 mm in, one turn
    const dents = [0, 90, 180, 270].map(d => R0 - outerR(light, d, 35));
    for (const d of dents) { expect(d).toBeGreaterThan(0.8); expect(d).toBeLessThan(4); }
    // 3 mm outside the surface: no force field around the finger
    const near = run(lump, approach('push', R0 + 3, 35, 60), FEEL, 30).clay;
    expect(claysEqual(near, lump)).toBe(true);
  });

  it('an open palm presses the top down over a fraction of a second, not all at once', () => {
    const top = topAt(lump, 0, 0);
    // the palm comes down to 8 mm into the top (its 22 mm radius reaches 30 mm below its center)
    const path: Frame[] = [[c('a', 'palm', 0, 150)]];
    for (let y = 140; y >= top + 14; y -= 4) path.push([c('a', 'palm', 0, y)]);
    const after = (frames: number) => topAt(run(lump, [...path, ...repeat([c('a', 'palm', 0, top + 14)], frames)], FEEL).clay, 0, 0);
    const [arrived, eighth, two] = [0, 4, 60].map(f => top - after(f));
    expect(arrived).toBeLessThan(5); // not all at once on arrival (8 mm reach)
    expect(eighth).toBeGreaterThan(arrived); // it keeps giving
    expect(two).toBeGreaterThan(7); // and gets there
    expect(two).toBeLessThan(9);
  });

  it('on a stopped form, the dent follows a finger pressing in at 60 mm/s within a few mm', () => {
    const R0 = outerR(lump, 0, 35);
    const frames: Frame[] = [[c('a', 'push', R0 + 10, 35)], ...Array.from({ length: 10 }, (_, k) => [c('a', 'push', R0 + 8 - 2 * k, 35)])];
    const { clay } = run(lump, frames, FEEL); // the tip ends 10 mm in
    expect(outerR(clay, 0, 35)).toBeLessThan(R0 - 10 + 4);
    expect(outerR(clay, 0, 35)).toBeGreaterThan(R0 - 10 - 2); // and not past the tip
  });
});

describe('sculpting: the tracking rate', () => {
  it('a slow press keeps acting between tracking samples (9 Hz tracking, 60 fps)', () => {
    const R0 = outerR(lump, 0, 35);
    // in from 10 mm outside at 40 mm/s to 6 mm past the surface, then hold
    const r = sampled(lump, t => [c('a', 'push', Math.max(R0 - 6, R0 + 10 - 40 * t), 35)], 9, 60, 1);
    // touching from about 0.2 s on (the tip reaches the clay): it acts on every frame after that
    expect(r.acting / r.frames).toBeGreaterThan(0.7);
    // and after the first touch, it never skips a frame
    const touched = sampled(lump, t => [c('a', 'push', Math.max(R0 - 6, R0 + 10 - 40 * t), 35)], 9, 60, 1);
    expect(touched.skippedAfterTouch).toBe(0);
  });
});

describe('sculpting: hands passing in front of the form do nothing', () => {
  it('a hand first seen in front of the form is ignored until it has been outside', () => {
    const r = run(lump, repeat([c('a', 'push', 10, 35)], 20));
    expect(r.last.states.get('a')).toBe('idle');
    expect(claysEqual(r.clay, lump)).toBe(true);
    const R0 = outerR(lump, 0, 35);
    const again = run(r.clay, [[c('a', 'push', 60, 35)], ...repeat([c('a', 'push', R0 - 4, 35)], 30)], {}, 0, r.memory);
    expect(claysEqual(again.clay, lump)).toBe(false);
    // after a long dropout it is new again
    const mem: ClayMemory = new Map();
    const o = { dt: DT, angle: 0, prevAngle: 0, params: P };
    sculpt(cloneClay(lump), [c('a', 'push', 60, 35)], mem, { ...o, nowMs: 0 });
    expect(sculpt(cloneClay(lump), [c('a', 'push', 10, 35)], mem, { ...o, nowMs: 2 * CLAY_FORGET_MS }).states.get('a')).toBe('idle');
  });

  it('a hand sweeping across the front of the form, from one side to the other, leaves no mark', () => {
    for (const rpm of [0, 30]) for (const strength of [3, 20]) {
      const sweep: Frame[] = [];
      for (let x = 90; x >= -90; x -= 9) sweep.push(['8', '12', '16', '4'].map((k, n) => c(`right-${k}`, 'push', x + n * 4, 20 + n * 10)));
      const { clay } = run(lump, sweep, { strength }, rpm); // 20 frames, 270 mm/s across
      expect(Math.abs(clayVolume(clay) - clayVolume(lump))).toBeLessThan(20);
      for (const deg of [0, 90, 180, 270]) expect(outerR(clay, deg, 35)).toBeGreaterThan(outerR(lump, deg, 35) - 0.6);
    }
  });

  it('at a low tracking rate, a hand sweeping past still leaves no mark while it holds between samples', () => {
    // 9 Hz tracking, 60 fps: the hand jumps 30 mm every 111 ms and holds still in between
    for (const strength of [3, 20]) {
      const { clay } = sampled(lump, t => [c('a', 'push', 90 - 270 * t, 35)], 9, 60, 0.7, { strength });
      expect(claysEqual(clay, lump)).toBe(true);
    }
  });

  it('a pushing finger stays engaged as it presses in, but one that ends up far inside stops until it leaves', () => {
    const R0 = outerR(lump, 0, 35);
    // pressing 15 mm in at 45 mm/s: it keeps shaping all the way (the clay is catching up)
    const pressing = run(lump, [[c('a', 'push', 80, 35)], ...Array.from({ length: 11 }, (_, k) => [c('a', 'push', R0 - k * 1.5, 35)])]);
    expect(pressing.last.acting.has('a')).toBe(true);
    // in at 150 mm/s to 40 mm past the surface: far deeper than the clay can follow, so it is
    // a hand in front of the form, not a finger in the clay
    const r = run(lump, [[c('a', 'push', 80, 35)], ...Array.from({ length: 10 }, (_, k) => [c('a', 'push', R0 - k * 5, 35)])]);
    expect(r.last.states.get('a')).toBe('idle');
  });
});

describe('sculpting: scoop, grab, palm', () => {
  it('a curled hand reaching down into the top scoops out a hollow and leaves a floor', () => {
    const path: Frame[] = [[c('a', 'scoop', 0, 110)]];
    for (let y = 100; y >= 4; y -= 1) path.push([c('a', 'scoop', 0, y)]);
    const { clay } = run(lump, [...path, ...repeat([c('a', 'scoop', 0, 4)], 60)]);
    expect(insideClay(clay, 0, 50, 0)).toBe(false); // dug out
    expect(clayVolume(clay)).toBeLessThan(clayVolume(lump) - 3000); // removed, not pushed aside
    expect(insideClay(clay, 0, 0.75 * CELL, 0)).toBe(true); // a floor at least the minimum wall (two cells) thick
    expect(insideClay(clay, 0, 1.5 * CELL, 0)).toBe(true);
    expect(pieces(clay)).toBe(1);
    expectSound(clay);
  });

  it('a scoop never digs through a thin wall', () => {
    const cup = preset('cup', 'hollow');
    const y = 45, wall = runsAt(cup, 0, y).at(-1)!;
    // inside the cup, scraping outward against the wall
    const path: Frame[] = [[c('a', 'scoop', 0, 120)], [c('a', 'scoop', 0, 80)], [c('a', 'scoop', 10, y)]];
    for (let k = 0; k < 120; k++) path.push([c('a', 'scoop', wall[0] - 4 + (k % 10) * 0.6, y)]);
    const { clay } = run(cup, path, { strength: 10 });
    const runs = runsAt(clay, 0, y);
    expect(runs).toHaveLength(1);
    expect(runs[0][1] - runs[0][0]).toBeGreaterThan(1.7 * CELL); // the minimum wall: two cells
    expect(pieces(clay)).toBe(1);
  });

  it('a pinch on the surface pulls the clay out with it, a little at a time', () => {
    const R0 = outerR(lump, 0, 35);
    const path: Frame[] = [[c('a', 'grab', R0 - 1, 35)]];
    for (let k = 1; k <= 60; k++) path.push([c('a', 'grab', R0 - 1 + Math.min(12, k), 35)]);
    const { clay, last } = run(lump, path);
    expect(last.states.get('a')).toBe('grab');
    expect(outerR(clay, 0, 35)).toBeGreaterThan(R0 + 5); // a spout where there was air
    expect(outerR(clay, 180, 35)).toBeLessThan(R0 + 0.6); // only on that side
    const early = run(lump, path.slice(0, 4)).clay; // after 0.1 s it has only begun to follow
    expect(outerR(early, 0, 35)).toBeLessThan(R0 + 3);
    expectSound(clay);
  });

  it('a pinch in the air grabs nothing, even if it then moves onto the form', () => {
    const path: Frame[] = [[c('a', 'grab', 75, 35)], ...Array.from({ length: 20 }, (_, k) => [c('a', 'grab', 75 - k * 2, 35)])];
    const r = run(lump, path);
    expect(r.last.states.get('a')).toBe('idle');
    expect(claysEqual(r.clay, lump)).toBe(true);
  });

  it('an open palm from above presses the top down and the clay spreads instead of vanishing', () => {
    const top = topAt(lump, 0, 0);
    const path: Frame[] = [[c('a', 'palm', 0, 150)]];
    for (let y = 140; y >= top + 18; y -= 2) path.push([c('a', 'palm', 0, y)]);
    const frames = [...path, ...repeat([c('a', 'palm', 0, top + 14)], 150)];
    const kept = run(lump, frames, { volume: 1, smooth: 2 }).clay;
    expect(topAt(kept, 0, 0)).toBeLessThan(top - 4);
    expect(Math.abs(clayVolume(kept) / clayVolume(lump) - 1)).toBeLessThan(0.02);
    flatBase(kept);
    expectSound(kept);
  });

  it('nothing happens without contacts, and time standing still changes nothing', () => {
    expect(run(lump, repeat([], 10)).last.changed).toBe(false);
    const clay = cloneClay(lump), mem: ClayMemory = new Map();
    sculpt(clay, [c('a', 'push', 80, 35)], mem, { dt: DT, nowMs: 0, angle: 0, prevAngle: 0, params: P });
    expect(sculpt(clay, [c('a', 'push', 30, 35)], mem, { dt: 0, nowMs: 33, angle: 0, prevAngle: 0, params: P }).changed).toBe(false);
  });
});

describe('every sculpted form exports as a closed solid', () => {
  it.each([[1, 8], [2, 8], [3, 8], [4, 8], [5, 20], [6, 20], [7, 20], [8, 20]])('random session #%i at strength %i (both hands, all tools, wheel on and off)', (seed, strength) => {
    let x = seed * 7919;
    const rnd = () => ((x = (x * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const kinds: ClayContact['kind'][] = ['push', 'push', 'scoop', 'grab', 'palm'];
    const start = seed % 2 ? lump : preset('cup', 'hollow');
    const clay = cloneClay(start);
    const memory: ClayMemory = new Map();
    const params: ClayParams = { ...P, strength, volume: 0.6, smooth: 1.5 };
    let angle = 0;
    const pos = [0, 1, 2].map(() => ({ x: rnd() * 160 - 80, y: rnd() * 120, kind: kinds[Math.floor(rnd() * 5)] }));
    for (let f = 0; f < 300; f++) {
      const prevAngle = angle;
      if (f % 100 < 60) angle = (angle + 0.1) % (2 * Math.PI); // spinning, then stopped
      const contacts: ClayContact[] = pos.map((p, i) => {
        if (rnd() < 0.03) { p.x = rnd() * 160 - 80; p.y = rnd() * 120; p.kind = kinds[Math.floor(rnd() * 5)]; } // jump
        p.x += rnd() * 4 - 2; p.y += rnd() * 4 - 2;
        return { id: `c${i}`, kind: p.kind, x: p.x, y: p.y, trusted: rnd() < 0.2 };
      });
      sculpt(clay, contacts, memory, { dt: DT, nowMs: f * 33, angle, prevAngle, params });
    }
    expect(claysEqual(clay, start)).toBe(false);
    expectSound(clay);
    flatBase(clay);
    expect(densityAt(clay, 500, 0, 0)).toBe(0);
  });
});
