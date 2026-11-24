import { describe, expect, it } from 'vitest';
import { coverFit, coverTransform, rawToView } from '../src/tracking/videoFit';

describe('cover fit', () => {
  it('crops the sides of a wide video in a tall view, and the top and bottom in a wide view', () => {
    expect(coverFit(1280, 720, 720, 720)).toEqual({ sx: 720 / 1280, sy: 1 });
    const f = coverFit(640, 480, 1920, 1080);
    expect(f.sx).toBe(1);
    expect(f.sy).toBeCloseTo((640 / 480) / (1920 / 1080));
  });

  it('maps the visible video edges to the view edges, mirrored', () => {
    const fit = coverFit(1280, 720, 720, 720); // shows the middle 56% of the width
    const lo = (1 - fit.sx) / 2, hi = (1 + fit.sx) / 2;
    expect(rawToView(hi, 0, fit).u).toBeCloseTo(0); // raw right edge -> view left edge (mirror)
    expect(rawToView(lo, 1, fit).u).toBeCloseTo(1);
    expect(rawToView(0.5, 0.5, fit)).toEqual({ u: 0.5, v: 0.5 });
  });

  it('the texture transform agrees with rawToView', () => {
    const fit = coverFit(1280, 720, 1000, 800);
    const t = coverTransform(fit);
    // a view pixel (u, v down) samples texture coords (tu, tv up); with flipY, tv = 1 - rawY
    for (const [u, vDown] of [[0.1, 0.2], [0.5, 0.5], [0.9, 0.7]]) {
      const tu = u * t.repeatX + t.offsetX, tv = (1 - vDown) * t.repeatY + t.offsetY;
      const back = rawToView(tu, 1 - tv, fit);
      expect(back.u).toBeCloseTo(u, 9);
      expect(back.v).toBeCloseTo(vDown, 9);
    }
  });
});

