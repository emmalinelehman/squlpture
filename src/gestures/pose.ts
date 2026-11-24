// Hand pose from the 21 MediaPipe landmarks (SPEC.md 4.3). Pure: no DOM, no Three.js.
// Landmarks are in raw video coordinates (0..1 in x and y); `aspect` is video width / height,
// so distances are measured in units of the frame height.

export type Point3 = { x: number; y: number; z: number };

/** One frame's reading of a hand, before hysteresis and hold time. */
export type Pose = 'pinch' | 'point' | 'open' | 'fist' | 'none';

/** Pinch ratio thresholds: start below 0.30, end above 0.42. */
export const PINCH_START = 0.3;
export const PINCH_END = 0.42;
/** A finger is extended when its tip is this much farther from the wrist than its middle joint. */
export const EXTENDED_RATIO = 1.15;
/** A pinch needs the index finger reaching forward (tip this much farther from the wrist than
 *  its knuckle); in a fist the tip sits by the palm, next to the thumb, and is not a pinch. */
export const PINCH_MIN_REACH = 1.1;
/** Depth is noisier than x and y, so it counts for less. */
const Z_WEIGHT = 0.5;

const WRIST = 0, THUMB_TIP = 4, INDEX_MCP = 5, MIDDLE_MCP = 9, RING_MCP = 13, PINKY_MCP = 17;
const FINGERS = { index: [6, 8], middle: [10, 12], ring: [14, 16], pinky: [18, 20] } as const; // [middle joint, tip]

export type HandFeatures = {
  /** distance(thumb tip, index tip) / distance(wrist, middle knuckle) */
  pinchRatio: number;
  /** distance(wrist, index tip) / distance(wrist, index knuckle) */
  indexReach: number;
  extended: { index: boolean; middle: boolean; ring: boolean; pinky: boolean };
  /** raw video coordinates */
  indexTip: { x: number; y: number };
  /** midpoint of the thumb and index tips */
  pinchPoint: { x: number; y: number };
  /** center of the palm */
  palm: { x: number; y: number };
};

export function handFeatures(lm: Point3[], aspect: number): HandFeatures {
  const d = (a: Point3, b: Point3) => Math.hypot((a.x - b.x) * aspect, a.y - b.y, (a.z - b.z) * aspect * Z_WEIGHT);
  const wrist = lm[WRIST];
  const size = d(wrist, lm[MIDDLE_MCP]) || 1e-6;
  const ext = (f: keyof typeof FINGERS) => d(wrist, lm[FINGERS[f][1]]) > d(wrist, lm[FINGERS[f][0]]) * EXTENDED_RATIO;
  const tip = lm[FINGERS.index[1]], thumb = lm[THUMB_TIP];
  const palmPts = [WRIST, INDEX_MCP, MIDDLE_MCP, RING_MCP, PINKY_MCP].map(i => lm[i]);
  return {
    pinchRatio: d(thumb, tip) / size,
    indexReach: d(wrist, tip) / (d(wrist, lm[INDEX_MCP]) || 1e-6),
    extended: { index: ext('index'), middle: ext('middle'), ring: ext('ring'), pinky: ext('pinky') },
    indexTip: { x: tip.x, y: tip.y },
    pinchPoint: { x: (tip.x + thumb.x) / 2, y: (tip.y + thumb.y) / 2 },
    palm: { x: palmPts.reduce((s, p) => s + p.x, 0) / 5, y: palmPts.reduce((s, p) => s + p.y, 0) / 5 },
  };
}

/** The pose in this frame. `wasPinching` gives the pinch its hysteresis. */
export function rawPose(f: HandFeatures, wasPinching: boolean): Pose {
  if (f.indexReach >= PINCH_MIN_REACH && f.pinchRatio < (wasPinching ? PINCH_END : PINCH_START)) return 'pinch';
  const { index, middle, ring, pinky } = f.extended;
  const count = Number(index) + Number(middle) + Number(ring) + Number(pinky);
  if (count >= 3) return 'open';
  if (index && !middle && !ring) return 'point';
  if (count === 0) return 'fist';
  return 'none';
}
