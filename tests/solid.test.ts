// The print solid: the form and every stroke that prints, merged into one watertight mesh.
import { describe, expect, it } from 'vitest';
import {
  PRINTERS, axisToClay, bounds, buildStroke, checkStrokes, checkWatertight, clayFromShape, clayVolume, emptyClay, meshPieces, presetShape,
  signedVolume, solidCellMm, solidMesh, toBinarySTL, type AirStroke, type Mesh, type StrokeKind,
} from '../src/geometry';
import { parseBinarySTL } from './helpers';

const printer = PRINTERS.filament;
const lump = clayFromShape(presetShape('lump', { wallMm: 4, floorMm: 4, mode: 'solid' }), printer.minOpeningMm);
const cup = clayFromShape(presetShape('cup', { wallMm: 4, floorMm: 4, mode: 'hollow' }), printer.minOpeningMm);

const ring = (x: number, y: number, turns: number, kind: StrokeKind = 'line', t = 4, w = 12, wobble = 0) => {
  const raw: number[] = [];
  for (let k = 0; k <= 400; k++) {
    const a = (k / 400) * turns * 2 * Math.PI;
    raw.push(...axisToClay(x + wobble * Math.sin(a * 3), y + wobble * Math.cos(a * 2), a));
  }
  return buildStroke(raw, kind, t, w, 3)!;
};
const seg = (a: number[], b: number[], kind: StrokeKind = 'line', t = 4, w = 12) => {
  const raw: number[] = [];
  for (let k = 0; k <= 60; k++) for (let c = 0; c < 3; c++) raw.push(a[c] + ((b[c] - a[c]) * k) / 60);
  return buildStroke(raw, kind, t, w, 3)!;
};

/** The mesh is one closed, consistently wound solid with no shared positions and nothing under the bed. */
function expectPrintable(mesh: Mesh, pieces = 1) {
  expect(mesh.indices.length).toBeGreaterThan(0);
  const w = checkWatertight(mesh.indices, mesh.positions.length / 3);
  expect(w.badEdges).toBe(0);
  expect(signedVolume(mesh)).toBeGreaterThan(0);
  expect(meshPieces(mesh)).toBe(pieces);
  // STL is positions only: every vertex must have its own position or slicers merge them
  const seen = new Set<string>();
  const P = mesh.positions;
  for (let i = 0; i < P.length; i += 3) seen.add(`${Math.fround(P[i])},${Math.fround(P[i + 1])},${Math.fround(P[i + 2])}`);
  expect(seen.size).toBe(P.length / 3);
  expect(bounds(P).min[1]).toBeGreaterThanOrEqual(-1e-9);
}

describe('print solid', () => {
  it('the form alone: watertight, one piece, the same volume as the clay', () => {
    const mesh = solidMesh(lump, []);
    expectPrintable(mesh);
    expect(signedVolume(mesh) / clayVolume(lump)).toBeCloseTo(1, 1);
    expect(bounds(mesh.positions).min[1]).toBeCloseTo(0, 1); // flat on the bed
  });

  it('a hollow cup alone stays hollow and open', () => {
    const mesh = solidMesh(cup, []);
    expectPrintable(mesh);
    expect(signedVolume(mesh) / clayVolume(cup)).toBeCloseTo(1, 1);
  });

  it('form, a ring ribbon, a line and a handle loop merge into one solid', () => {
    const strokes: AirStroke[] = [
      ring(36, 35, 1, 'ribbon', 2, 10),                 // a band round the waist
      seg([20, 60, 0], [20, 110, 10]),                    // a line rising out of the top
      seg([20, 108, 10], [60, 120, -10], 'line', 3),      // off the end of that line, into the air
    ];
    expect(checkStrokes(lump, strokes, printer.minWallMm).every(s => s.valid)).toBe(true);
    const mesh = solidMesh(lump, strokes);
    expectPrintable(mesh);
    const b = bounds(mesh.positions);
    expect(b.max[1]).toBeGreaterThan(118); // the strokes are in it
    expect(b.max[0]).toBeGreaterThan(60);
    expect(signedVolume(mesh)).toBeGreaterThan(clayVolume(lump) + 1500);
  });

  it('a stroke that crosses itself many times is still one closed solid', () => {
    const tangle = ring(37, 30, 3, 'line', 5, 5, 8);
    const mesh = solidMesh(lump, [tangle]);
    expectPrintable(mesh);
  });

  it('a stroke at the printer’s minimum thickness survives as one piece', () => {
    const thin = seg([20, 60, 0], [20, 100, 0], 'line', printer.minWallMm);
    expect(solidCellMm([thin])).toBeLessThanOrEqual(printer.minWallMm / 1.8 + 1e-9);
    const mesh = solidMesh(lump, [thin]);
    expectPrintable(mesh);
    expect(bounds(mesh.positions).max[1]).toBeGreaterThan(99); // the whole line is there
  });

  it('a thin ribbon at the minimum thickness, edge on and face on, survives', () => {
    const r = ring(36, 40, 1, 'ribbon', printer.minWallMm, 8);
    expectPrintable(solidMesh(lump, [r]));
  });

  it('strokes reaching outside the clay grid are kept whole', () => {
    const far = seg([20, 60, 0], [20, 260, 0]); // the grid stops near 200 mm
    const mesh = solidMesh(lump, [far]);
    expectPrintable(mesh);
    expect(bounds(mesh.positions).max[1]).toBeGreaterThan(259);
  });

  it('a stroke below the bed is cut flat at the bed', () => {
    const under = seg([0, -10, 30], [0, 20, 30]); // pokes out of the lump's side, down through the bed
    const mesh = solidMesh(lump, [under]);
    expectPrintable(mesh);
    expect(bounds(mesh.positions).min[1]).toBeCloseTo(0, 2);
  });

  it('strokes on an empty grid on their own are still a closed solid', () => {
    const mesh = solidMesh(emptyClay(), [seg([0, 2, 0], [0, 40, 0])]);
    expectPrintable(mesh);
  });

  it('nothing at all is an empty mesh', () => {
    expect(solidMesh(emptyClay(), []).indices.length).toBe(0);
  });

  it('random sessions of strokes always give a closed solid', { timeout: 120_000 }, () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let session = 0; session < 4; session++) {
      const strokes: AirStroke[] = [];
      for (let k = 0; k < 4; k++) {
        const kind: StrokeKind = rnd() < 0.5 ? 'line' : 'ribbon';
        const t = 1.2 + rnd() * 5;
        strokes.push(rnd() < 0.5
          ? ring(25 + rnd() * 30, 10 + rnd() * 80, 0.3 + rnd() * 1.5, kind, t, t + rnd() * 14, rnd() * 10)
          : seg([rnd() * 60 - 30, rnd() * 90, rnd() * 60 - 30], [rnd() * 120 - 60, rnd() * 140, rnd() * 120 - 60], kind, t, t + rnd() * 14));
      }
      const mesh = solidMesh(lump, strokes);
      const w = checkWatertight(mesh.indices, mesh.positions.length / 3);
      expect(w.badEdges).toBe(0);
      expect(signedVolume(mesh)).toBeGreaterThan(0);
    }
  });

  it('round-trips through binary STL with every triangle', () => {
    const mesh = solidMesh(lump, [ring(36, 35, 1)]);
    const stl = parseBinarySTL(toBinarySTL(mesh));
    expect(stl.triCount).toBe(mesh.indices.length / 3);
  });
});

