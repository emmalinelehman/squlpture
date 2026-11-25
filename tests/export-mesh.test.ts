// Every export path must pass the watertight test (CLAUDE.md). Covers presets, both printers,
// both modes. Sculpted free-form clay is covered in clay.test.ts.
import { describe, expect, it } from 'vitest';
import {
  EXPORT_SEGMENTS, PRESETS, PRINTERS, bounds, buildExportMesh, checkWatertight, exportProfile, exportSTL, outlineVolume,
  exportOutline, presetShape, signedVolume, type Mesh, type PresetId, type PrinterId, type Shape,
} from '../src/geometry';
import { parseBinarySTL } from './helpers';

const printers: PrinterId[] = ['filament', 'resin'];

function presetFor(id: PresetId, pid: PrinterId, mode: 'hollow' | 'solid'): Shape {
  const p = PRINTERS[pid];
  return presetShape(id, { wallMm: p.wallMm, floorMm: p.floorMm, mode });
}

function expectSound(mesh: Mesh, shape: Shape) {
  const w = checkWatertight(mesh.indices, mesh.positions.length / 3);
  expect(w.badEdges).toBe(0);
  expect(signedVolume(mesh)).toBeGreaterThan(0);
  const b = bounds(mesh.positions);
  expect(b.min[1]).toBe(0);
  expect(b.max[1]).toBeCloseTo(shape.heightMm, 9);
}

describe.each(printers)('export on %s', pid => {
  it.each(Object.keys(PRESETS) as PresetId[])('preset %s is watertight in both modes', id => {
    for (const mode of ['hollow', 'solid'] as const) {
      const s = presetFor(id, pid, mode);
      expectSound(buildExportMesh(s, PRINTERS[pid], 64), s);
    }
  });

});

describe('export mesh', () => {
  const s = presetFor('vase', 'filament', 'hollow');

  it('uses 256 segments and rows about 0.5 mm apart, rebuilt from the shape', () => {
    expect(EXPORT_SEGMENTS).toBe(256);
    const prof = exportProfile(s, PRINTERS.filament);
    expect(prof.length).toBe(361); // 180 mm / 0.5 + 1
    expect(prof[0]).toEqual({ r: s.radii[0], y: 0 });
    expect(prof[prof.length - 1]).toEqual({ r: s.radii[s.radii.length - 1], y: 180 });
  });

  it('writes an STL that sits on z = 0 at the right height and size', () => {
    const { bytes, fileName } = exportSTL(s, PRINTERS.filament, new Date(2026, 10, 24, 14, 5));
    expect(fileName).toBe('squlpture-2026-11-24-1405.stl');
    const stl = parseBinarySTL(bytes);
    const b = bounds(stl.positions);
    expect(b.min[2]).toBe(0);
    expect(b.max[2]).toBeCloseTo(180, 3);
    expect(b.width).toBeCloseTo(2 * Math.max(...s.radii), 0);
  });

  it('volume from the outline matches the mesh within 0.1%', () => {
    const mesh = buildExportMesh(s, PRINTERS.filament);
    const a = outlineVolume(exportOutline(s, PRINTERS.filament)), b = signedVolume(mesh);
    expect(Math.abs(a - b) / b).toBeLessThan(0.001);
  });
});

describe('watertight check catches broken meshes', () => {
  const base = buildExportMesh(presetFor('cup', 'filament', 'hollow'), PRINTERS.filament, 32);
  const V = base.positions.length / 3;

  it('passes the intact mesh', () => {
    expect(checkWatertight(base.indices, V).ok).toBe(true);
  });

  it('fails with a missing triangle (a hole)', () => {
    const r = checkWatertight(base.indices.slice(3), V);
    expect(r.ok).toBe(false);
    expect(r.badEdges).toBe(3); // the removed edges are gone; their 3 reverses are left unpaired
  });

  it('fails with a flipped triangle', () => {
    const idx = base.indices.slice();
    [idx[0], idx[2]] = [idx[2], idx[0]];
    expect(checkWatertight(idx, V).ok).toBe(false);
  });

  it('fails with a duplicated triangle', () => {
    const idx = new Uint32Array([...base.indices, ...base.indices.slice(0, 3)]);
    expect(checkWatertight(idx, V).ok).toBe(false);
  });
});
