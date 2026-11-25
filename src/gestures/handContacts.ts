// A tracked hand as touch contacts (prompts/02 Step 3). Pure.
// Every fingertip is a contact. A pinch replaces the thumb and index tips with one grabbing
// contact between them. An open hand or a fist adds its palm, which can press down on the top.

import type { Contact } from '../geometry';
import type { Side } from '../tracking/handedness';
import type { HandFeatures, Point3, Pose } from './pose';

/** MediaPipe fingertip landmarks: thumb, index, middle, ring, pinky. */
export const TIPS = [4, 8, 12, 16, 20] as const;
const EXTENDED_BY_TIP: Record<number, keyof HandFeatures['extended'] | null> = { 4: null, 8: 'index', 12: 'middle', 16: 'ring', 20: 'pinky' };

/** Raw video point (0..1, unmirrored) to the axis plane in mm, or null if it misses. */
export type ToAxis = (p: { x: number; y: number }) => { x: number; y: number } | null;

export function handContacts(side: Side, landmarks: Point3[], pose: Pose, features: HandFeatures, toAxis: ToAxis): Contact[] {
  const out: Contact[] = [];
  const add = (id: string, kind: Contact['kind'], p: { x: number; y: number }) => {
    const a = toAxis(p);
    if (a) out.push({ id: `${side}-${id}`, group: side, kind, x: a.x, y: a.y });
  };
  if (pose === 'pinch') {
    add('pinch', 'pinch', features.pinchPoint);
    // other fingers still touch if they are stretched out
    for (const t of [12, 16, 20]) if (features.extended[EXTENDED_BY_TIP[t]!]) add(String(t), 'tip', landmarks[t]);
  } else {
    for (const t of TIPS) add(String(t), 'tip', landmarks[t]);
  }
  if (pose === 'open' || pose === 'fist') add('palm', 'palm', features.palm);
  return out;
}
