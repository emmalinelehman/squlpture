// Draw mode on free-form clay: a stroke spins into a round solid over the heights it covers.
// Pure TS. The stroke math is in stroke.ts and works on a round profile, so the clay is
// read as its round envelope (the widest radius at each height) for the stroke to edit.

import { ISO, clayBounds, clayFromShape, emptyClay, sampleX, sampleY, sampleZ, type Clay } from './clay';
import { ROWS, radiusAt, type Shape, type ShapeLimits } from './shape';
import { applyStroke, type StrokeOptions, type StrokePoint } from './stroke';

/** Smallest radius a drawn form may have, mm. */
const MIN_R = 3;

/** The largest round form the working volume holds. */
export function clayLimits(c: Clay): ShapeLimits {
  return { minR: MIN_R, maxR: sampleX(c, c.nx - 2) - c.cell, minH: 20, maxH: sampleY(c, c.ny - 2) - c.cell };
}

/** The clay's round envelope as a solid shape: the widest radius at each height. */
export function clayEnvelope(c: Clay, rows = ROWS): Shape {
  const top = clayBounds(c)?.max[1] ?? 0;
  const heightMm = Math.max(20, top);
  const { nx, ny, nz, data } = c;
  // widest radius per layer, measured to the surface along the ramp
  const layer = new Float64Array(ny);
  for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const d = data[i + nx * (j + ny * k)];
    if (d <= ISO) continue;
    const r = Math.hypot(sampleX(c, i), sampleZ(c, k)) + ((d - ISO) / ISO) * c.cell;
    if (r > layer[j]) layer[j] = r;
  }
  const radii = Array.from({ length: rows }, (_, i) => {
    const fj = ((i / (rows - 1)) * heightMm) / c.cell + 0.5;
    const j = Math.min(ny - 2, Math.max(1, Math.floor(fj))), t = Math.min(1, Math.max(0, fj - j));
    return Math.max(MIN_R, layer[j] * (1 - t) + layer[Math.min(ny - 2, j + 1)] * t);
  });
  return { heightMm, radii, wallMm: 4, floorMm: 4, mode: 'solid' };
}

/** The round shape a stroke would make of the clay's envelope, or null if the stroke is too
 *  small to mean anything. For the live preview. */
export function strokeOnEnvelope(envelope: Shape, points: StrokePoint[], opts: StrokeOptions): Shape | null {
  const profile = applyStroke(envelope, points, opts);
  return profile ? { ...envelope, ...profile } : null;
}

/** Apply a drawn shape to the clay: the layers whose radius the stroke changed become a round
 *  solid of that radius; every other layer keeps whatever was sculpted there. */
export function drawOnClay(c: Clay, envelope: Shape, drawn: Shape): Clay {
  const round = clayFromShape(drawn, 0, emptyClay(c.nx, c.ny, c.nz, c.cell));
  const out: Clay = { ...c, data: c.data.slice() };
  const { nx, ny, nz } = c;
  for (let j = 0; j < ny - 1; j++) {
    const y = Math.max(0, sampleY(c, j));
    const was = y <= envelope.heightMm ? radiusAt(envelope, y) : 0;
    const now = y <= drawn.heightMm ? radiusAt(drawn, y) : 0;
    if (Math.abs(was - now) < 0.05) continue;
    for (let k = 0; k < nz; k++) {
      const o = nx * (j + ny * k);
      out.data.set(round.data.subarray(o, o + nx), o);
    }
  }
  return out;
}
