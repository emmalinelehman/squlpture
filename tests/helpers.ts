import type { ProfilePoint } from '../src/geometry';

/** Same tulip cup as reference/stl-export-reference.mjs: 40 mm base, swells to about 52 mm. */
export function testCupProfile(H = 50, rows = 100): ProfilePoint[] {
  const pts: ProfilePoint[] = [];
  for (let i = 0; i <= rows; i++) {
    const y = (i / rows) * H, u = y / H;
    pts.push({ r: 20 + 6 * Math.sin(Math.PI * 0.9 * u) - 1.5 * u, y });
  }
  return pts;
}

/** Straight-sided cone: r = r0 + slope * y. */
export function coneProfile(r0: number, slope: number, H: number, rows = 80): ProfilePoint[] {
  return Array.from({ length: rows + 1 }, (_, i) => {
    const y = (i / rows) * H;
    return { r: r0 + slope * y, y };
  });
}

/** Bud vase: round belly that pinches to a `neck` mm radius, then flares a little at the lip. */
export function budVaseProfile(neck = 6.5, H = 90, rows = 120): ProfilePoint[] {
  const smooth = (t: number) => { t = Math.min(Math.max(t, 0), 1); return t * t * (3 - 2 * t); };
  return Array.from({ length: rows + 1 }, (_, i) => {
    const y = (i / rows) * H, u = y / H;
    const belly = 12 + 14 * Math.sin(Math.PI * Math.min(u / 0.6, 1));
    const pinch = smooth((u - 0.45) / 0.3);
    const lip = 3 * smooth((u - 0.85) / 0.15);
    return { r: belly * (1 - pinch) + neck * pinch + lip, y };
  });
}

export type ParsedSTL = { header: string; triCount: number; normals: Float32Array; positions: Float32Array };

/** Minimal binary STL reader, used to test the bytes we actually write. */
export function parseBinarySTL(bytes: Uint8Array): ParsedSTL {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const header = String.fromCharCode(...bytes.subarray(0, 80)).replace(/\0+$/, '');
  const triCount = dv.getUint32(80, true);
  if (bytes.byteLength !== 84 + triCount * 50) throw new Error('STL size does not match triangle count');
  const normals = new Float32Array(triCount * 3), positions = new Float32Array(triCount * 9);
  let o = 84;
  for (let t = 0; t < triCount; t++) {
    for (let k = 0; k < 3; k++, o += 4) normals[t * 3 + k] = dv.getFloat32(o, true);
    for (let k = 0; k < 9; k++, o += 4) positions[t * 9 + k] = dv.getFloat32(o, true);
    o += 2;
  }
  return { header, triCount, normals, positions };
}

/** Shortest distance from point (r, y) to a polyline in the (r, y) plane. */
export function distanceToPolyline(r: number, y: number, line: ProfilePoint[]): number {
  let best = Infinity;
  for (let i = 0; i < line.length - 1; i++) {
    const a = line[i], b = line[i + 1];
    const dr = b.r - a.r, dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((r - a.r) * dr + (y - a.y) * dy) / (dr * dr + dy * dy)));
    best = Math.min(best, Math.hypot(r - (a.r + t * dr), y - (a.y + t * dy)));
  }
  return best;
}
