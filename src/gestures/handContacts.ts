// A tracked hand as clay contacts. Pure.
//   extended fingertip, thumb  push
//   curled hand (all four fingers hooked or in a fist, held)
//                              scoop, at each finger's tip and middle joint
//   pinch                      one grab between thumb and index (other stretched fingers push)
//   open hand                  adds the palm, a big soft push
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

export function handContacts(side: Side, landmarks: Point3[], pose: Pose, features: HandFeatures, toAxis: ToAxis): ClayContact[] {
  const out: ClayContact[] = [];
  const add = (id: string, kind: ClayContact['kind'], p: { x: number; y: number }) => {
    const a = toAxis(p);
    if (a) out.push({ id: `${side}-${id}`, kind, x: a.x, y: a.y });
  };
  if (pose === 'pinch') {
    add('pinch', 'grab', features.pinchPoint);
    // the other fingers still touch if they are stretched out
    for (const [name, , tip] of FINGERS.slice(1)) if (features.extended[name]) add(String(tip), 'push', landmarks[tip]);
    return out;
  }
  if (pose === 'fist') {
    for (const [, joint, tip] of FINGERS) {
      add(String(tip), 'scoop', landmarks[tip]);
      add(String(joint), 'scoop', landmarks[joint]);
    }
    return out;
  }
  add('4', 'push', landmarks[4]);
  for (const [name, , tip] of FINGERS) if (features.extended[name]) add(String(tip), 'push', landmarks[tip]);
  if (pose === 'open') add('palm', 'palm', features.palm);
  return out;
}
