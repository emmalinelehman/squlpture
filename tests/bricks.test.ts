// The brick grid: storage, copies that share bricks, buffers for workers, old files.
import { describe, expect, it } from 'vitest';
import {
  BRICK_SAMPLES, CELL_MM, ISO, PRINTERS, SOLID_BRICK, checkWatertight, clayBounds, clayFromBlob, clayMesh, clayToBlob, clayVolume, claysEqual,
  cloneClay, commitDense, denseView, densityAt, emptyClay, emptyDense, fixBed, fromDense, getSample, gridSize, insideClay, meshClay, packClay,
  presetClay, resampleDense, sculpt, setSample, signedVolume, toDense, unpackClay,
  type ClayMemory, type DenseClay,
} from '../src/geometry';

const lump = presetClay('lump', PRINTERS.filament.minOpeningMm);
const params = { strength: 20, fingerMm: 7, scoopMm: 9, palmMm: 22, grabMm: 16, volume: 0.6, smooth: 1.5 };
/** push a finger into the side of a copy for a while */
function dented() {
  const clay = cloneClay(lump), memory: ClayMemory = new Map(), changed = new Set<number>();
  for (let f = 0; f < 20; f++) {
    const r = sculpt(clay, [{ id: 'a', kind: 'push', x: f === 0 ? 90 : 30, y: 35 }], memory, { dt: 1 / 30, nowMs: f * 33, angle: 0, prevAngle: 0, params });
    for (const n of r.bricks) changed.add(n);
  }
  return { clay, changed };
}

describe('brick grid', () => {
  it('the working grid has 1 mm cells and stores only the bricks the surface passes through', () => {
    expect(lump.cell).toBe(CELL_MM);
    expect(CELL_MM).toBe(1);
    const stored = lump.bricks.filter(b => b && b !== SOLID_BRICK).length, solid = lump.bricks.filter(b => b === SOLID_BRICK).length;
    expect(solid).toBeGreaterThan(100); // the inside of the lump
    expect(stored).toBeGreaterThan(100);
    expect(stored).toBeLessThan(lump.bricks.length / 8); // most of the volume is air or solid
    // no stored brick is all air or all clay
    for (const b of lump.bricks) if (b && b !== SOLID_BRICK) expect(b.some(v => v !== b[0])).toBe(true);
  });

  it('reads the same as the dense grid everywhere', () => {
    const d = toDense(lump);
    let x = 12345;
    const rnd = () => ((x = (x * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (let n = 0; n < 4000; n++) {
      const px = (rnd() - 0.5) * 170, py = rnd() * 210 - 5, pz = (rnd() - 0.5) * 170;
      expect(densityAt(lump, px, py, pz)).toBeCloseTo(densityAt(d, px, py, pz), 9);
    }
    const i = 80, j = 30, k = 80;
    expect(getSample(lump, i, j, k)).toBe(d.data[i + d.nx * (j + d.ny * k)]);
    expect(getSample(lump, -1, 0, 0)).toBe(0);
    expect(claysEqual(fromDense(d), lump)).toBe(true);
  });

  it('a copy shares its bricks, and sculpting it leaves the original as it was', () => {
    const before = toDense(lump).data.slice();
    const { clay, changed } = dented();
    expect(changed.size).toBeGreaterThan(0);
    expect(Buffer.compare(toDense(lump).data, before)).toBe(0);
    expect(claysEqual(clay, lump)).toBe(false);
    // only the bricks the touch changed are new; every other brick is the same object
    let shared = 0, fresh = 0;
    for (let n = 0; n < clay.bricks.length; n++) {
      if (clay.bricks[n] === lump.bricks[n]) { shared++; expect(changed.has(n)).toBe(false); } else { fresh++; expect(changed.has(n)).toBe(true); }
    }
    expect(fresh).toBe(changed.size);
    expect(fresh).toBeLessThan(shared / 20);
    expect(insideClay(lump, 33, 35, 0)).toBe(true);
    expect(insideClay(clay, 33, 35, 0)).toBe(false);
  });

  it('setting one sample copies its brick and nothing else', () => {
    const c = cloneClay(lump), n = 10 + c.bx * (4 + c.by * 10), was = lump.bricks[n];
    setSample(c, 80, 32, 80, 7);
    expect(getSample(c, 80, 32, 80)).toBe(7);
    expect(lump.bricks[n]).toBe(was);
    expect(getSample(lump, 80, 32, 80)).toBe(255);
    const empty = emptyClay();
    setSample(empty, 5, 5, 5, 200);
    setSample(empty, 5, 5, 5, 0);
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
    expect(patch.data.length).toBeLessThan(blob.data.length / 3);
    const mirror = clayFromBlob(clayToBlob(lump))!;
    const whole = clayFromBlob({ ...patch, states: blob.states, data: blob.data })!;
    for (let q = 0; q < list.length; q++) mirror.bricks[list[q]] = whole.bricks[list[q]];
    expect(claysEqual(mirror, clay)).toBe(true);
  });

  it('the mesh of the bricks is closed, and the same whether meshed whole or from a fresh copy', () => {
    const { clay } = dented();
    const mesh = clayMesh(clay);
    expect(checkWatertight(mesh.indices, mesh.positions.length / 3).badEdges).toBe(0);
    expect(signedVolume(mesh)).toBeGreaterThan(0);
    expect(Math.abs(signedVolume(mesh) / clayVolume(clay) - 1)).toBeLessThan(0.02);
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
      const nx = a.normals![v * 3], ny = a.normals![v * 3 + 1], nz = a.normals![v * 3 + 2];
      expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 4);
      if (y < 5 || y > 30) continue; // the side wall
      count++;
      if (nx * x + nz * z > 0) outward++;
    }
    expect(outward).toBe(count);
  });

  it('smooth normals vary smoothly: on a round wall they follow the radius, not the facets', () => {
    const m = meshClay(lump, undefined, true);
    let worst = 1;
    for (let v = 0; v < m.positions.length / 3; v++) {
      const x = m.positions[v * 3], y = m.positions[v * 3 + 1], z = m.positions[v * 3 + 2];
      if (y < 20 || y > 40) continue; // the lump's wall is close to vertical here
      const r = Math.hypot(x, z);
      worst = Math.min(worst, (m.normals![v * 3] * x + m.normals![v * 3 + 2] * z) / r);
    }
    expect(worst).toBeGreaterThan(0.97); // within about 14 degrees of radial everywhere
  });
});

describe('old project files (2 mm cells) open on the 1 mm grid', () => {
  /** the lump as version 2 and 3 files stored it: every sample of an 81 x 102 x 81 grid, run-length packed */
  function oldFile(d: DenseClay) {
    const runs: number[] = [];
    for (let n = 0; n < d.data.length;) {
      let len = 1;
      while (len < 255 && n + len < d.data.length && d.data[n + len] === d.data[n]) len++;
      runs.push(len, d.data[n]);
      n += len;
    }
    return { nx: d.nx, ny: d.ny, nz: d.nz, cell: d.cell, rle: Buffer.from(Uint8Array.from(runs)).toString('base64') };
  }
  const old = toDense(presetClay('cup', PRINTERS.filament.minOpeningMm, 2));

  it('the form keeps its shape, size and volume, and stands on the bed', () => {
    expect(gridSize(2)).toEqual({ nx: 81, ny: 102, nz: 81 }); // the grid old files have
    const back = unpackClay(oldFile(old))!;
    expect(back.cell).toBe(1);
    expect({ nx: back.nx, ny: back.ny, nz: back.nz }).toEqual(gridSize(1));
    const was = fromDense(old);
    expect(Math.abs(clayVolume(back) / clayVolume(was) - 1)).toBeLessThan(0.02);
    const b0 = clayBounds(was)!, b1 = clayBounds(back)!;
    expect(b1.min[1]).toBe(0);
    for (let q = 0; q < 3; q++) { expect(Math.abs(b1.max[q] - b0.max[q])).toBeLessThanOrEqual(1.5); expect(Math.abs(b1.min[q] - b0.min[q])).toBeLessThanOrEqual(1.5); }
    // the surface is where it was: inside and outside agree away from it
    let x = 99, differ = 0;
    const rnd = () => ((x = (x * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (let n = 0; n < 5000; n++) {
      const px = (rnd() - 0.5) * 90, py = 1 + rnd() * 95, pz = (rnd() - 0.5) * 90;
      const dOld = densityAt(old, px, py, pz);
      if (Math.abs(dOld - ISO) < 40) continue; // within about 0.6 mm of the surface
      if ((dOld > ISO) !== insideClay(back, px, py, pz)) differ++;
    }
    expect(differ).toBe(0);
    const mesh = clayMesh(back);
    expect(checkWatertight(mesh.indices, mesh.positions.length / 3).badEdges).toBe(0);
  });

  it('the new format round-trips exactly and is much smaller than every sample', () => {
    const { clay } = dented();
    const packed = packClay(clay);
    expect(claysEqual(unpackClay(JSON.parse(JSON.stringify(packed)))!, clay)).toBe(true);
    expect(packed.states.length + packed.bricks.length).toBeLessThan(clay.nx * clay.ny * clay.nz / 10);
  });

  it('a 2 mm ramp resampled to 1 mm is a clean 1 mm ramp', () => {
    const d = emptyDense(2);
    // a slab of clay from y = 0 to y = 20.6, 2 mm cells
    for (let k = 1; k < d.nz - 1; k++) for (let j = 1; j < d.ny - 1; j++) for (let i = 1; i < d.nx - 1; i++) {
      d.data[i + d.nx * (j + d.ny * k)] = Math.round(ISO + ISO * Math.min(1, Math.max(-1, (20.6 - (j - 0.5) * 2) / 2)));
    }
    fixBed(d);
    const fine = resampleDense(d);
    const at = (y: number) => densityAt(fine, 3.3, y, -7.1);
    expect(at(20.6)).toBeCloseTo(ISO, -1);
    expect(at(19)).toBe(255);
    expect(at(22.6)).toBe(0);
    expect(at(20.1) - at(21.1)).toBeGreaterThan(110); // about ISO per mm
  });
});
