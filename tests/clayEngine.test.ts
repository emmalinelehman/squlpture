// The sculpt engine (what runs in the sculpt worker), driven through its messages.
import { describe, expect, it } from 'vitest';
import { ClayEngine, applyPatch, resultTransfers, type EngineResult } from '../src/app/clayEngine';
import {
  PRINTERS, checkWatertight, clayFromBlob, clayMesh, clayToBlob, claysEqual, cloneClay, meshClay, presetClay, signedVolume,
  type ChunkMesh, type Clay, type ClayContact,
} from '../src/geometry';

const params = { strength: 20, fingerMm: 7, scoopMm: 9, palmMm: 22, grabMm: 16, volume: 1 };
const lump = presetClay('lump', PRINTERS.filament.minOpeningMm, 1); // fine detail, the heavier case
const coarse = presetClay('lump', PRINTERS.filament.minOpeningMm, 2);

/** The app's side: its own copy of the clay and the display blocks, fed only by results that
 *  went through a structured clone, as they do between threads. */
class Mirror {
  clay: Clay;
  chunks = new Map<number, ChunkMesh>();
  results: EngineResult[] = [];
  constructor(readonly engine: ClayEngine, start: Clay) {
    this.clay = cloneClay(start);
    this.take(engine.handle({ type: 'load', clay: clayToBlob(start), epoch: 1, overhangDeg: null, step: 1 }));
  }
  take(result: EngineResult): EngineResult {
    const r = structuredClone(result, { transfer: resultTransfers(result) });
    this.results.push(r);
    if (r.patch) expect(applyPatch(this.clay, r.patch)).toBe(true);
    if (r.full) this.chunks.clear();
    for (const c of r.chunks) { if (c.indices.length) this.chunks.set(c.key, c); else this.chunks.delete(c.key); }
    return r;
  }
  frame(contacts: ClayContact[], f: number, rpm = 0): EngineResult {
    const w = (rpm * 2 * Math.PI) / 60 / 30;
    return this.take(this.engine.handle({ type: 'frame', contacts, dt: 1 / 30, nowMs: f * 33.3, angle: w * (f + 1), prevAngle: w * f, params, overhangDeg: null, step: 1 }));
  }
  triangles(): number {
    let n = 0;
    for (const c of this.chunks.values()) n += c.indices.length / 3;
    return n;
  }
}

/** every display block as a fresh engine builds it from this clay */
function freshChunks(clay: Clay): Map<number, ChunkMesh> {
  const r = new ClayEngine().handle({ type: 'load', clay: clayToBlob(clay), epoch: 1, overhangDeg: null, step: 1 });
  return new Map(r.chunks.map(c => [c.key, c]));
}

describe('sculpt engine', () => {
  it('loads a clay and returns its whole display surface, block by block', () => {
    const m = new Mirror(new ClayEngine(), lump);
    const r = m.results[0];
    expect(r.full).toBe(true);
    expect(r.epoch).toBe(1);
    expect(m.chunks.size).toBeGreaterThan(8);
    // the blocks together are the surface: as many triangles as meshing the clay in one piece
    expect(m.triangles()).toBe(meshClay(lump).indices.length / 3);
    for (const c of m.chunks.values()) {
      expect(c.normals.length).toBe(c.positions.length);
      expect(c.colors).toBeNull();
      expect(Math.max(...c.indices)).toBeLessThan(c.positions.length / 3);
    }
  });

  it('a touch changes only some bricks and blocks, and the app’s copy stays the same as the engine’s', () => {
    const engine = new ClayEngine(), m = new Mirror(engine, lump);
    let changed = 0, rebuilt = 0, acted = 0;
    for (let f = 0; f < 30; f++) {
      const r = m.frame([{ id: 'a', kind: 'push', x: f === 0 ? 90 : 30, y: 35 }], f);
      expect(r.full).toBe(false);
      if (r.changed) { changed++; expect(r.patch!.index.length).toBeGreaterThan(0); expect(r.patch!.index.length).toBeLessThan(lump.bricks.length / 20); }
      rebuilt = Math.max(rebuilt, r.chunks.length);
      if (r.acting.includes('a')) acted++;
      expect(r.changed).toBe(r.patch !== null);
    }
    expect(changed).toBeGreaterThan(5);
    expect(rebuilt).toBeGreaterThan(0);
    expect(rebuilt).toBeLessThan(m.chunks.size); // never the whole surface
    expect(acted).toBeGreaterThan(5);
    expect(claysEqual(m.clay, lump)).toBe(false);
    // the engine's clay, read back through a load of the mirror into a second engine
    const fresh = freshChunks(m.clay);
    expect([...m.chunks.keys()].sort()).toEqual([...fresh.keys()].sort());
    for (const [key, c] of fresh) {
      const mine = m.chunks.get(key)!;
      expect(Buffer.compare(new Uint8Array(mine.positions.buffer), new Uint8Array(c.positions.buffer))).toBe(0);
      expect(Buffer.compare(new Uint8Array(mine.normals.buffer), new Uint8Array(c.normals.buffer))).toBe(0);
      expect(Buffer.compare(new Uint8Array(mine.indices.buffer), new Uint8Array(c.indices.buffer))).toBe(0);
    }
  });

  it.each([1, 2, 3])('random session #%i: the blocks on screen are always exactly the surface of the clay, which stays closed', seed => {
    let x = seed * 7919;
    const rnd = () => ((x = (x * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const m = new Mirror(new ClayEngine(), coarse);
    const kinds: ClayContact['kind'][] = ['push', 'push', 'scoop', 'grab', 'palm'];
    let f = 0;
    for (let stroke = 0; stroke < 6; stroke++) {
      const kind = kinds[Math.floor(rnd() * kinds.length)], rpm = rnd() < 0.5 ? 30 : 0;
      const side = rnd() < 0.5 ? -1 : 1, y0 = 5 + rnd() * 75, x1 = side * (5 + rnd() * 30), y1 = 5 + rnd() * 60;
      for (let s = 0; s <= 12; s++, f++) {
        const t = s / 12;
        m.frame([{ id: `h${stroke}`, kind, x: side * 60 + (x1 - side * 60) * t, y: y0 + (y1 - y0) * t }], f, rpm);
      }
      f += 20; // long enough apart that the next contact is a new one
    }
    expect(m.results.some(r => r.changed)).toBe(true);
    const fresh = freshChunks(m.clay);
    expect([...m.chunks.keys()].sort()).toEqual([...fresh.keys()].sort());
    for (const [key, c] of fresh) expect(Buffer.compare(new Uint8Array(m.chunks.get(key)!.positions.buffer), new Uint8Array(c.positions.buffer))).toBe(0);
    const mesh = clayMesh(m.clay);
    expect(checkWatertight(mesh.indices, mesh.positions.length / 3).badEdges).toBe(0);
    expect(m.triangles()).toBe(mesh.indices.length / 3);
  }, 60_000);

  it('a load starts a new epoch and forgets the contacts; a remesh tints overhangs', () => {
    const engine = new ClayEngine(), m = new Mirror(engine, lump);
    m.frame([{ id: 'a', kind: 'push', x: 90, y: 35 }], 0);
    expect(m.results.at(-1)!.active).toBe(true); // it remembers the contact
    const cup = presetClay('bowl', PRINTERS.filament.minOpeningMm);
    const r = m.take(engine.handle({ type: 'load', clay: clayToBlob(cup), epoch: 2, overhangDeg: null, step: 1 }));
    expect(r.epoch).toBe(2);
    expect(r.full).toBe(true);
    expect(m.triangles()).toBe(meshClay(cup).indices.length / 3);
    expect(m.frame([], 1).active).toBe(false);
    const tinted = m.take(engine.handle({ type: 'remesh', overhangDeg: 45, step: 1 }));
    expect(tinted.full).toBe(true);
    // a bowl's outside leans out by more than 45 degrees low down: some vertices are tinted
    expect(tinted.chunks.some(c => c.colors && c.colors.some(v => v < 1))).toBe(true);
    expect(clayFromBlob(clayToBlob(cup))).not.toBeNull();
  });

  it('the lighter display mesh (every other sample) has about a quarter of the triangles and the same shape', () => {
    const engine = new ClayEngine(), m = new Mirror(engine, lump);
    const full = m.triangles();
    m.take(engine.handle({ type: 'remesh', overhangDeg: null, step: 2 }));
    expect(m.triangles()).toBeGreaterThan(full / 5);
    expect(m.triangles()).toBeLessThan(full / 3);
    // as one mesh it is closed, and encloses the same volume within 2%
    const coarse = meshClay(lump, undefined, false, 2), fine = meshClay(lump);
    expect(checkWatertight(coarse.indices, coarse.positions.length / 3).badEdges).toBe(0);
    const vol = (mesh: { positions: Float64Array; indices: Uint32Array }) => signedVolume(mesh);
    expect(Math.abs(vol(coarse) / vol(fine) - 1)).toBeLessThan(0.02);
    // a touch still rebuilds only the blocks it changed, at the same step
    const r = m.take(engine.handle({ type: 'frame', contacts: [{ id: 'a', kind: 'push', x: 90, y: 35 }], dt: 1 / 30, nowMs: 0, angle: 0, prevAngle: 0, params, overhangDeg: null, step: 2 }));
    expect(r.full).toBe(false);
  });
});
