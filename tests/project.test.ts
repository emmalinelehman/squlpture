import { describe, expect, it } from 'vitest';
import { parseProject, serializeProject, type Project } from '../src/app/project';
import {
  PRINTERS, buildStroke, checkWatertight, clayBounds, clayMesh, claysEqual, fromDense, insideClay, packClay, presetClay, presetShape, sculpt, toDense, unpackClay,
  type ClayMemory,
} from '../src/geometry';
import { DEFAULT_LOOK } from '../src/render/looks';

const resin = PRINTERS.resin;
// a cup with a dent in one side: not round any more
const clay = presetClay('cup', resin.minOpeningMm);
{
  const memory: ClayMemory = new Map();
  const params = { strength: 12, fingerMm: 7, scoopMm: 9, palmMm: 22, grabMm: 16, volume: 0.6, smooth: 1.5 };
  for (let f = 0; f < 40; f++) {
    sculpt(clay, [{ id: 'a', kind: 'push', x: f === 0 ? 90 : 28, y: 45 }], memory, { dt: 1 / 30, nowMs: f * 33, angle: 0, prevAngle: 0, params });
  }
}
const strokes = [buildStroke([30, 40, 0, 50, 60, 5, 70, 65, -3], 'ribbon', 2.4, 10, 0)!, buildStroke([0, 70, 30, 0, 100, 30], 'line', 4, 4, 0)!];
const project: Project = { clay, strokes, printer: 'resin', preset: 'cup', look: { material: 'petg', tint: '#ffb15a' } };

function parsed(text: string): Project {
  const r = parseProject(text);
  if (!r.ok) throw new Error(r.error);
  return r.project;
}

describe('project files (SPEC.md 7)', () => {
  it('round-trips the clay and settings exactly', () => {
    const p = parsed(serializeProject(project));
    expect(p.printer).toBe('resin');
    expect(p.preset).toBe('cup');
    expect(p.look).toEqual(project.look);
    expect(claysEqual(p.clay, clay)).toBe(true);
    expect(p.strokes.map(s => [s.kind, s.thicknessMm, s.widthMm])).toEqual([['ribbon', 2.4, 10], ['line', 4, 4]]);
    for (let k = 0; k < 2; k++) {
      expect(p.strokes[k].points.length).toBe(strokes[k].points.length);
      p.strokes[k].points.forEach((v, i) => expect(v).toBeCloseTo(strokes[k].points[i], 2));
    }
  });

  it('a version 2 file (clay, no strokes) opens with no strokes', () => {
    const o = JSON.parse(serializeProject(project));
    delete o.strokes;
    const p = parsed(JSON.stringify({ ...o, version: 2 }));
    expect(p.strokes).toEqual([]);
    expect(claysEqual(p.clay, clay)).toBe(true);
  });

  it('rejects damaged strokes', () => {
    const o = JSON.parse(serializeProject(project));
    for (const bad of [null, 'x', { kind: 'blob', t: 2, w: 2, p: [0, 0, 0, 1, 1, 1] }, { kind: 'line', t: -1, w: 2, p: [0, 0, 0, 1, 1, 1] },
      { kind: 'line', t: 2, w: 2, p: [0, 0, 0, 1, 1] }, { kind: 'ribbon', t: 4, w: 2, p: [0, 0, 0, 1, 1, 1] }, { kind: 'line', t: 2, w: 2, p: [0, 0, 'a', 1, 1, 1] }]) {
      expect(parseProject(JSON.stringify({ ...o, strokes: [bad] })).ok).toBe(false);
    }
    expect(parseProject(JSON.stringify({ ...o, strokes: 'none' })).ok).toBe(false);
  });

  it('packs small enough for the browser autosave', () => {
    expect(serializeProject(project).length).toBeLessThan(600_000);
    expect(claysEqual(unpackClay(packClay(clay))!, clay)).toBe(true);
  });

  it('rejects files that are not projects, with a message', () => {
    for (const text of ['', 'solid ascii stl', '[]', 'null', '{"app":"other"}', '{"app":"squlpture","version":1}', '{"app":"squlpture","version":2}']) {
      const r = parseProject(text);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.length).toBeGreaterThan(10);
    }
  });

  it('rejects damaged clay', () => {
    const o = JSON.parse(serializeProject(project));
    for (const bad of [
      { bricks: 'not base64!' }, { bricks: o.clay.bricks.slice(0, 400) }, { states: o.clay.states.slice(0, 8) }, { nx: 0 }, { nx: 82 }, { ny: 'tall' }, { cell: -2 }, { nz: 100000 },
    ]) {
      expect(parseProject(JSON.stringify({ ...o, clay: { ...o.clay, ...bad } })).ok).toBe(false);
    }
  });

  it('a tampered file can never open the surface: the outermost samples come back as air', () => {
    const dense = toDense(clay);
    dense.data.fill(255);
    const full = fromDense(dense);
    const back = unpackClay(packClay(full))!;
    const mesh = clayMesh(back);
    expect(checkWatertight(mesh.indices, mesh.positions.length / 3).badEdges).toBe(0);
    expect(clayBounds(back)!.min[1]).toBe(0);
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
});

describe('version 1 project files (a round shape) still open', () => {
  const v1 = (shape: object) => JSON.stringify({ app: 'squlpture', version: 1, printer: 'resin', preset: 'cup', look: DEFAULT_LOOK, shape });
  const cup = presetShape('cup', { wallMm: resin.wallMm, floorMm: resin.floorMm, mode: 'hollow' });

  it('as clay of the same form, with a wall the grid can hold', () => {
    const p = parsed(v1(cup));
    expect(clayBounds(p.clay)!.max[1]).toBeCloseTo(cup.heightMm, 0);
    expect(insideClay(p.clay, 0, 50, 0)).toBe(false); // still a vessel
    expect(insideClay(p.clay, cup.radii[100] - 2, 45, 0)).toBe(true);
    const mesh = clayMesh(p.clay);
    expect(checkWatertight(mesh.indices, mesh.positions.length / 3).badEdges).toBe(0);
  });

  it('rejects a damaged shape', () => {
    for (const bad of [
      { radii: [] }, { radii: [10, -1, 10] }, { radii: [10, null, 10] }, { radii: 'x' }, { heightMm: 0 }, { heightMm: 'tall' },
      { mode: 'closed' }, { wallMm: -1 }, { floorMm: null },
    ]) {
      expect(parseProject(v1({ ...cup, ...bad })).ok).toBe(false);
    }
  });

  it('a hand-edited shape with wild numbers still opens as a closed solid', () => {
    const p = parsed(v1({ ...cup, heightMm: 9999, radii: [0.5, 500, 20, 3, 60], wallMm: 0.1, floorMm: 5000 }));
    const mesh = clayMesh(p.clay);
    expect(mesh.indices.length).toBeGreaterThan(0);
    expect(checkWatertight(mesh.indices, mesh.positions.length / 3).badEdges).toBe(0);
  });
});
