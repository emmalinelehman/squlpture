// Clay in a project file: the bricks near the surface, packed, then base64. Pure TS. Air and
// solid bricks are one byte each before packing.

import { AIR, BRICK, BRICK_SAMPLES, UNIT, clayFromBlob, clayToBlob, fromDense, gridSize, resampleDense, sealDense, toDense, workingCell, type Clay, type DenseClay } from './clay';
import { redistance } from './redistance';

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

/** Field values as bytes: each value as its step from the one before (the field is smooth,
 *  so steps are small), zigzag coded in one to three bytes of seven bits; a run of equal
 *  values (the clamped ends of the band) as a zero byte and its length. */
function packField(D: Int16Array): Uint8Array {
  const out: number[] = [];
  let prev = 0;
  for (let n = 0; n < D.length;) {
    const d = D[n] - prev;
    prev = D[n];
    n++;
    if (d === 0) {
      let run = 1;
      while (run < 256 && n < D.length && D[n] === prev) { run++; n++; }
      out.push(0, run - 1);
      continue;
    }
    let z = d > 0 ? d * 2 : -d * 2 - 1; // zigzag: small steps either way are small numbers
    while (z >= 128) { out.push((z & 127) | 128); z >>>= 7; }
    out.push(z);
  }
  return Uint8Array.from(out);
}

/** `size` values back, or null if the bytes don't add up to them. */
function unpackField(bytes: Uint8Array | null, size: number): Int16Array | null {
  if (!bytes) return null;
  const D = new Int16Array(size);
  let n = 0, prev = 0, p = 0;
  while (p < bytes.length) {
    let z = bytes[p++];
    if (z === 0) {
      if (p >= bytes.length) return null;
      const run = bytes[p++] + 1;
      if (n + run > size) return null;
      D.fill(prev, n, n + run);
      n += run;
      continue;
    }
    if (z & 128) {
      z &= 127;
      for (let shift = 7; ; shift += 7) {
        if (p >= bytes.length || shift > 14) return null;
        const b = bytes[p++];
        z |= (b & 127) << shift;
        if (!(b & 128)) break;
      }
    }
    prev += z & 1 ? -((z + 1) >> 1) : z >> 1;
    if (n >= size || prev < -32768 || prev > 32767) return null;
    D[n++] = prev;
  }
  return n === size ? D : null;
}

/** The clay in a file. Now (project version 5): `field` (the stored bricks' distance values,
 *  packed) and `states` (a byte per brick: 0 air, 1 solid, 2 stored; run-length packed).
 *  Before the distance field, 8-bit densities: version 4, `bricks` (the stored bricks) on a
 *  1 mm grid; versions 2 and 3, `rle`, every sample of a 2 mm grid. */
export type PackedClay = { nx: number; ny: number; nz: number; cell: number; states: string; field: string };
type OldPackedClay = { nx: number; ny: number; nz: number; cell: number; rle?: string; states?: string; bricks?: string };

export function packClay(c: Clay): PackedClay {
  const blob = clayToBlob(c);
  return { nx: c.nx, ny: c.ny, nz: c.nz, cell: c.cell, states: toBase64(rle(blob.states)), field: toBase64(packField(blob.data)) };
}

const dim = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 4 && v <= 400;

/** A grid of 8-bit densities (0 air .. 255 clay, the surface at 127.5, a ramp one cell wide
 *  each side) as a distance field: the ramp is the distance within a cell of the surface,
 *  and redistancing rebuilds the rest of the band from it. */
function fieldFromDensity(nx: number, ny: number, nz: number, cell: number, density: Uint8Array): DenseClay {
  const data = new Int16Array(density.length);
  for (let n = 0; n < density.length; n++) data[n] = Math.floor(((density[n] - 127.5) / 127.5) * UNIT);
  const d: DenseClay = { nx, ny, nz, cell, data };
  redistance(d);
  for (let n = 0; n < density.length; n++) if (density[n] === 0 && data[n] > AIR + UNIT) data[n] = Math.min(data[n], -UNIT); // air stays at least a cell out
  return d;
}

/** Stored bricks of 8-bit densities, in the layout of the brick grid, as every sample. */
function densityFromBricks(nx: number, ny: number, nz: number, states: Uint8Array, bricks: Uint8Array): Uint8Array {
  const bx = Math.ceil(nx / BRICK), by = Math.ceil(ny / BRICK), D = new Uint8Array(nx * ny * nz);
  let o = 0;
  for (let n = 0; n < states.length; n++) {
    if (states[n] === 0) continue;
    const oi = (n % bx) * BRICK, oj = (Math.floor(n / bx) % by) * BRICK, ok = Math.floor(n / (bx * by)) * BRICK;
    for (let lk = 0; lk < BRICK && ok + lk < nz; lk++) for (let lj = 0; lj < BRICK && oj + lj < ny; lj++) for (let li = 0; li < BRICK && oi + li < nx; li++) {
      D[oi + li + nx * (oj + lj + ny * (ok + lk))] = states[n] === 1 ? 255 : bricks[o + li + BRICK * (lj + BRICK * lk)];
    }
    if (states[n] === 2) o += BRICK_SAMPLES;
  }
  return D;
}

/** The clay back from a file, or null if it is damaged. Files from before the distance
 *  field are converted, and a grid saved with another cell size is resampled to the working
 *  grid (fine detail is lost going from 1 mm cells to 2 mm). The outermost samples are forced back to air, whatever the file says, so
 *  the surface is always closed. */
export function unpackClay(p: unknown): Clay | null {
  const o = p as Partial<PackedClay & OldPackedClay> | null;
  if (!o || typeof o !== 'object' || !dim(o.nx) || !dim(o.ny) || !dim(o.nz)) return null;
  if (typeof o.cell !== 'number' || !(o.cell > 0.1 && o.cell < 50) || o.nx * o.ny * o.nz > 8_000_000) return null;
  const count = Math.ceil(o.nx / BRICK) * Math.ceil(o.ny / BRICK) * Math.ceil(o.nz / BRICK);
  const storedIn = (states: Uint8Array) => states.reduce((n, s) => n + (s === 2 ? 1 : 0), 0);
  let dense: DenseClay;
  let converted = false;
  if (typeof o.field === 'string') {
    const states = typeof o.states === 'string' ? unrle(fromBase64(o.states), count) : null;
    if (!states) return null;
    const data = unpackField(fromBase64(o.field), storedIn(states) * BRICK_SAMPLES);
    const clay = data && clayFromBlob({ nx: o.nx, ny: o.ny, nz: o.nz, cell: o.cell, states, data });
    if (!clay) return null;
    dense = toDense(clay);
  } else if (typeof o.rle === 'string') {
    const density = unrle(fromBase64(o.rle), o.nx * o.ny * o.nz);
    if (!density) return null;
    dense = fieldFromDensity(o.nx, o.ny, o.nz, o.cell, density);
    converted = true;
  } else {
    if (typeof o.states !== 'string' || typeof o.bricks !== 'string') return null;
    const states = unrle(fromBase64(o.states), count);
    if (!states || states.some(s => s > 2)) return null;
    const bricks = unrle(fromBase64(o.bricks), storedIn(states) * BRICK_SAMPLES);
    if (!bricks) return null;
    dense = fieldFromDensity(o.nx, o.ny, o.nz, o.cell, densityFromBricks(o.nx, o.ny, o.nz, states, bricks));
    converted = true;
  }
  const size = gridSize();
  if (dense.cell !== workingCell() || dense.nx !== size.nx || dense.ny !== size.ny || dense.nz !== size.nz) { dense = resampleDense(dense); converted = true; }
  sealDense(dense); // never clay on the edge or under the bed, and the base flat at y = 0
  if (converted) { redistance(dense); sealDense(dense); }
  return fromDense(dense);
}
