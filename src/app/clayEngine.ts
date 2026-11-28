// The sculpt engine: owns the clay while it is being shaped, runs the tools on it and
// rebuilds the display mesh of the blocks that changed. Pure: no DOM, no Three.js. It runs in
// the sculpt worker (sculptWorker.ts), or on the main thread where workers are not available.
//
// The app keeps its own copy of the clay (for undo, saving, export and the stroke checks);
// each result carries the bricks that changed, and the app puts them into its copy.

import {
  allChunks, applyBricks, buildChunk, chunksOfBricks, clayFromBlob, clayToBlob, emptyClay, sculpt,
  type ChunkMesh, type Clay, type ClayBlob, type ClayContact, type ClayMemory, type ClayParams, type ContactState, type SquashScale,
} from '../geometry';

/** How the display mesh is built: the overhang tint's limit (degrees, null for none), and
 *  whether to mesh every sample (1) or every other one (2: a quarter of the triangles). */
export type Display = { overhangDeg: number | null; step: number };

export type EngineRequest =
  /** replace the clay (start, undo, a preset, an opened project); `epoch` marks its results */
  | ({ type: 'load'; clay: ClayBlob; epoch: number } & Display)
  /** rebuild the whole display mesh (the overhang tint or the mesh step changed) */
  | ({ type: 'remesh' } & Display)
  /** one step of sculpting */
  | ({ type: 'frame'; contacts: ClayContact[]; dt: number; nowMs: number; angle: number; prevAngle: number; params: ClayParams } & Display);

export type BrickPatch = { index: Int32Array; states: Uint8Array; data: Int16Array };

export type EngineResult = {
  epoch: number;
  kind: EngineRequest['type'];
  /** the clay changed: `patch` holds the bricks that did */
  changed: boolean;
  patch: BrickPatch | null;
  /** display blocks to replace; with `full`, every block not listed is gone */
  chunks: ChunkMesh[];
  full: boolean;
  states: [string, ContactState][];
  acting: string[];
  removedMm3: number;
  squash: SquashScale | null;
  baked: SquashScale | null;
  /** contacts are remembered or a squash is open: keep sending frames, even without contacts */
  active: boolean;
  sculptMs: number;
  meshMs: number;
};

export class ClayEngine {
  private clay: Clay = emptyClay();
  private memory: ClayMemory = new Map();
  private epoch = 0;

  handle(req: EngineRequest): EngineResult {
    const res: EngineResult = {
      epoch: this.epoch, kind: req.type, changed: false, patch: null, chunks: [], full: false, states: [], acting: [], removedMm3: 0,
      squash: null, baked: null, active: false, sculptMs: 0, meshMs: 0,
    };
    let dirty: number[] | 'all' = [];
    if (req.type === 'load') {
      this.clay = clayFromBlob(req.clay) ?? emptyClay();
      this.memory = new Map();
      res.epoch = this.epoch = req.epoch;
      dirty = 'all';
    } else if (req.type === 'remesh') {
      dirty = 'all';
    } else {
      const t0 = performance.now();
      const f = sculpt(this.clay, req.contacts, this.memory, { dt: req.dt, nowMs: req.nowMs, angle: req.angle, prevAngle: req.prevAngle, params: req.params });
      res.sculptMs = performance.now() - t0;
      res.changed = f.changed;
      res.states = [...f.states];
      res.acting = [...f.acting];
      res.removedMm3 = f.removedMm3;
      res.squash = f.squash;
      res.baked = f.baked;
      res.active = this.memory.size > 0 || !!f.squash || f.open;
      if (f.bricks.length) {
        const blob = clayToBlob(this.clay, f.bricks);
        res.patch = { index: Int32Array.from(f.bricks), states: blob.states, data: blob.data };
        dirty = chunksOfBricks(this.clay, f.bricks);
      }
    }
    const t1 = performance.now();
    res.full = dirty === 'all';
    for (const key of dirty === 'all' ? allChunks(this.clay) : dirty) {
      const chunk = buildChunk(this.clay, key, req.overhangDeg, req.step);
      if (chunk.indices.length || !res.full) res.chunks.push(chunk); // a full list leaves empty blocks out
    }
    res.meshMs = performance.now() - t1;
    return res;
  }
}

/** The buffers of a result, to hand over to the other thread instead of copying. */
export function resultTransfers(r: EngineResult): ArrayBuffer[] {
  const out: ArrayBuffer[] = [];
  const add = (a: { buffer: ArrayBufferLike } | null) => { if (a && a.buffer.byteLength) out.push(a.buffer as ArrayBuffer); };
  if (r.patch) { add(r.patch.index); add(r.patch.states); add(r.patch.data); }
  for (const c of r.chunks) { add(c.positions); add(c.normals); add(c.colors); add(c.indices); }
  return out;
}

/** Put a result's changed bricks into the app's copy of the clay. */
export function applyPatch(clay: Clay, patch: BrickPatch): boolean {
  return applyBricks(clay, patch.index, patch.states, patch.data);
}
