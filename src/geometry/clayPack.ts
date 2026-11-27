// Clay in a project file: the bricks the surface passes through, run-length packed, then
// base64. Pure TS. Air and solid bricks are one byte each before packing.

import { BRICK, BRICK_SAMPLES, CELL_MM, clayFromBlob, clayToBlob, fromDense, gridSize, resampleDense, sealDense, toDense, type Clay, type DenseClay } from './clay';

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function toBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = bytes[i + 1] ?? 0, c = bytes[i + 2] ?? 0;
    out += B64[a >> 2] + B64[((a & 3) << 4) | (b >> 4)]
      + (i + 1 < bytes.length ? B64[((b & 15) << 2) | (c >> 6)] : '=')
      + (i + 2 < bytes.length ? B64[c & 63] : '=');
  }
  return out;
}

function fromBase64(text: string): Uint8Array | null {
  if (text.length % 4 !== 0) return null;
  const pad = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((text.length / 4) * 3 - pad);
  let o = 0;
  for (let i = 0; i < text.length; i += 4) {
    let v = 0;
    for (let k = 0; k < 4; k++) {
      const ch = text[i + k];
      const d = ch === '=' ? 0 : B64.indexOf(ch);
      if (d < 0) return null;
      v = (v << 6) | d;
    }
    if (o < out.length) out[o++] = (v >> 16) & 255;
    if (o < out.length) out[o++] = (v >> 8) & 255;
    if (o < out.length) out[o++] = v & 255;
  }
  return out;
}

/** Runs as (count, value) byte pairs, count 1..255. */
function rle(D: Uint8Array): Uint8Array {
  const runs: number[] = [];
  for (let n = 0; n < D.length;) {
    const v = D[n];
    let len = 1;
    while (len < 255 && n + len < D.length && D[n + len] === v) len++;
    runs.push(len, v);
    n += len;
  }
  return Uint8Array.from(runs);
}

/** `size` bytes back from runs, or null if they don't add up to it. */
function unrle(runs: Uint8Array | null, size: number): Uint8Array | null {
  if (!runs || runs.length % 2 !== 0) return null;
  const D = new Uint8Array(size);
  let n = 0;
  for (let r = 0; r < runs.length; r += 2) {
    const len = runs[r];
    if (len === 0 || n + len > size) return null;
    D.fill(runs[r + 1], n, n + len);
    n += len;
  }
  return n === size ? D : null;
}

/** The clay in a file. Now: `states` (a byte per brick: 0 air, 1 solid, 2 stored) and
 *  `bricks` (the stored bricks' samples), both run-length packed. Before the brick grid
 *  (project versions 2 and 3): `rle`, every sample of a 2 mm grid. */
export type PackedClay = { nx: number; ny: number; nz: number; cell: number; states: string; bricks: string };
type OldPackedClay = { nx: number; ny: number; nz: number; cell: number; rle: string };

export function packClay(c: Clay): PackedClay {
  const blob = clayToBlob(c);
  return { nx: c.nx, ny: c.ny, nz: c.nz, cell: c.cell, states: toBase64(rle(blob.states)), bricks: toBase64(rle(blob.data)) };
}

const dim = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 4 && v <= 400;

/** The clay back from a file, or null if it is damaged. A grid saved with another cell size
 *  (2 mm, before the brick grid) is resampled to the working grid. The outermost samples are
 *  forced back to air, whatever the file says, so the surface is always closed. */
export function unpackClay(p: unknown): Clay | null {
  const o = p as Partial<PackedClay & OldPackedClay> | null;
  if (!o || typeof o !== 'object' || !dim(o.nx) || !dim(o.ny) || !dim(o.nz)) return null;
  if (typeof o.cell !== 'number' || !(o.cell > 0.1 && o.cell < 50) || o.nx * o.ny * o.nz > 8_000_000) return null;
  let dense: DenseClay;
  if (typeof o.rle === 'string') {
    const data = unrle(fromBase64(o.rle), o.nx * o.ny * o.nz);
    if (!data) return null;
    dense = { nx: o.nx, ny: o.ny, nz: o.nz, cell: o.cell, data };
  } else {
    if (typeof o.states !== 'string' || typeof o.bricks !== 'string') return null;
    const count = Math.ceil(o.nx / BRICK) * Math.ceil(o.ny / BRICK) * Math.ceil(o.nz / BRICK);
    const states = unrle(fromBase64(o.states), count);
    if (!states) return null;
    let stored = 0;
    for (const s of states) if (s === 2) stored++;
    const data = unrle(fromBase64(o.bricks), stored * BRICK_SAMPLES);
    const clay = data && clayFromBlob({ nx: o.nx, ny: o.ny, nz: o.nz, cell: o.cell, states, data });
    if (!clay) return null;
    dense = toDense(clay);
  }
  const size = gridSize();
  if (dense.cell !== CELL_MM || dense.nx !== size.nx || dense.ny !== size.ny || dense.nz !== size.nz) dense = resampleDense(dense);
  else sealDense(dense); // never clay on the edge or under the bed, and the base flat at y = 0
  return fromDense(dense);
}
