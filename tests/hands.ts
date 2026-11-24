// Synthetic hands for gesture tests: 21 landmarks in MediaPipe's layout, palm toward the
// camera, fingers up. Hand-local units: 1 = wrist to middle knuckle.

import type { Point3 } from '../src/gestures/pose';

export type HandShape = 'open' | 'point' | 'fist' | 'pinch';

type P = [number, number, number?];

const KNUCKLES: Record<'index' | 'middle' | 'ring' | 'pinky', P> = {
  index: [-0.25, 0.95], middle: [0, 1], ring: [0.22, 0.95], pinky: [0.42, 0.82],
};

function finger(k: P, extended: boolean): P[] {
  const [x, y] = k;
  return extended
    ? [k, [x, y + 0.4], [x, y + 0.65], [x, y + 0.9]]
    : [k, [x, y + 0.35, -0.2], [x, y + 0.15, -0.35], [x, y - 0.1, -0.2]];
}

/** `pinchGap` is the thumb-to-index distance for the pinch shape, in hand units (= the pinch ratio). */
export function makeHand(
  shape: HandShape,
  opts: { cx?: number; cy?: number; size?: number; aspect?: number; pinchGap?: number } = {},
): Point3[] {
  const { cx = 0.5, cy = 0.6, size = 0.12, aspect = 16 / 9, pinchGap = 0.1 } = opts;
  const ext = (f: 'index' | 'middle' | 'ring' | 'pinky') => shape === 'open' || (shape === 'point' && f === 'index');
  let index = finger(KNUCKLES.index, ext('index'));
  let thumbTip: P = shape === 'open' ? [-0.9, 0.6] : [-0.1, 0.6];
  if (shape === 'pinch') {
    index = [KNUCKLES.index, [-0.3, 1.33], [-0.4, 1.45], [-0.45, 1.45]];
    thumbTip = [-0.45 - pinchGap, 1.45];
  }
  const local: P[] = [
    [0, 0],
    [-0.3, 0.2], [-0.5, 0.4], [(thumbTip[0] - 0.5) / 2, (thumbTip[1] + 0.4) / 2], thumbTip,
    ...index,
    ...finger(KNUCKLES.middle, ext('middle')),
    ...finger(KNUCKLES.ring, ext('ring')),
    ...finger(KNUCKLES.pinky, ext('pinky')),
  ];
  // image coordinates: y down, x scaled so the hand keeps its proportions in a wide frame
  return local.map(([x, y, z = 0]) => ({ x: cx + (x * size) / aspect, y: cy - y * size, z: (z * size) / aspect }));
}
