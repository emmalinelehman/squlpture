// SPEC.md section 6.3: every export path must pass these.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  bounds, checkWatertight, closedOutline, exportFileName, innerWall, revolve, signedVolume, toBinarySTL, toZUp,
  type Mesh, type OutlineOptions, type ProfilePoint,
} from '../src/geometry';
import { budVaseProfile, coneProfile, distanceToPolyline, parseBinarySTL, testCupProfile } from './helpers';

const HOLLOW: OutlineOptions = { mode: 'hollow', wall: 2, floor: 2.5, minOpening: 8 };
const SOLID: OutlineOptions = { mode: 'solid' };

const profiles: [string, ProfilePoint[]][] = [
  ['test cup', testCupProfile()],
  ['widening cone', coneProfile(15, 0.4, 60)],
  ['narrowing cone', coneProfile(30, -0.25, 70)],
  ['bud vase', budVaseProfile()],
];

const cases = profiles.flatMap(([name, p]) => [
  { name: `${name}, hollow`, profile: p, opts: HOLLOW },
  { name: `${name}, solid`, profile: p, opts: SOLID },
]);

function build(profile: ProfilePoint[], opts: OutlineOptions, segments = 64): Mesh {
  return revolve(closedOutline(profile, opts), segments);
}

describe.each(cases)('$name', ({ profile, opts }) => {
  const mesh = build(profile, opts);
  const H = profile[profile.length - 1].y;

  it('is watertight: every directed edge once, its reverse once', () => {
    const w = checkWatertight(mesh.indices, mesh.positions.length / 3);
    expect(w.badEdges).toBe(0);
    expect(w.ok).toBe(true);
  });

  it('has positive signed volume', () => {
    expect(signedVolume(mesh)).toBeGreaterThan(0);
  });

  it('has outer wall normals pointing away from the axis', () => {
    // outline points 1..profile.length are the outer wall rings
    const lo = mesh.rowStart[1], hi = mesh.rowStart[profile.length + 1];
    const P = mesh.positions, I = mesh.indices;
    let checked = 0;
    for (let t = 0; t < I.length; t += 3) {
      const [a, b, c] = [I[t], I[t + 1], I[t + 2]];
      if (![a, b, c].every(v => v >= lo && v < hi)) continue;
      const n = faceNormal(P, a, b, c);
      const cx = (P[a * 3] + P[b * 3] + P[c * 3]) / 3, cz = (P[a * 3 + 2] + P[b * 3 + 2] + P[c * 3 + 2]) / 3;
      expect(n[0] * cx + n[2] * cz).toBeGreaterThan(0);
      checked++;
    }
    expect(checked).toBe((profile.length - 1) * 64 * 2);
  });

  it('sits on z = 0 in the STL and is as tall as the profile', () => {
    const stl = parseBinarySTL(toBinarySTL(mesh));
    const b = bounds(stl.positions);
    expect(b.min[2]).toBe(0);
    expect(b.max[2]).toBeCloseTo(H, 4);
  });

  it('keeps winding through the Z-up conversion (normals still outward)', () => {
    const stl = parseBinarySTL(toBinarySTL(mesh));
    // signed volume of the triangle soup as written must stay positive
    let vol = 0;
    const S = stl.positions;
    for (let t = 0; t < stl.triCount; t++) {
      const o = t * 9;
      vol += S[o] * (S[o + 4] * S[o + 8] - S[o + 5] * S[o + 7])
        - S[o + 1] * (S[o + 3] * S[o + 8] - S[o + 5] * S[o + 6])
        + S[o + 2] * (S[o + 3] * S[o + 7] - S[o + 4] * S[o + 6]);
    }
    expect(vol / 6).toBeCloseTo(signedVolume(mesh), -1);
    expect(vol).toBeGreaterThan(0);
    // stored normals agree with the winding, and the outer wall faces away from the Z axis
    let outward = 0, outerFaces = 0;
    for (let t = 0; t < stl.triCount; t++) {
      const o = t * 9, n = stl.normals.subarray(t * 3, t * 3 + 3);
      const w = faceNormal(S, o / 3, o / 3 + 1, o / 3 + 2);
      expect(n[0] * w[0] + n[1] * w[1] + n[2] * w[2]).toBeGreaterThan(0.99);
      // outer wall faces: centroid radius matches the outer profile at that height
      const cx = (S[o] + S[o + 3] + S[o + 6]) / 3, cy = (S[o + 1] + S[o + 4] + S[o + 7]) / 3;
      const cz = (S[o + 2] + S[o + 5] + S[o + 8]) / 3;
      if (Math.abs(n[2]) > 0.95) continue; // floor, base and top caps
      if (distanceToPolyline(Math.hypot(cx, cy), cz, profile) > 0.2) continue;
      outerFaces++;
      if (n[0] * cx + n[1] * cy > 0) outward++;
    }
    expect(outerFaces).toBeGreaterThan(0);
    expect(outward).toBe(outerFaces);
  });
});

describe('Z-up conversion', () => {
  it('rotates (x, y, z) to (x, -z, y), which is a rotation, not a mirror', () => {
    expect(Array.from(toZUp(Float64Array.of(1, 2, 3)))).toEqual([1, -3, 2]);
    // columns of the map are images of the basis vectors; a rotation has determinant +1
    const ex = toZUp(Float64Array.of(1, 0, 0)), ey = toZUp(Float64Array.of(0, 1, 0)), ez = toZUp(Float64Array.of(0, 0, 1));
    const det = ex[0] * (ey[1] * ez[2] - ey[2] * ez[1]) - ey[0] * (ex[1] * ez[2] - ex[2] * ez[1]) + ez[0] * (ex[1] * ey[2] - ex[2] * ey[1]);
    expect(det).toBe(1);
    // up in Three.js (Y) becomes up in the slicer (Z)
    expect(Array.from(ey, x => x + 0)).toEqual([0, 0, 1]); // + 0 folds -0 into 0
  });
});

describe('hollow mode', () => {
  it('never lets the inner radius drop below minOpening / 2', () => {
    const profile = budVaseProfile(5); // outer neck 5 mm: horizontal offset alone would go to 3 mm
    const inner = innerWall(profile, 2, 8);
    expect(Math.min(...inner.map(p => p.r))).toBeGreaterThanOrEqual(4);
    const outline = closedOutline(profile, HOLLOW);
    const innerPart = outline.slice(profile.length + 1, -1);
    for (const p of innerPart) expect(p.r).toBeGreaterThanOrEqual(4);
  });

  it.each([
    ['widening', coneProfile(15, 0.6, 60)],
    ['narrowing', coneProfile(35, -0.35, 60)],
    ['steep', coneProfile(10, 1.2, 50, 120)],
  ] as const)('keeps wall thickness along the normal within 5%% of wallMm on a %s slope', (_, profile) => {
    const wall = 2;
    const inner = innerWall(profile, wall, 8);
    const H = profile[profile.length - 1].y;
    for (const p of inner) {
      if (p.y < 2 * wall || p.y > H - 2 * wall) continue; // the ends meet the floor and rim
      const d = distanceToPolyline(p.r, p.y, profile);
      expect(Math.abs(d - wall) / wall).toBeLessThan(0.05);
    }
  });

  it('is open at the top: no vertex on the axis at the rim, one at the floor', () => {
    const profile = testCupProfile();
    const outline = closedOutline(profile, HOLLOW);
    const onAxis = outline.filter(p => p.r === 0).map(p => p.y);
    expect(onAxis).toEqual([0, 2.5]);
  });

  it('floor sits at floorMm', () => {
    const outline = closedOutline(testCupProfile(), { ...HOLLOW, floor: 3 });
    expect(outline[outline.length - 1]).toEqual({ r: 0, y: 3 });
    expect(outline[outline.length - 2].y).toBe(3);
  });

  it('rejects a floor at or above the rim', () => {
    expect(() => closedOutline(coneProfile(10, 0, 5), { ...HOLLOW, floor: 5 })).toThrow();
  });
});

describe('port of reference/stl-export-reference.mjs', () => {
  // The reference wrote these with 192 segments. Same math in the same order means identical bytes.
  it.each([
    ['test-cup-hollow-50mm.stl', { mode: 'hollow', wall: 1.6, floor: 2, minOpening: 8 }],
    ['test-cup-solid-50mm.stl', { mode: 'solid' }],
  ] as const)('reproduces %s byte for byte', (file, opts) => {
    const expected = new Uint8Array(readFileSync(new URL(`../test-prints/${file}`, import.meta.url)));
    const actual = toBinarySTL(revolve(closedOutline(testCupProfile(), opts), 192));
    expect(actual.byteLength).toBe(expected.byteLength);
    expect(Buffer.compare(Buffer.from(actual), Buffer.from(expected))).toBe(0);
  });
});

describe('export file name', () => {
  it('is squlpture-YYYY-MM-DD-HHmm.stl in local time', () => {
    expect(exportFileName(new Date(2026, 0, 5, 9, 7))).toBe('squlpture-2026-01-05-0907.stl');
    expect(exportFileName(new Date(2026, 10, 24, 23, 59))).toBe('squlpture-2026-11-24-2359.stl');
  });
});

function faceNormal(P: ArrayLike<number>, a: number, b: number, c: number): [number, number, number] {
  const ux = P[b * 3] - P[a * 3], uy = P[b * 3 + 1] - P[a * 3 + 1], uz = P[b * 3 + 2] - P[a * 3 + 2];
  const vx = P[c * 3] - P[a * 3], vy = P[c * 3 + 1] - P[a * 3 + 1], vz = P[c * 3 + 2] - P[a * 3 + 2];
  const n: [number, number, number] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
  const len = Math.hypot(...n) || 1;
  return [n[0] / len, n[1] / len, n[2] / len];
}
