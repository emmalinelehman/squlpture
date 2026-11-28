// Moving clay: one re-sample per touch from a snapshot, volume-keeping brushes. A minute of
// shaping leaves no crinkles, no stairs and no clay lost.
import { describe, expect, it } from 'vitest';
import {
  ISO, PRINTERS, TOUCH_END_MS, UNIT, checkWatertight, clayFromShape, clayMesh, clayVolume, claysEqual, cloneClay, fieldAt, fillOf, insideClay,
  meshClay, presetShape, sculpt, signedVolume, toDense,
  type Clay, type ClayContact, type ClayMemory, type ClayParams, type SculptFrame,
} from '../src/geometry';

const P: ClayParams = { strength: 20, fingerMm: 7, scoopMm: 9, palmMm: 22, grabMm: 16, volume: 1 };
const DT = 1 / 30;
const CELL = Number(process.env.CLAY_CELL ?? 2);
const lump = clayFromShape(presetShape('lump', { wallMm: 4, floorMm: 4, mode: 'solid' }), PRINTERS.filament.minOpeningMm, CELL);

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
const c = (id: string, kind: ClayContact['kind'], x: number, y: number): ClayContact => ({ id, kind, x, y });
const repeat = <T,>(f: T, k: number): T[] => Array.from({ length: k }, () => f);
const REST = repeat<Frame>([], 8); // long enough for a touch to end
const outerR = (clay: Clay, deg: number, y: number) => {
  for (let r = 80; r > 0; r -= 0.02) if (insideClay(clay, r * Math.cos((deg * Math.PI) / 180), y, r * Math.sin((deg * Math.PI) / 180))) return r;
  return 0;
};
function expectSound(clay: Clay) {
  const mesh = clayMesh(clay);
  expect(checkWatertight(mesh.indices, mesh.positions.length / 3).badEdges).toBe(0);
  expect(signedVolume(mesh)).toBeGreaterThan(0);
  let min = Infinity;
  for (let p = 1; p < mesh.positions.length; p += 3) min = Math.min(min, mesh.positions[p]);
  expect(min).toBeGreaterThan(-1e-9);
}
/** clay missing inside the old surface, and clay added outside it, mm^3 */
function moved(a: Clay, b: Clay): { dent: number; bulge: number } {
  const A = toDense(a).data, B = toDense(b).data;
  let dent = 0, bulge = 0;
  for (let n = 0; n < A.length; n++) { const d = fillOf(B[n]) - fillOf(A[n]); if (d < 0) dent -= d; else bulge += d; }
  return { dent: dent * a.cell ** 3, bulge: bulge * a.cell ** 3 };
}
/** how far the field's slope is from 1 (a true distance) next to the surface: mean and worst.
 *  Samples on a crease of the distance (the middle of a narrow dent or gap, where it is as far
 *  from one wall as from the other) are left out: there a true distance has a kink, and a
 *  slope taken across it is less than 1 however right the values are. */
function slopeError(clay: Clay): { mean: number; worst: number } {
  const d = toDense(clay), D = d.data, sy = d.nx, sz = d.nx * d.ny;
  let sum = 0, n = 0, worst = 0;
  const crease = (o: number, st: number) => {
    const f = (D[o + st] - D[o]) / UNIT, b = (D[o] - D[o - st]) / UNIT;
    return f * b < 0 && Math.abs(f) > 0.25 && Math.abs(b) > 0.25;
  };
  for (let k = 2; k < d.nz - 2; k++) for (let j = 4; j < d.ny - 2; j++) for (let i = 2; i < d.nx - 2; i++) {
    const o = i + sy * j + sz * k;
    if (Math.abs(D[o] - ISO) > 1.2 * UNIT) continue;
    if (crease(o, 1) || crease(o, sy) || crease(o, sz)) continue;
    const g = Math.hypot(D[o + 1] - D[o - 1], D[o + sy] - D[o - sy], D[o + sz] - D[o - sz]) / (2 * UNIT);
    sum += Math.abs(g - 1); worst = Math.max(worst, Math.abs(g - 1)); n++;
  }
  return { mean: sum / n, worst };
}
/** how rough the surface is: the angle between the normals of neighboring vertices, degrees (mean) */
function roughness(clay: Clay, near: [number, number, number], within: number): number {
  const m = meshClay(clay, undefined, true), P2 = m.positions, N = m.normals!, I = m.indices;
  let sum = 0, n = 0;
  for (let t = 0; t < I.length; t += 3) for (let e = 0; e < 3; e++) {
    const a = I[t + e], b = I[t + (e + 1) % 3];
    if (Math.hypot(P2[a * 3] - near[0], P2[a * 3 + 1] - near[1], P2[a * 3 + 2] - near[2]) > within) continue;
    const dot = N[a * 3] * N[b * 3] + N[a * 3 + 1] * N[b * 3 + 1] + N[a * 3 + 2] * N[b * 3 + 2];
    sum += (Math.acos(Math.min(1, dot)) * 180) / Math.PI; n++;
  }
  return n ? sum / n : 0;
}
const R0 = outerR(lump, 0, 35);
const press = (depth: number, hold: number, y = 35): Frame[] => [[c('a', 'push', R0 + 50, y)], ...repeat([c('a', 'push', R0 - depth, y)], hold)];

describe('a touch moves clay through one map from a snapshot', () => {
  it('a push dents the clay, and what it pushed in comes out around the dent', () => {
    const { clay } = run(lump, [...press(6, 40), ...REST]);
    expect(R0 - outerR(clay, 0, 35)).toBeGreaterThan(6); // to the fingertip and its pad
    expect(R0 - outerR(clay, 0, 35)).toBeLessThan(8.5);
    const { dent, bulge } = moved(lump, clay);
    expect(dent).toBeGreaterThan(300);
    // most of it at 2 mm cells, where the dent is a few cells across; nearly all at 1 mm
    expect(bulge / dent).toBeGreaterThan(CELL >= 2 ? 0.7 : 0.9);
    expect(bulge / dent).toBeLessThan(1.1);
    expect(Math.abs(clayVolume(clay) / clayVolume(lump) - 1)).toBeLessThan(0.0012);
    // the clay around the dent stands a little proud; the far side is untouched
    expect(Math.max(outerR(clay, 0, 35 + 10), outerR(clay, 0, 35 - 10))).toBeGreaterThan(Math.min(outerR(lump, 0, 45), outerR(lump, 0, 25)));
    expect(outerR(clay, 180, 35)).toBeCloseTo(outerR(lump, 180, 35), 6);
    expectSound(clay);
  });

  it('letting the clay compress (Keep volume 0) leaves less of a bulge', () => {
    const firm = moved(lump, run(lump, [...press(6, 40), ...REST]).clay);
    const soft = moved(lump, run(lump, [...press(6, 40), ...REST], { volume: 0 }).clay);
    expect(soft.bulge / soft.dent).toBeLessThan(firm.bulge / firm.dent - 0.1);
  });

  it('holding a finger still does nothing more: 1 s and 10 s leave the same dent', () => {
    const short = run(lump, [...press(5, 30), ...REST]).clay, long = run(lump, [...press(5, 300), ...REST]).clay;
    for (const y of [25, 30, 35, 40, 45]) expect(Math.abs(outerR(long, 0, y) - outerR(short, 0, y))).toBeLessThan(0.05);
    expect(Math.abs(clayVolume(long) / clayVolume(short) - 1)).toBeLessThan(2e-4);
    // once the clay has caught up the finger rests: it does not keep working the clay
    const { all } = run(lump, press(5, 300));
    expect(all.slice(60).filter(f => f.changed).length).toBeLessThanOrEqual(1); // (the tidy-up when the touch ends)
  });

  it('while a touch is open the clay is read from the snapshot: it ends a moment after the finger stops, and the field is a distance again', () => {
    const { all, clay } = run(lump, [...press(6, 12), ...REST, ...REST]);
    const pushing = all.findIndex(f => f.acting.has('a'));
    expect(pushing).toBeGreaterThan(0);
    expect(all[pushing].open).toBe(true);
    const end = all.findIndex((f, n) => n > pushing && !f.open);
    expect(end).toBeGreaterThan(pushing);
    expect((end - 13) * DT * 1000).toBeLessThan(TOUCH_END_MS + 2.5 * DT * 1000); // within a couple of frames of the delay
    expect(all.at(-1)!.open).toBe(false);
    expect(all.at(-1)!.changed).toBe(false);
    const s = slopeError(clay), s0 = slopeError(lump);
    expect(s.mean).toBeLessThan(s0.mean + 0.02);
    expect(s.worst).toBeLessThan(0.45);
  });

  it('a pinch pulls the clay out with it, keeping its volume; pushed back, the form is nearly as it was', () => {
    const out: Frame[] = [];
    for (let k = 0; k <= 30; k++) out.push([c('p', 'grab', R0 - 2 + k * 0.4, 35)]);
    const pulled = run(lump, [...out, ...REST]).clay;
    expect(outerR(pulled, 0, 35) - R0).toBeGreaterThan(8);
    expect(Math.abs(clayVolume(pulled) / clayVolume(lump) - 1)).toBeLessThan(0.003);
    expectSound(pulled);
    // out and back in one touch: the map goes back too, and the clay is read once from the
    // snapshot, so nothing has blurred
    const back = out.slice().reverse();
    const there = run(lump, [...out, ...back, ...REST]).clay;
    for (const y of [25, 35, 45]) expect(Math.abs(outerR(there, 0, y) - outerR(lump, 0, y))).toBeLessThan(0.6);
    expect(Math.abs(clayVolume(there) / clayVolume(lump) - 1)).toBeLessThan(0.002);
  });

  it('on the spinning wheel a touch shapes the whole ring, evenly, with the same clay', () => {
    const { clay } = run(lump, [...press(6, 40), ...REST], {}, 30);
    const dents = [0, 45, 90, 135, 180, 225, 270, 315].map(d => R0 - outerR(clay, d, 35));
    expect(Math.min(...dents)).toBeGreaterThan(6);
    expect(Math.max(...dents) - Math.min(...dents)).toBeLessThan(0.15);
    const { dent, bulge } = moved(lump, clay);
    expect(bulge / dent).toBeGreaterThan(0.8);
    expect(Math.abs(clayVolume(clay) / clayVolume(lump) - 1)).toBeLessThan(0.012);
    expectSound(clay);
  });

  it('a press at the bed does not push clay through it: the base stays flat', () => {
    const { clay } = run(lump, [...press(6, 40, 5), ...REST]);
    expect(R0 - outerR(clay, 0, 5)).toBeGreaterThan(-1); // (R0 is the radius at mid height)
    expect(outerR(lump, 0, 5) - outerR(clay, 0, 5)).toBeGreaterThan(3);
    expectSound(clay);
    const m = clayMesh(clay);
    let onBed = 0;
    for (let p = 1; p < m.positions.length; p += 3) if (Math.abs(m.positions[p]) < 1e-9) onBed++;
    expect(onBed).toBeGreaterThan(50);
    expect(Math.abs(clayVolume(clay) / clayVolume(lump) - 1)).toBeLessThan(0.003);
  });

  it('a scoop and a push in the same frames both take effect', () => {
    const frames: Frame[] = [[c('a', 'push', R0 + 50, 35), c('s', 'scoop', -(R0 + 50), 40)]];
    for (let k = 0; k < 40; k++) frames.push([c('a', 'push', R0 - 5, 35), c('s', 'scoop', -(R0 - 4), 40)]);
    const { clay } = run(lump, [...frames, ...REST]);
    expect(R0 - outerR(clay, 0, 35)).toBeGreaterThan(5);
    expect(outerR(lump, 180, 40) - outerR(clay, 180, 40)).toBeGreaterThan(5);
    expect(clayVolume(clay)).toBeLessThan(clayVolume(lump) - 500); // the scoop took clay away
    expectSound(clay);
  });

  it('only the bricks near a touch change', () => {
    const { all } = run(lump, [...press(6, 20), ...REST]);
    const touched = new Set(all.flatMap(f => f.bricks));
    expect(touched.size).toBeGreaterThan(0);
    expect(touched.size).toBeLessThan(lump.bricks.length / (CELL >= 2 ? 6 : 30));
  });
});

describe('a minute of shaping: no crinkles, no stairs, no clay lost', () => {
  /** a finger working one side of the form for `seconds`: in and out, up and down */
  const work = (seconds: number): Frame[] => {
    const f: Frame[] = [[c('a', 'push', R0 + 50, 35)]];
    for (let k = 1; k < seconds * 30; k++) f.push([c('a', 'push', R0 - 3 - 3 * Math.sin(k / 9), 35 + 12 * Math.sin(k / 23))]);
    return [...f, ...REST];
  };

  it.each([0, 30])('one finger for a minute (wheel at %i rpm): the clay is all there, the surface closed and smooth', rpm => {
    const { clay, all } = run(lump, work(60), {}, rpm);
    expect(all.filter(f => f.acting.has('a')).length).toBeGreaterThan(60);
    expect(Math.abs(clayVolume(clay) / clayVolume(lump) - 1)).toBeLessThan(rpm ? 0.02 : 0.006);
    expectSound(clay);
    // the worked surface is as smooth as one clean press to the same depth, give or take: no
    // crinkled bands. (Measured against the press, not the untouched lump: a groove is curved
    // by design, and this measure counts curvature as well as crinkles.)
    const rough = roughness(clay, [R0 - 6, 35, 0], 22), clean = roughness(run(lump, [...press(6, 40), ...REST], {}, rpm).clay, [R0 - 6, 35, 0], 22);
    expect(rough).toBeLessThan(clean + (CELL >= 2 ? 2.5 : 1.5));
    const s = slopeError(clay);
    expect(s.mean).toBeLessThan(0.06);
  }, 120_000);

  it('working the same spot ten times as long changes it no more: nothing builds up', () => {
    const six = run(lump, work(6)).clay, sixty = run(lump, work(60)).clay;
    // (the finger's path repeats, so the form should too)
    expect(Math.abs(clayVolume(sixty) / clayVolume(six) - 1)).toBeLessThan(0.006);
    expect(Math.abs(roughness(sixty, [R0 - 6, 35, 0], 22) - roughness(six, [R0 - 6, 35, 0], 22))).toBeLessThan(1.5);
  }, 120_000);

  it.each([1, 2, 3, 4])('random touches #%i, many short ones: the form stays one closed solid with its clay', seed => {
    let x = seed * 48271;
    const rnd = () => ((x = (x * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    let clay = lump;
    const memory: ClayMemory = new Map();
    for (let touch = 0; touch < 25; touch++) {
      const side = rnd() < 0.5 ? -1 : 1, y = 8 + rnd() * 55, depth = 1 + rnd() * 6, rpm = rnd() < 0.3 ? 30 : 0;
      const kind: ClayContact['kind'] = rnd() < 0.25 ? 'grab' : 'push';
      const r = outerR(clay, side > 0 ? 0 : 180, y), frames: Frame[] = [[c(`t${touch}`, kind, side * (r + 50), y)]];
      const n = 6 + Math.floor(rnd() * 10);
      for (let k = 1; k <= n; k++) frames.push([c(`t${touch}`, kind, side * (kind === 'grab' ? r - 2 + (depth * k) / n : r - depth), y + (kind === 'grab' ? 0 : rnd() * 2))]);
      clay = run(clay, [...frames, ...REST], {}, rpm, memory).clay;
    }
    expect(claysEqual(clay, lump)).toBe(false);
    expectSound(clay);
    expect(Math.abs(clayVolume(clay) / clayVolume(lump) - 1)).toBeLessThan(0.04);
    expect(fieldAt(clay, 0, 30, 0)).toBeGreaterThan(ISO);
  }, 120_000);
});
