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

/** Smallest landmark spread (fraction of the frame, in x or y) for a real hand. Garbage output,
 *  seen when the model reads a frame before it has arrived, collapses all 21 points onto one. */
export const MIN_HAND_SPREAD = 0.02;

export function isPlausibleHand(landmarks: { x: number; y: number; z: number }[]): boolean {
  if (landmarks.length !== 21) return false;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of landmarks) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) return false;
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
  }
  return Math.max(maxX - minX, maxY - minY) >= MIN_HAND_SPREAD;
}
