// A tracked hand as clay contacts. Pure.
//   extended fingertip, thumb  push
//   curled hand (all four fingers hooked or in a fist, held)
//                              scoop, at each finger's tip and middle joint
//   pinch                      one grab between thumb and index (other stretched fingers push)
//   open hand                  adds the palm, a big soft push
// Fingertips and the palm carry the direction the finger (or the hand) points on the axis
// plane: lying along the surface they smooth it instead of pushing, and the palm squashes
// the whole form when pressed onto its top or, with the other palm, its sides.
//
// Single curled fingers are not contacts: the tucked fingers of a pointing or pinching hand
// must not dig into the clay next to what the hand is doing. Scooping needs the whole hand
// curled, and the classifier's hold time keeps a passing pose from counting.

import type { ClayContact } from '../geometry';
import type { Side } from '../tracking/handedness';
import type { HandFeatures, Point3, Pose } from './pose';

/** MediaPipe fingertip landmarks: thumb, index, middle, ring, pinky. */
export const TIPS = [4, 8, 12, 16, 20] as const;
/** finger: [middle joint, tip] */
const FINGERS: [keyof HandFeatures['extended'], number, number][] = [['index', 6, 8], ['middle', 10, 12], ['ring', 14, 16], ['pinky', 18, 20]];

/** Raw video point (0..1, unmirrored) to the axis plane in mm, or null if it misses. */
export type ToAxis = (p: { x: number; y: number }) => { x: number; y: number } | null;

/** A finger shorter than this on the axis plane (mm) points at the camera, or away: its
 *  direction along the surface can't be told, so it counts as a tip. */
const MIN_DIR_MM = 4;

export function handContacts(side: Side, landmarks: Point3[], pose: Pose, features: HandFeatures, toAxis: ToAxis): ClayContact[] {
  const out: ClayContact[] = [];
  /** `from`: the joint behind the point, which gives the contact its direction (a finger or
   *  hand lying along the surface smooths instead of pushing: geometry/clayTools.ts) */
  const add = (id: string, kind: ClayContact['kind'], p: { x: number; y: number }, from?: { x: number; y: number }) => {
    const a = toAxis(p);
    if (!a) return;
    const c: ClayContact = { id: `${side}-${id}`, kind, x: a.x, y: a.y };
    const b = from ? toAxis(from) : null;
    if (b) {
      const dx = a.x - b.x, dy = a.y - b.y, len = Math.hypot(dx, dy);
      if (len >= MIN_DIR_MM) c.dir = [dx / len, dy / len];
    }
    out.push(c);
  };
  if (pose === 'pinch') {
    add('pinch', 'grab', features.pinchPoint);
    // the other fingers still touch if they are stretched out
    for (const [name, joint, tip] of FINGERS.slice(1)) if (features.extended[name]) add(String(tip), 'push', landmarks[tip], landmarks[joint]);
    return out;
  }
  if (pose === 'fist') {
    for (const [, joint, tip] of FINGERS) {
      add(String(tip), 'scoop', landmarks[tip]);
      add(String(joint), 'scoop', landmarks[joint]);
    }
    return out;
  }
  add('4', 'push', landmarks[4], landmarks[3]);
  for (const [name, joint, tip] of FINGERS) if (features.extended[name]) add(String(tip), 'push', landmarks[tip], landmarks[joint]);
  // the palm points the way the hand does: from the wrist to the middle knuckle
  if (pose === 'open') add('palm', 'palm', features.palm, landmarks[0]);
  return out;
}
