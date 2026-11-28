// Make the clay's field a true distance again. Pure TS.
//
// Edits (a deformation, smoothing, a cut) leave the field stretched, squeezed or blurred: its
// zero crossing, the surface, is right, but its values no longer measure the distance to it.
// redistance() rebuilds them from the surface outward, over a box of samples:
//   1. For samples next to the surface (a neighbor along an axis has the other sign), find
//      where the field crosses zero on the edges to those neighbors.
//   2. Fast sweeping (Zhao 2005), with the crossings as the boundary: each sample takes the
//      smallest distance its surroundings allow, in sweeps forward and back. A sample next
//      to the surface measures to the crossings themselves, so the crossings, and with them
//      the surface, stay exactly where they were.
// Values are clamped to the band; samples outside the box are left alone and act as its
// boundary. The layer under the bed is never written (fixBed owns it).

import { AIR, BAND_CELLS, ISO, SOLID, UNIT, fixBed, type DenseClay, type SampleBox } from './clay';

let F = new Float32Array(0), G = new Float32Array(0), fixed = new Uint8Array(0), near = new Uint8Array(0), list = new Int32Array(0);
let T = new Float32Array(0), S = new Float32Array(0), S2 = new Float32Array(0), where = new Int32Array(0);

/** Redistance the samples in `box` and a band around it (the whole grid by default). Returns
 *  the box of samples it may have written, or null if there was nothing to do. */
export function redistance(d: DenseClay, box?: SampleBox): SampleBox | null {
  const { nx, ny, nz, data: D } = d, sy = nx, sz = nx * ny;
  const pad = BAND_CELLS + 1;
  // the samples to rebuild: inside the grid's edge, above the bed layer
  const i0 = Math.max(1, (box?.i0 ?? 1) - pad), i1 = Math.min(nx - 2, (box?.i1 ?? nx) + pad);
  const j0 = Math.max(1, (box?.j0 ?? 1) - pad), j1 = Math.min(ny - 2, (box?.j1 ?? ny) + pad);
  const k0 = Math.max(1, (box?.k0 ?? 1) - pad), k1 = Math.min(nz - 2, (box?.k1 ?? nz) + pad);
  if (i1 < i0 || j1 < j0 || k1 < k0) return null;
  // a local copy with one more sample all round (the boundary), in cells
  const W = i1 - i0 + 3, H = j1 - j0 + 3, Dp = k1 - k0 + 3, WH = W * H, size = W * H * Dp;
  if (F.length < size) { F = new Float32Array(size); G = new Float32Array(size); fixed = new Uint8Array(size); near = new Uint8Array(size); list = new Int32Array(size); where = new Int32Array(size); }
  let any = false;
  for (let k = 0; k < Dp; k++) for (let j = 0; j < H; j++) {
    const src = (i0 - 1) + sy * (j0 - 1 + j) + sz * (k0 - 1 + k), dst = W * j + WH * k;
    const edge = j === 0 || k === 0 || j === H - 1 || k === Dp - 1;
    for (let i = 0; i < W; i++) {
      const v = D[src + i];
      F[dst + i] = G[dst + i] = (v - ISO) / UNIT;
      fixed[dst + i] = edge || i === 0 || i === W - 1 ? 1 : 0;
      if (v !== AIR && v !== SOLID) any = true;
    }
  }
  if (!any) return null; // no surface near: nothing to rebuild
  // only samples in or next to the band can change: list them, in grid order
  let count = 0;
  const LIM = BAND_CELLS - 0.02; // (air is stored half a step inside the band: -2.995)
  for (let k = 1; k < Dp - 1; k++) for (let j = 1; j < H - 1; j++) for (let i = 1; i < W - 1; i++) {
    const o = i + W * j + WH * k, f = F[o];
    if (f > -LIM && f < LIM) { list[count++] = o; continue; }
    const s = f > 0 ? LIM : -LIM; // clamped: in the list only if a neighbor is not at the same end
    if (F[o - 1] * s < LIM * LIM || F[o + 1] * s < LIM * LIM || F[o - W] * s < LIM * LIM || F[o + W] * s < LIM * LIM || F[o - WH] * s < LIM * LIM || F[o + WH] * s < LIM * LIM) list[count++] = o;
  }
  // 1. where the surface crosses the grid edges at each listed sample: how far along the edge,
  // in cells (the nearer of the two along each axis; 0 for none)
  if (T.length < 3 * count) T = new Float32Array(3 * count + 1024);
  for (let q = 0; q < count; q++) {
    const o = list[q], f = F[o], pos = f > 0;
    let cross = false;
    for (let axis = 0; axis < 3; axis++) {
      const st = axis === 0 ? 1 : axis === 1 ? W : WH;
      const a = F[o - st], b = F[o + st];
      let t = Infinity;
      if (a > 0 !== pos) t = f / (f - a);
      if (b > 0 !== pos) t = Math.min(t, f / (f - b));
      T[3 * q + axis] = t < Infinity ? Math.max(t, 1e-3) : 0;
      if (t < Infinity) cross = true;
    }
    G[o] = pos ? BAND_CELLS : -BAND_CELLS;
    near[o] = cross ? 1 : 0;
  }
  // 2. fast sweeping over the list, forward and back: each sample takes the distance d that
  // its surroundings allow, the solution of sum ((d - a) / h)^2 = 1 over the axes, where
  // along an axis the surface crosses within h cells (a = 0), or else the nearer neighbor is
  // at distance a (h = 1). The band is three cells deep, so a few rounds reach all of it.
  for (let sweep = 0; sweep < 8; sweep++) {
    for (let qq = 0; qq < count; qq++) {
      const q = sweep & 1 ? count - 1 - qq : qq, o = list[q];
      if (fixed[o]) continue;
      let a0: number, a1: number, a2: number, w0 = 1, w1 = 1, w2 = 1;
      if (near[o]) {
        const tx = T[3 * q], ty = T[3 * q + 1], tz = T[3 * q + 2];
        if (tx > 0) { a0 = 0; w0 = 1 / (tx * tx); } else a0 = Math.min(Math.abs(G[o - 1]), Math.abs(G[o + 1]));
        if (ty > 0) { a1 = 0; w1 = 1 / (ty * ty); } else a1 = Math.min(Math.abs(G[o - W]), Math.abs(G[o + W]));
        if (tz > 0) { a2 = 0; w2 = 1 / (tz * tz); } else a2 = Math.min(Math.abs(G[o - WH]), Math.abs(G[o + WH]));
      } else {
        a0 = Math.min(Math.abs(G[o - 1]), Math.abs(G[o + 1]));
        a1 = Math.min(Math.abs(G[o - W]), Math.abs(G[o + W]));
        a2 = Math.min(Math.abs(G[o - WH]), Math.abs(G[o + WH]));
      }
      // sort by a, nearest first
      if (a0 > a1) { let t = a0; a0 = a1; a1 = t; t = w0; w0 = w1; w1 = t; }
      if (a1 > a2) { let t = a1; a1 = a2; a2 = t; t = w1; w1 = w2; w2 = t; }
      if (a0 > a1) { let t = a0; a0 = a1; a1 = t; t = w0; w0 = w1; w1 = t; }
      if (a0 >= BAND_CELLS - 1) continue; // nothing nearer than the band's end
      // with the nearest axis alone, then with the next as long as the answer reaches past it
      let x = a0 + 1 / Math.sqrt(w0);
      if (x > a1) {
        let A = w0 + w1, B = w0 * a0 + w1 * a1, C = w0 * a0 * a0 + w1 * a1 * a1 - 1;
        x = (B + Math.sqrt(Math.max(0, B * B - A * C))) / A;
        if (x > a2) {
          A += w2; B += w2 * a2; C += w2 * a2 * a2;
          x = (B + Math.sqrt(Math.max(0, B * B - A * C))) / A;
        }
      }
      const cur = G[o];
      if (x < Math.abs(cur)) G[o] = cur > 0 ? x : -x;
    }
  }
  // 3. keep the surface where it was. It crosses an edge where the two ends' values are in
  // proportion, so it stays put if both ends were rescaled alike. Even out how much each
  // sample next to the surface was rescaled with the samples across its crossings.
  if (S.length < count) { S = new Float32Array(count + 1024); S2 = new Float32Array(count + 1024); }
  for (let q = 0; q < count; q++) { const o = list[q]; where[o] = q; S[q] = near[o] && !fixed[o] && F[o] !== 0 ? G[o] / F[o] : 1; }
  for (let round = 0; round < 4; round++) {
    for (let q = 0; q < count; q++) {
      const o = list[q];
      if (!near[o] || fixed[o]) { S2[q] = S[q]; continue; }
      const pos = F[o] > 0;
      let sum = S[q], n = 1;
      for (let m = 0; m < 6; m++) {
        const nb = o + (m === 0 ? -1 : m === 1 ? 1 : m === 2 ? -W : m === 3 ? W : m === 4 ? -WH : WH);
        if (F[nb] > 0 === pos || !near[nb] || fixed[nb]) continue;
        sum += S[where[nb]]; n++;
      }
      S2[q] = sum / n;
    }
    const t = S; S = S2; S2 = t;
  }
  for (let q = 0; q < count; q++) { const o = list[q]; if (near[o] && !fixed[o]) G[o] = Math.max(-BAND_CELLS, Math.min(BAND_CELLS, F[o] * S[q])); }
  // write back, clamped to the band, the sign as it was
  for (let q = 0; q < count; q++) {
    const o = list[q], g = G[o];
    const i = o % W, j = Math.floor(o / W) % H, k = Math.floor(o / WH);
    D[(i0 - 1 + i) + sy * (j0 - 1 + j) + sz * (k0 - 1 + k)] = g > 0 ? Math.min(SOLID, Math.max(0, Math.round(g * UNIT - 0.5))) : Math.max(AIR, Math.min(-1, Math.round(g * UNIT - 0.5)));
  }
  if (j0 <= BAND_CELLS) fixBed(d, i0, i1, k0, k1);
  return { i0, j0: j0 <= BAND_CELLS ? 0 : j0, k0, i1, j1, k1 };
}
