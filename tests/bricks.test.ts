// The clay's storage: a signed distance field in bricks. Copies that share bricks, buffers
// for workers, the surface's precision, redistancing, old files.
import { describe, expect, it } from 'vitest';
import {
  AIR, BAND_CELLS, BRICK, BRICK_SAMPLES, CELL_MM, FINE_CELL_MM, ISO, PRINTERS, SOLID, SOLID_BRICK, UNIT, checkWatertight, clayBounds, clayFromBlob,
  clayFromOutline, clayMesh, clayToBlob, clayVolume, claysEqual, cloneClay, commitDense, denseView, distanceOf, emptyClay, emptyDense, fieldAt,
  fieldOf, fillOf, fixBed, fromDense, getSample, gridSize, insideClay, meshClay, packClay, presetClay, redistance, sculpt, setSample, setWorkingCell,
  signedVolume, toDense, unpackClay, workingCell,
  type ClayMemory, type DenseClay,
} from '../src/geometry';

const lump = presetClay('lump', PRINTERS.filament.minOpeningMm, 1); // fine detail: 1 mm cells
const params = { strength: 20, fingerMm: 7, scoopMm: 9, palmMm: 22, grabMm: 16, volume: 1 };
/** push a finger into the side of a copy for a while */
function dented() {
  const clay = cloneClay(lump), memory: ClayMemory = new Map(), changed = new Set<number>();
  for (let f = 0; f < 20; f++) {
    const r = sculpt(clay, f < 15 ? [{ id: 'a', kind: 'push', x: f === 0 ? 90 : 30, y: 35 }] : [], memory, { dt: 1 / 30, nowMs: f * 33, angle: 0, prevAngle: 0, params });
    for (const n of r.bricks) changed.add(n);
  }
  return { clay, changed };
}
/** a ball of clay of radius r standing on nothing, its center at height cy */
function ball(r: number, cy: number, cell: number) {
  const pts = [];
  for (let a = 0; a <= 96; a++) { const t = -Math.PI / 2 + (Math.PI * a) / 96; pts.push({ r: a === 0 || a === 96 ? 0 : r * Math.cos(t), y: cy + r * Math.sin(t) }); }
  return clayFromOutline(pts, cell);
}

describe('brick grid', () => {
  it('the working cell is 2 mm, 1 mm with fine detail; only bricks near the surface are stored', () => {
    expect(CELL_MM).toBe(2);
    expect(FINE_CELL_MM).toBe(1);
    expect(workingCell()).toBe(2);
    expect(presetClay('lump', 8).cell).toBe(2);
    setWorkingCell(1);
    expect(emptyClay().cell).toBe(1);
    setWorkingCell(2);
    expect(lump.cell).toBe(1);
    const stored = lump.bricks.filter(b => b && b !== SOLID_BRICK).length, solid = lump.bricks.filter(b => b === SOLID_BRICK).length;
    expect(solid).toBeGreaterThan(100); // the inside of the lump
    expect(stored).toBeGreaterThan(100);
    expect(stored).toBeLessThan(lump.bricks.length / 6); // most of the volume is air or solid
    // no stored brick is all air or all clay
    for (const b of lump.bricks) if (b && b !== SOLID_BRICK) expect(b.some(v => v !== b[0])).toBe(true);
  });

  it('reads the same as the dense grid everywhere; outside the grid is air', () => {
    const d = toDense(lump);
    let x = 12345;
    const rnd = () => ((x = (x * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (let n = 0; n < 4000; n++) {
      const px = (rnd() - 0.5) * 170, py = rnd() * 210 - 5, pz = (rnd() - 0.5) * 170;
      expect(fieldAt(lump, px, py, pz)).toBeCloseTo(fieldAt(d, px, py, pz), 9);
    }
    const i = 80, j = 30, k = 80;
    expect(getSample(lump, i, j, k)).toBe(d.data[i + d.nx * (j + d.ny * k)]);
    expect(getSample(lump, i, j, k)).toBe(SOLID);
    expect(getSample(lump, -1, 0, 0)).toBe(AIR);
    expect(fieldAt(lump, 500, 0, 0)).toBe(AIR);
    expect(claysEqual(fromDense(d), lump)).toBe(true);
  });

  it('a copy shares its bricks, and sculpting it leaves the original as it was', () => {
    const before = toDense(lump).data.slice();
    const { clay, changed } = dented();
    expect(changed.size).toBeGreaterThan(0);
    const now = toDense(lump).data;
    expect(Buffer.compare(new Uint8Array(now.buffer), new Uint8Array(before.buffer))).toBe(0);
    expect(claysEqual(clay, lump)).toBe(false);
    // only the bricks the touch changed are new; every other brick is the same object
    let shared = 0, fresh = 0;
    for (let n = 0; n < clay.bricks.length; n++) {
      if (clay.bricks[n] === lump.bricks[n]) { shared++; expect(changed.has(n)).toBe(false); } else { fresh++; expect(changed.has(n)).toBe(true); }
    }
    expect(fresh).toBeLessThanOrEqual(changed.size);
    expect(fresh).toBeGreaterThan(0);
    expect(fresh).toBeLessThan(shared / 10);
    expect(insideClay(lump, 33, 35, 0)).toBe(true);
    expect(insideClay(clay, 33, 35, 0)).toBe(false);
  });

  it('setting one sample copies its brick and nothing else', () => {
    const c = cloneClay(lump), n = 10 + c.bx * (4 + c.by * 10), was = lump.bricks[n];
    setSample(c, 80, 32, 80, 7);
    expect(getSample(c, 80, 32, 80)).toBe(7);
    expect(lump.bricks[n]).toBe(was);
    expect(getSample(lump, 80, 32, 80)).toBe(SOLID);
    const empty = emptyClay();
    setSample(empty, 5, 5, 5, 200);
    setSample(empty, 5, 5, 5, AIR);
    expect(empty.bricks.every(b => b === null)).toBe(true); // back to all air: nothing stored
  });

  it('writes to the dense view reach the bricks only where they changed', () => {
    const c = cloneClay(lump), d = denseView(c);
    expect(commitDense(c, { i0: 0, j0: 0, k0: 0, i1: c.nx - 1, j1: c.ny - 1, k1: c.nz - 1 })).toEqual([]);
    d.data[80 + d.nx * (32 + d.ny * 80)] = 9;
    expect(commitDense(c, { i0: 80, j0: 32, k0: 80, i1: 80, j1: 32, k1: 80 })).toEqual([10 + c.bx * (4 + c.by * 10)]);
    expect(getSample(c, 80, 32, 80)).toBe(9);
    expect(denseView(c)).toBe(d); // one view per clay, kept in step
  });

  it('goes to a worker and back as plain buffers, whole or as a patch of changed bricks', () => {
    const { clay, changed } = dented();
    const blob = clayToBlob(clay);
    expect(blob.data.length).toBe(clay.bricks.filter(b => b && b !== SOLID_BRICK).length * BRICK_SAMPLES);
    expect(claysEqual(clayFromBlob(structuredClone(blob))!, clay)).toBe(true);
    expect(clayFromBlob({ ...blob, states: blob.states.slice(1) })).toBeNull();
    expect(clayFromBlob({ ...blob, data: blob.data.slice(8) })).toBeNull();
    // a patch: the changed bricks only, applied to a copy of the clay as it was
    const list = [...changed], patch = clayToBlob(clay, list);
    expect(patch.data.length).toBeLessThan(blob.data.length / 2);
    const mirror = clayFromBlob(clayToBlob(lump))!;
    const whole = clayFromBlob(blob)!;
    for (let q = 0; q < list.length; q++) mirror.bricks[list[q]] = whole.bricks[list[q]];
    expect(claysEqual(mirror, clay)).toBe(true);
  });

  it('the mesh of the bricks is closed, and the same whether meshed whole or from a fresh copy', () => {
    const { clay } = dented();
    const mesh = clayMesh(clay);
    expect(checkWatertight(mesh.indices, mesh.positions.length / 3).badEdges).toBe(0);
    expect(signedVolume(mesh)).toBeGreaterThan(0);
    expect(Math.abs(signedVolume(mesh) / clayVolume(clay) - 1)).toBeLessThan(0.01);
    const again = clayMesh(clayFromBlob(clayToBlob(clay))!);
    expect(Buffer.compare(new Uint8Array(again.positions.buffer), new Uint8Array(mesh.positions.buffer))).toBe(0);
    expect(Buffer.compare(new Uint8Array(again.indices.buffer), new Uint8Array(mesh.indices.buffer))).toBe(0);
  });

  it('smooth normals: unit length, outward, and the same on both sides of a block seam', () => {
    const a = meshClay(lump, { i0: 0, j0: 0, k0: 0, i1: 96, j1: 32, k1: 200 }, true);
    const b = meshClay(lump, { i0: 96, j0: 0, k0: 0, i1: 200, j1: 32, k1: 200 }, true);
    expect(a.indices.length).toBeGreaterThan(0);
    expect(b.indices.length).toBeGreaterThan(0);
    const key = (p: Float64Array, v: number) => `${p[v * 3].toFixed(6)},${p[v * 3 + 1].toFixed(6)},${p[v * 3 + 2].toFixed(6)}`;
    const seam = new Map<string, number>();
    for (let v = 0; v < a.positions.length / 3; v++) if (Math.abs(a.positions[v * 3] - 16) < 1e-9) seam.set(key(a.positions, v), v);
    let matched = 0;
    for (let v = 0; v < b.positions.length / 3; v++) {
      const u = seam.get(key(b.positions, v));
      if (u === undefined) continue;
      matched++;
      for (let q = 0; q < 3; q++) expect(b.normals![v * 3 + q]).toBeCloseTo(a.normals![u * 3 + q], 5);
    }
    expect(matched).toBeGreaterThan(20);
    let outward = 0, count = 0;
    for (let v = 0; v < a.positions.length / 3; v++) {
      const x = a.positions[v * 3], y = a.positions[v * 3 + 1], z = a.positions[v * 3 + 2];
      expect(Math.hypot(a.normals![v * 3], a.normals![v * 3 + 1], a.normals![v * 3 + 2])).toBeCloseTo(1, 4);
      if (y < 5 || y > 30) continue; // the side wall
      count++;
      if (a.normals![v * 3] * x + a.normals![v * 3 + 2] * z > 0) outward++;
    }
    expect(outward).toBe(count);
  });
});

describe('the surface has real precision: no terraces', () => {
  it.each([2, 1])('a ball at %i mm cells: every vertex within a few hundredths of a mm of the true surface, normals within a degree or two', cell => {
    const R = 30, clay = ball(R, 40, cell), m = meshClay(clay, undefined, true);
    let worst = 0, sum = 0, worstN = 0, n = 0;
    for (let v = 0; v < m.positions.length / 3; v++) {
      const x = m.positions[v * 3], y = m.positions[v * 3 + 1] - 40, z = m.positions[v * 3 + 2], r = Math.hypot(x, y, z);
      const e = Math.abs(r - R);
      worst = Math.max(worst, e); sum += e * e; n++;
      const dot = (m.normals![v * 3] * x + m.normals![v * 3 + 1] * y + m.normals![v * 3 + 2] * z) / r;
      worstN = Math.max(worstN, (Math.acos(Math.min(1, dot)) * 180) / Math.PI);
    }
    expect(n).toBeGreaterThan(5000);
    // (8-bit density with a one-cell ramp put vertices up to a third of a cell off on slopes)
    expect(worst).toBeLessThan(0.03 * cell);
    expect(Math.sqrt(sum / n)).toBeLessThan(0.01 * cell);
    expect(worstN).toBeLessThan(2.5);
    expect(Math.abs(signedVolume({ ...m }) / ((4 / 3) * Math.PI * R ** 3) - 1)).toBeLessThan(0.004 * cell);
    expect(Math.abs(clayVolume(clay) / ((4 / 3) * Math.PI * R ** 3) - 1)).toBeLessThan(0.004 * cell);
  });

  it('the field is the distance to the surface in hundredths of a cell, clamped to a band of three cells', () => {
    const clay = ball(30, 40, 2);
    const at = (r: number) => distanceOf(fieldAt(clay, r, 40, 0), 2);
    for (const r of [25, 27, 29.5, 30.4, 32, 35]) expect(at(r)).toBeCloseTo(30 - r, 1);
    expect(at(10)).toBeCloseTo(BAND_CELLS * 2, 1); // deep inside: the band's end
    expect(at(60)).toBeCloseTo(-BAND_CELLS * 2, 1);
    expect(fieldOf(0.37, 1)).toBe(37);
    expect(fieldOf(-99, 1)).toBe(AIR);
    expect(fieldOf(99, 2)).toBe(SOLID);
    expect(distanceOf(fieldOf(1.234, 2), 2)).toBeCloseTo(1.234, 1);
    expect(ISO).toBeLessThan(0); // between two values: no sample is exactly on the surface
    expect(ISO).toBeGreaterThan(-1);
    expect(fillOf(SOLID)).toBe(1);
    expect(fillOf(AIR)).toBe(0);
    expect(fillOf(0)).toBeCloseTo(0.5, 2);
    expect(UNIT).toBe(100);
  });

  it('the base is flat on the bed, exactly, and nothing is clay under it', () => {
    for (const cell of [2, 1]) {
      const clay = presetClay('cup', 8, cell), m = clayMesh(clay);
      let min = Infinity, onBed = 0;
      for (let p = 1; p < m.positions.length; p += 3) { min = Math.min(min, m.positions[p]); if (Math.abs(m.positions[p]) < 1e-9) onBed++; }
      expect(min).toBeGreaterThan(-1e-9);
      expect(onBed).toBeGreaterThan(100);
      const d = toDense(clay);
      for (let k = 0; k < d.nz; k++) for (let i = 0; i < d.nx; i++) expect(d.data[i + d.nx * d.ny * k]).toBeLessThan(0);
    }
  });
});

describe('redistancing', () => {
  it('rebuilds a true distance from a field that is only right at the surface, without moving the surface', () => {
    const good = ball(30, 40, 2), d = toDense(good);
    const before = clayMesh(good);
    // squash the field: keep the sign and the crossing, lose the distance
    for (let n = 0; n < d.data.length; n++) { const v = d.data[n] - ISO; d.data[n] = Math.round(Math.sign(v) * Math.min(BAND_CELLS * UNIT, Math.abs(v) ** 1.6 / 12) + ISO); }
    const bad = fromDense(d);
    expect(Math.abs(distanceOf(fieldAt(bad, 26, 40, 0), 2) - 4)).toBeGreaterThan(0.5); // wrong 4 mm in
    redistance(d);
    const back = fromDense(d);
    for (const r of [25, 26.3, 28, 29.5, 30.6, 32, 34]) expect(distanceOf(fieldAt(back, r, 40, 0), 2)).toBeCloseTo(30 - r, 0);
    for (const [x, y, z] of [[15, 60, 10], [-12, 22, 18], [0, 66, 0]]) {
      const r = Math.hypot(x, y - 40, z);
      expect(Math.abs(distanceOf(fieldAt(back, x, y, z), 2) - (30 - r))).toBeLessThan(0.25);
    }
    // the surface stays where the squashed field had it (which is not quite the ball any more:
    // its values curve between samples)
    const off = (m: ReturnType<typeof clayMesh>) => { let w = 0; for (let v = 0; v < m.positions.length / 3; v++) w = Math.max(w, Math.abs(Math.hypot(m.positions[v * 3], m.positions[v * 3 + 1] - 40, m.positions[v * 3 + 2]) - 30)); return w; };
    const squashed = clayMesh(bad), after = clayMesh(back);
    expect(checkWatertight(after.indices, after.positions.length / 3).badEdges).toBe(0);
    expect(Math.abs(signedVolume(after) / signedVolume(squashed) - 1)).toBeLessThan(0.003);
    expect(off(after)).toBeLessThan(off(squashed) + 0.15);
    expect(off(before)).toBeLessThan(0.06);
  });

  it('a clean field comes back as it was; a box of it leaves the rest alone; nothing to do is null', () => {
    const d = toDense(ball(30, 40, 2)), was = d.data.slice();
    redistance(d);
    let near = 0, far = 0;
    for (let n = 0; n < was.length; n++) {
      const change = Math.abs(d.data[n] - was[n]);
      if (Math.floor(n / d.nx) % d.ny < 5) continue; // (by the bed the field is the lesser of two distances, not one)
      if (Math.abs(was[n] - ISO) < UNIT) near = Math.max(near, change); else far = Math.max(far, change);
    }
    expect(near).toBeLessThan(0.1 * UNIT); // next to the surface: within a tenth of a cell
    expect(far).toBeLessThan(0.6 * UNIT); // further out the sweep is less exact, and it does not matter
    const e = toDense(ball(30, 40, 2)), e0 = e.data.slice();
    const box = redistance(e, { i0: 50, j0: 20, k0: 38, i1: 58, j1: 26, k1: 44 })!;
    for (let k = 0; k < e.nz; k++) for (let j = 0; j < e.ny; j++) for (let i = 0; i < e.nx; i++) {
      if (i >= box.i0 && i <= box.i1 && j >= box.j0 && j <= box.j1 && k >= box.k0 && k <= box.k1) continue;
      const o = i + e.nx * (j + e.ny * k);
      if (e.data[o] !== e0[o]) throw new Error(`changed outside its box at ${i},${j},${k}`);
    }
    expect(redistance(emptyDense(2))).toBeNull();
    expect(redistance(e, { i0: 2, j0: 90, k0: 2, i1: 6, j1: 95, k1: 6 })).toBeNull(); // air only
  });
});

describe('project files', () => {
  /** the 8-bit density older versions stored: a ramp one cell wide each side of the surface */
  const densityOf = (d: DenseClay) => Uint8Array.from(d.data, v => Math.round(127.5 + 127.5 * Math.max(-1, Math.min(1, (v - ISO) / UNIT))));
  const rle = (D: Uint8Array) => {
    const runs: number[] = [];
    for (let n = 0; n < D.length;) {
      let len = 1;
      while (len < 255 && n + len < D.length && D[n + len] === D[n]) len++;
      runs.push(len, D[n]);
      n += len;
    }
    return Buffer.from(Uint8Array.from(runs)).toString('base64');
  };
  /** version 2 and 3: every sample of a 2 mm grid */
  const v3File = (d: DenseClay) => ({ nx: d.nx, ny: d.ny, nz: d.nz, cell: d.cell, rle: rle(densityOf(d)) });
  /** version 4: density bricks on a 1 mm grid */
  const v4File = (d: DenseClay) => {
    const dens = densityOf(d), bx = Math.ceil(d.nx / BRICK), by = Math.ceil(d.ny / BRICK), bz = Math.ceil(d.nz / BRICK);
    const states = new Uint8Array(bx * by * bz), bricks: number[] = [];
    for (let n = 0; n < states.length; n++) {
      const oi = (n % bx) * BRICK, oj = (Math.floor(n / bx) % by) * BRICK, ok = Math.floor(n / (bx * by)) * BRICK, b = new Uint8Array(BRICK_SAMPLES);
      for (let lk = 0; lk < BRICK && ok + lk < d.nz; lk++) for (let lj = 0; lj < BRICK && oj + lj < d.ny; lj++) for (let li = 0; li < BRICK && oi + li < d.nx; li++) {
        b[li + BRICK * (lj + BRICK * lk)] = dens[oi + li + d.nx * (oj + lj + d.ny * (ok + lk))];
      }
      states[n] = b.every(v => v === 0) ? 0 : b.every(v => v === 255) ? 1 : 2;
      if (states[n] === 2) bricks.push(...b);
    }
    return { nx: d.nx, ny: d.ny, nz: d.nz, cell: d.cell, states: rle(states), bricks: rle(Uint8Array.from(bricks)) };
  };
  /** the same form at the surface: inside and outside agree away from it, same size and volume */
  function sameForm(back: ReturnType<typeof unpackClay>, was: ReturnType<typeof presetClay>, tol: number) {
    expect(back).not.toBeNull();
    expect(Math.abs(clayVolume(back!) / clayVolume(was) - 1)).toBeLessThan(0.02);
    const b0 = clayBounds(was)!, b1 = clayBounds(back!)!;
    expect(b1.min[1]).toBe(0);
    for (let q = 0; q < 3; q++) { expect(Math.abs(b1.max[q] - b0.max[q])).toBeLessThanOrEqual(2.5); expect(Math.abs(b1.min[q] - b0.min[q])).toBeLessThanOrEqual(2.5); }
    let x = 99, differ = 0;
    const rnd = () => ((x = (x * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (let n = 0; n < 5000; n++) {
      const px = (rnd() - 0.5) * 90, py = 1 + rnd() * 95, pz = (rnd() - 0.5) * 90;
      const dist = distanceOf(fieldAt(was, px, py, pz), was.cell);
      if (Math.abs(dist) < tol) continue;
      if ((dist > 0) !== insideClay(back!, px, py, pz)) differ++;
    }
    expect(differ).toBe(0);
    const mesh = clayMesh(back!);
    expect(checkWatertight(mesh.indices, mesh.positions.length / 3).badEdges).toBe(0);
  }

  it('the format round-trips exactly, at both cell sizes', () => {
    const { clay } = dented();
    setWorkingCell(1);
    const packed = packClay(clay);
    const back = unpackClay(JSON.parse(JSON.stringify(packed)))!;
    setWorkingCell(2);
    expect(claysEqual(back, clay)).toBe(true);
    expect(packed.states.length + packed.field.length).toBeLessThan(600_000); // under 0.6 MB of text for the lump at 1 mm
    const coarse = presetClay('vase', 8);
    expect(claysEqual(unpackClay(packClay(coarse))!, coarse)).toBe(true);
    expect(packClay(coarse).field.length).toBeLessThan(400_000);
  });

  it('a version 3 file (8-bit density, every sample of a 2 mm grid) opens as the same form', () => {
    expect(gridSize(2)).toEqual({ nx: 81, ny: 102, nz: 81 }); // the grid old files have
    const was = presetClay('cup', 8, 2);
    const back = unpackClay(v3File(toDense(was)));
    expect(back!.cell).toBe(2);
    sameForm(back, was, 0.5);
    // its field is a distance again over the whole band, not just the one cell the file had
    const wallR = 32.5; // inside the 4 mm wall at mid height
    expect(distanceOf(fieldAt(back!, wallR, 45, 0), 2)).toBeGreaterThan(0.8);
  });

  it('a version 4 file (8-bit density bricks, 1 mm) opens as the same form, at 2 mm cells or with fine detail at 1 mm', () => {
    const was = presetClay('cup', 8, 1), file = v4File(toDense(was));
    const coarse = unpackClay(file);
    expect(coarse!.cell).toBe(2);
    sameForm(coarse, was, 1.2);
    setWorkingCell(1);
    const fine = unpackClay(file);
    setWorkingCell(2);
    expect(fine!.cell).toBe(1);
    sameForm(fine, was, 0.5);
  });

  it('a damaged file never opens the surface: the outermost samples come back as air', () => {
    const d = toDense(presetClay('lump', 8));
    d.data.fill(SOLID);
    const back = unpackClay(packClay(fromDense(d)))!;
    const mesh = clayMesh(back);
    expect(checkWatertight(mesh.indices, mesh.positions.length / 3).badEdges).toBe(0);
    expect(clayBounds(back)!.min[1]).toBe(0);
    fixBed(d);
  });
});
