// Pure helpers for turning raw detections into the user's left and right hands.

import { userSide, type HandednessLabel, type Side } from './handedness';

export type Detection = { label: HandednessLabel; score: number; /** raw-frame wrist x, 0..1, unmirrored */ wristX: number };

/** Side per detection. The model sometimes labels both hands the same; then position decides:
 *  a camera facing the user sees their right hand on the image's LEFT (smaller raw x). */
export function assignSides(dets: Detection[]): Side[] {
  const sides = dets.map(d => userSide(d.label));
  if (dets.length === 2 && sides[0] === sides[1]) {
    const firstIsRight = dets[0].wristX < dets[1].wristX;
    return firstIsRight ? ['right', 'left'] : ['left', 'right'];
  }
  return sides;
}
