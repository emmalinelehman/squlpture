// Clay in a project file: run-length packed, then base64. Pure TS.
// Most of the grid is long runs of air (0) and solid clay (255), so this is small.

import { emptyClay, fixBed, type Clay } from './clay';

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

export type PackedClay = { nx: number; ny: number; nz: number; cell: number; rle: string };

/** Runs as (count, value) byte pairs, count 1..255. */
export function packClay(c: Clay): PackedClay {
  const D = c.data, runs: number[] = [];
  for (let n = 0; n < D.length;) {
    const v = D[n];
    let len = 1;
    while (len < 255 && n + len < D.length && D[n + len] === v) len++;
    runs.push(len, v);
    n += len;
  }
  return { nx: c.nx, ny: c.ny, nz: c.nz, cell: c.cell, rle: toBase64(Uint8Array.from(runs)) };
}

const dim = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 4 && v <= 400;

/** The clay back from a file, or null if it is damaged. The outermost samples are forced
 *  back to air, whatever the file says, so the surface is always closed. */
export function unpackClay(p: unknown): Clay | null {
  const o = p as Partial<PackedClay> | null;
  if (!o || typeof o !== 'object' || !dim(o.nx) || !dim(o.ny) || !dim(o.nz) || typeof o.rle !== 'string') return null;
  if (typeof o.cell !== 'number' || !(o.cell > 0.1 && o.cell < 50) || o.nx * o.ny * o.nz > 8_000_000) return null;
  const runs = fromBase64(o.rle);
  if (!runs || runs.length % 2 !== 0) return null;
  const clay = emptyClay(o.nx, o.ny, o.nz, o.cell), D = clay.data;
  let n = 0;
  for (let r = 0; r < runs.length; r += 2) {
    const len = runs[r];
    if (len === 0 || n + len > D.length) return null;
    D.fill(runs[r + 1], n, n + len);
    n += len;
  }
  if (n !== D.length) return null;
  const { nx, ny, nz } = clay;
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const edge = i === 0 || k === 0 || i === nx - 1 || j === ny - 1 || k === nz - 1;
    const o2 = i + nx * (j + ny * k);
    if (edge) D[o2] = 0;
  }
  fixBed(clay); // under the bed: never clay, and the base flat at y = 0
  return clay;
}
