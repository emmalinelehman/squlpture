// Free-form clay: the grid, its surface mesh, and the sculpting tools.
import { describe, expect, it } from 'vitest';
import {
  CLAY_FORGET_MS, PRESETS, PRINTERS, bounds, checkWatertight, clayBounds, clayFromShape, clayMesh, clayVolume, claysEqual, cloneClay,
  densityAt, emptyClay, insideClay, meshClay, outlineVolume, presetShape, sculpt, shapeOutline, signedVolume, surfaceNormals,
  type Clay, type ClayContact, type ClayMemory, type ClayParams, type PresetId,
} from '../src/geometry';

const P: ClayParams = { strength: 12, fingerMm: 7, scoopMm: 9, palmMm: 22, grabMm: 16, volume: 0, smooth: 0 };
const DT = 1 / 30;
const printer = PRINTERS.filament;
const preset = (id: PresetId, mode: 'solid' | 'hollow' = 'solid') =>
  clayFromShape(presetShape(id, { wallMm: 4, floorMm: 4, mode }), printer.minOpeningMm);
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
    const clay = clayFromShape(shape, printer.minOpeningMm);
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
    const { nx, ny, nz, data } = r;
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      if (i === 0 || k === 0 || i === nx - 1 || j === ny - 1 || k === nz - 1) expect(data[i + nx * (j + ny * k)]).toBe(0);
      else if (j === 0) expect(data[i + nx * (j + ny * k)]).toBe(lump.data[i + nx * (j + ny * k)]); // under the bed: untouched, air
    }
    expectSound(r);
  });

  it('reports its extent, and meshes a part of the grid on request', () => {
    const b = clayBounds(lump)!;
    expect(b.min[1]).toBe(0);
    expect(b.max[1]).toBeGreaterThan(68);
    expect(clayBounds(emptyClay())).toBeNull();
    const part = meshClay(lump, { i0: 0, j0: 0, k0: 0, i1: 40, j1: 20, k1: 40 });
    expect(part.indices.length).toBeGreaterThan(0);
    expect(part.indices.length).toBeLessThan(meshClay(lump).indices.length / 4);
  });

  it('surface normals point outward', () => {
    const mesh = meshClay(lump), n = surfaceNormals(lump, mesh.positions);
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

describe('sculpting: push', () => {
  it('a finger from outside dents the stopped form only where it touches', () => {
    const { clay, last, snapshots } = run(lump, approach('push', 28, 35, 40));
    expect(last.states.get('a')).toBe('free');
    expect(clayAt(clay, 0, 30, 35)).toBe(false); // dented here
    expect(clayAt(lump, 0, 30, 35)).toBe(true);
    for (const deg of [90, 180, 270]) expect(clayAt(clay, deg, 30, 35)).toBe(true); // not on the other sides
    expect(clayAt(clay, 0, 30, 10)).toBe(true); // nor lower down
    expect(snapshots).toBeGreaterThan(0); // told before the first change of a frame, for the undo snapshot
    expectSound(clay);
  });

  it('the same finger against a spinning form cuts a ring all the way round', () => {
    const { clay } = run(lump, approach('push', 28, 35, 150), {}, 30); // 5 s = 2.5 turns
    for (let deg = 0; deg < 360; deg += 20) expect(clayAt(clay, deg, 31, 35)).toBe(false);
    for (let deg = 0; deg < 360; deg += 90) expect(clayAt(clay, deg, 20, 35)).toBe(true);
    expectSound(clay);
  });

  it('a fast wheel leaves no gaps in the ring', () => {
    const { clay } = run(lump, approach('push', 30, 35, 300), { strength: 40 }, 90);
    for (let deg = 0; deg < 360; deg += 5) expect(clayAt(clay, deg, 32, 35)).toBe(false);
  });

  it('works from the left side too', () => {
    const { clay } = run(lump, [[c('a', 'push', -80, 35)], ...repeat([c('a', 'push', -28, 35)], 40)]);
    expect(clayAt(clay, 180, 30, 35)).toBe(false);
    expect(clayAt(clay, 0, 30, 35)).toBe(true);
  });

  it('a hand first seen in front of the form is ignored until it has been outside', () => {
    const r = run(lump, repeat([c('a', 'push', 10, 35)], 20));
    expect(r.last.states.get('a')).toBe('idle');
    expect(claysEqual(r.clay, lump)).toBe(true);
    const again = run(r.clay, [[c('a', 'push', 60, 35)], ...repeat([c('a', 'push', 28, 35)], 30)], {}, 0, r.memory);
    expect(claysEqual(again.clay, lump)).toBe(false);
    // after a long dropout it is new again
    const mem: ClayMemory = new Map();
    const o = { dt: DT, angle: 0, prevAngle: 0, params: P };
    sculpt(cloneClay(lump), [c('a', 'push', 60, 35)], mem, { ...o, nowMs: 0 });
    expect(sculpt(cloneClay(lump), [c('a', 'push', 10, 35)], mem, { ...o, nowMs: 2 * CLAY_FORGET_MS }).states.get('a')).toBe('idle');
  });

  it('keeping volume, the displaced clay bulges up around the dent', () => {
    const plain = run(lump, approach('push', 26, 35, 60), { volume: 0 }).clay;
    const kept = run(lump, approach('push', 26, 35, 60), { volume: 1 }).clay;
    expect(clayVolume(plain)).toBeLessThan(clayVolume(lump) - 500);
    expect(clayVolume(kept)).toBeGreaterThan(clayVolume(plain) + 300);
    expect(clayVolume(kept)).toBeLessThanOrEqual(clayVolume(lump) + 1);
    expectSound(kept);
  });

  it('eases in: a short touch dents less than a long one', () => {
    const short = run(lump, approach('push', 26, 35, 2)).clay, long = run(lump, approach('push', 26, 35, 40)).clay;
    expect(clayVolume(short)).toBeGreaterThan(clayVolume(long));
    expect(clayVolume(short)).toBeLessThan(clayVolume(lump));
  });
});

describe('sculpting: scoop, grab, palm', () => {
  it('curled fingers reaching down into the top scoop out a hollow', () => {
    const path: Frame[] = [[c('a', 'scoop', 0, 110)]];
    for (let y = 100; y >= 30; y -= 2) path.push([c('a', 'scoop', 0, y)]);
    const { clay } = run(lump, [...path, ...repeat([c('a', 'scoop', 0, 30)], 20)], { volume: 1 });
    expect(insideClay(clay, 0, 50, 0)).toBe(false); // dug out
    expect(insideClay(clay, 0, 10, 0)).toBe(true); // the floor is still there
    expect(insideClay(clay, 25, 40, 0)).toBe(true); // and the wall
    expect(clayVolume(clay)).toBeLessThan(clayVolume(lump) - 3000); // removed, not pushed aside
    expectSound(clay);
  });

  it('a pinch on the surface pulls the clay out with it', () => {
    const path: Frame[] = [[c('a', 'grab', 34, 35)]];
    for (let k = 1; k <= 20; k++) path.push([c('a', 'grab', 34 + k, 35)]);
    const { clay, last } = run(lump, path);
    expect(last.states.get('a')).toBe('grab');
    expect(clayAt(lump, 0, 46, 35)).toBe(false);
    expect(clayAt(clay, 0, 46, 35)).toBe(true); // a spout where there was air
    expect(clayAt(clay, 180, 46, 35)).toBe(false); // only on that side
    expectSound(clay);
  });

  it('a pinch in the air grabs nothing, even if it then moves onto the form', () => {
    const path: Frame[] = [[c('a', 'grab', 75, 35)], ...Array.from({ length: 20 }, (_, k) => [c('a', 'grab', 75 - k * 2, 35)])];
    const r = run(lump, path);
    expect(r.last.states.get('a')).toBe('idle');
    expect(claysEqual(r.clay, lump)).toBe(true);
  });

  it('an open palm from above squashes the top down and the clay spreads instead of vanishing', () => {
    // the contact is the middle of the palm: a 22 mm ball whose underside comes down to 58 mm
    const path: Frame[] = [[c('a', 'palm', 0, 150)]];
    for (let y = 140; y >= 80; y -= 2) path.push([c('a', 'palm', 0, y)]);
    const frames = [...path, ...repeat([c('a', 'palm', 0, 80)], 30)];
    const lost = run(lump, frames, { volume: 0 }).clay;
    const kept = run(lump, frames, { volume: 1, smooth: 2 }).clay;
    expect(insideClay(lump, 0, 66, 0)).toBe(true);
    expect(insideClay(kept, 0, 66, 0)).toBe(false); // pressed down in the middle
    expect(insideClay(kept, 0, 50, 0)).toBe(true);
    expect(clayVolume(lost)).toBeLessThan(clayVolume(lump) * 0.97);
    expect(clayVolume(kept)).toBeGreaterThan(clayVolume(lost) + 1000);
    expectSound(kept);
  });

  it('nothing happens without contacts, and time standing still changes nothing', () => {
    expect(run(lump, repeat([], 10)).last.changed).toBe(false);
    const clay = cloneClay(lump), mem: ClayMemory = new Map();
    sculpt(clay, [c('a', 'push', 80, 35)], mem, { dt: DT, nowMs: 0, angle: 0, prevAngle: 0, params: P });
    expect(sculpt(clay, [c('a', 'push', 28, 35)], mem, { dt: 0, nowMs: 33, angle: 0, prevAngle: 0, params: P }).changed).toBe(false);
  });
});

describe('every sculpted form exports as a closed solid', () => {
  it.each([1, 2, 3, 4])('random session #%i (both hands, all tools, wheel on and off)', seed => {
    let x = seed * 7919;
    const rnd = () => ((x = (x * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const kinds: ClayContact['kind'][] = ['push', 'push', 'scoop', 'grab', 'palm'];
    const clay = cloneClay(seed % 2 ? lump : preset('cup', 'hollow'));
    const memory: ClayMemory = new Map();
    const params: ClayParams = { ...P, volume: 0.6, smooth: 1.5 };
    let angle = 0;
    const pos = [0, 1, 2].map(() => ({ x: rnd() * 160 - 80, y: rnd() * 120, kind: kinds[Math.floor(rnd() * 5)] }));
    for (let f = 0; f < 300; f++) {
      const prevAngle = angle;
      if (f % 100 < 60) angle = (angle + 0.1) % (2 * Math.PI); // spinning, then stopped
      const contacts: ClayContact[] = pos.map((p, i) => {
        if (rnd() < 0.03) { p.x = rnd() * 160 - 80; p.y = rnd() * 120; p.kind = kinds[Math.floor(rnd() * 5)]; } // jump
        p.x += rnd() * 8 - 4; p.y += rnd() * 8 - 4;
        return { id: `c${i}`, kind: p.kind, x: p.x, y: p.y, trusted: rnd() < 0.2 };
      });
      sculpt(clay, contacts, memory, { dt: DT, nowMs: f * 33, angle, prevAngle, params });
    }
    expect(claysEqual(clay, seed % 2 ? lump : preset('cup', 'hollow'))).toBe(false);
    if (clayVolume(clay) > 0) expectSound(clay);
    expect(densityAt(clay, 500, 0, 0)).toBe(0);
  });
});
