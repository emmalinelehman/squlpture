import { describe, expect, it } from 'vitest';
import { PRINTERS, exportProfile, overhangOfNormal, presetShape, steepestOverhang } from '../src/geometry';

describe('overhang from a surface normal (preview tint, SPEC.md 5)', () => {
  it('is 0 for vertical walls and walls that lean back', () => {
    expect(overhangOfNormal(0)).toBe(0);
    expect(overhangOfNormal(0.7)).toBe(0);
  });

  it('is the angle from vertical for walls that lean out', () => {
    expect(overhangOfNormal(-Math.SQRT1_2)).toBeCloseTo(45, 9);
    expect(overhangOfNormal(-1)).toBeCloseTo(90, 9);
  });

  it('agrees with the export check on a real profile', () => {
    const pr = PRINTERS.filament;
    const bowl = presetShape('bowl', { wallMm: pr.wallMm, floorMm: pr.floorMm, mode: 'solid' });
    const profile = exportProfile(bowl, pr);
    let worst = 0;
    for (let i = 1; i < profile.length; i++) {
      const dr = profile[i].r - profile[i - 1].r, dy = profile[i].y - profile[i - 1].y;
      worst = Math.max(worst, overhangOfNormal(-dr / Math.hypot(dr, dy)));
    }
    expect(worst).toBeCloseTo(steepestOverhang(profile, bowl, pr).deg, 6);
  });
});
