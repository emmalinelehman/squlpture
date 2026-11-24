import { describe, expect, it } from 'vitest';
import { parseProject, serializeProject, type Project } from '../src/app/project';
import { PRINTERS, ROWS, buildExportMesh, checkWatertight, clampShape, presetShape, shapeLimits } from '../src/geometry';
import { DEFAULT_LOOK } from '../src/render/looks';

const resin = PRINTERS.resin;
const cup = presetShape('cup', { wallMm: resin.wallMm, floorMm: resin.floorMm, mode: 'hollow' });
const project: Project = {
  shape: clampShape(cup, shapeLimits(cup, resin)), // as the app holds it: inside the printer's limits
  printer: 'resin',
  preset: 'cup',
  look: { material: 'petg', tint: '#ffb15a' },
};

function parsed(text: string): Project {
  const r = parseProject(text);
  if (!r.ok) throw new Error(r.error);
  return r.project;
}

describe('project files (SPEC.md 7)', () => {
  it('round-trips the shape and settings', () => {
    const p = parsed(serializeProject(project));
    expect(p.printer).toBe('resin');
    expect(p.preset).toBe('cup');
    expect(p.look).toEqual(project.look);
    expect(p.shape.mode).toBe('hollow');
    expect(p.shape.heightMm).toBe(project.shape.heightMm);
    expect(p.shape.wallMm).toBe(project.shape.wallMm);
    expect(p.shape.radii).toHaveLength(ROWS);
    p.shape.radii.forEach((r, i) => expect(r).toBeCloseTo(project.shape.radii[i], 3));
  });

  it('is a small file', () => {
    expect(serializeProject(project).length).toBeLessThan(4000);
  });

  it('rejects files that are not projects, with a message', () => {
    for (const text of ['', 'solid ascii stl', '[]', 'null', '{"app":"other"}', '{"app":"squlpture","version":1}']) {
      const r = parseProject(text);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.length).toBeGreaterThan(10);
    }
  });

  it('rejects a damaged shape', () => {
    const o = JSON.parse(serializeProject(project));
    for (const bad of [
      { radii: [] }, { radii: [10, -1, 10] }, { radii: [10, null, 10] }, { radii: 'x' }, { heightMm: 0 }, { heightMm: 'tall' },
      { mode: 'closed' }, { wallMm: -1 }, { floorMm: null },
    ]) {
      expect(parseProject(JSON.stringify({ ...o, shape: { ...o.shape, ...bad } })).ok).toBe(false);
    }
  });

  it('rejects a project from a newer version', () => {
    const o = JSON.parse(serializeProject(project));
    expect(parseProject(JSON.stringify({ ...o, version: 99 })).ok).toBe(false);
  });

  it('falls back to defaults for settings it does not know', () => {
    const o = JSON.parse(serializeProject(project));
    const p = parsed(JSON.stringify({ ...o, printer: 'laser', preset: 'teapot', look: { material: 'gold', tint: 'red' } }));
    expect(p.printer).toBe('filament');
    expect(p.preset).toBe('lump');
    expect(p.look).toEqual(DEFAULT_LOOK);
  });

  it('resamples and clamps a hand-edited shape so it still exports watertight', () => {
    const o = JSON.parse(serializeProject(project));
    const p = parsed(JSON.stringify({ ...o, shape: { ...o.shape, heightMm: 9999, radii: [0.5, 500, 20, 3, 60], wallMm: 0.1, floorMm: 5000 } }));
    const lim = shapeLimits(p.shape, resin);
    expect(p.shape.radii).toHaveLength(ROWS);
    expect(p.shape.heightMm).toBe(lim.maxH);
    expect(p.shape.wallMm).toBe(resin.minWallMm);
    for (const r of p.shape.radii) {
      expect(r).toBeGreaterThanOrEqual(lim.minR);
      expect(r).toBeLessThanOrEqual(lim.maxR);
    }
    const mesh = buildExportMesh(p.shape, resin, 48);
    expect(checkWatertight(mesh.indices, mesh.positions.length / 3).badEdges).toBe(0);
  });
});
