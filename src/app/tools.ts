// Shaping tools: turn a pointer position on the axis plane into a shape change.
// No DOM, so the mouse now and the hand gestures later share it.

import { clampShape, radiusAt, rowAt, type Shape, type ShapeLimits } from '../geometry';
import type { Pose } from '../gestures/pose';
import { easeAmount, easeHeight, press, pull, sampleRows, smooth } from '../geometry/sculpt';

export type Tool = 'press' | 'pull' | 'smooth' | 'height' | 'draw';

export const TOOLS: Record<Tool, { label: string; key: string; color: number; rate: number }> = {
  press: { label: 'Press', key: 'p', color: 0x8ab4ff, rate: 5 },
  pull: { label: 'Pull', key: 'g', color: 0xffb15a, rate: 5 },
  smooth: { label: 'Smooth', key: 's', color: 0x9be8c4, rate: 3 },
  height: { label: 'Height', key: 'h', color: 0xff8ea4, rate: 2.5 },
  // spin drawing (SPEC.md 4.5): sketches a silhouette instead of easing the form, so no rate
  draw: { label: 'Draw', key: 'd', color: 0xb49cff, rate: 0 },
};

/** A drag that starts this close below the rim (mm), or anywhere above it, adjusts the height. */
export const RIM_GRAB_MM = 2;

/** mm on the vertical plane through the spin axis: |x| is distance from the axis, y is height. */
export type AxisPoint = { x: number; y: number };

/** Which tool a mouse drag uses (SPEC.md 4.6): Shift = pull, Alt = smooth, starting at the rim = height.
 *  With the draw tool on, every drag is a stroke. */
export function toolForDrag(selected: Tool, start: AxisPoint, shape: Shape, mods: { shift: boolean; alt: boolean }): Tool {
  if (selected === 'draw') return 'draw';
  if (mods.shift) return 'pull';
  if (mods.alt) return 'smooth';
  if (start.y >= shape.heightMm - RIM_GRAB_MM) return 'height';
  return selected;
}

/** Hands are less exact than a mouse: a pinch this close below the rim (mm), or anywhere above it, moves the height. */
export const HAND_RIM_MM = 6;
/** A pinch grabs the wall when it starts inside the form or within this distance outside it, mm. */
export const GRAB_REACH_MM = 20;

/** Which tool a hand gesture uses (SPEC.md 4.3), decided where the gesture starts.
 *  point = press, pinch = grab the wall (or the height, at the rim), open palm = smooth.
 *  null = rest: a fist, no pose, or a pinch too far from the form to grab it.
 *  With the draw tool on, a pinch anywhere starts a stroke (SPEC.md 4.5). */
export function toolForGesture(gesture: Pose, start: AxisPoint, shape: Shape, selected: Tool = 'press'): Tool | null {
  if (selected === 'draw' && gesture === 'pinch') return 'draw';
  switch (gesture) {
    case 'point':
      return 'press';
    case 'open':
      return 'smooth';
    case 'pinch': {
      const r = Math.abs(start.x);
      if (start.y >= shape.heightMm - HAND_RIM_MM) return r <= shape.radii[shape.radii.length - 1] + GRAB_REACH_MM ? 'height' : null;
      if (start.y < 0) return null;
      return r <= radiusAt(shape, start.y) + GRAB_REACH_MM ? 'pull' : null;
    }
    default:
      return null;
  }
}

/** Apply one frame of a tool. spinRate is 0..1 from shapingRate(): nothing changes when stopped. */
export function applyTool(shape: Shape, tool: Tool, p: AxisPoint, dt: number, spinRate: number, limits: ShapeLimits): Shape {
  if (tool === 'draw') return shape; // a stroke replaces the shape when it ends, see strokeToProfile
  const amount = easeAmount(TOOLS[tool].rate, dt, spinRate);
  if (amount <= 0) return shape;
  const n = shape.radii.length;
  const row = rowAt(shape, p.y);
  const targetR = Math.abs(p.x);
  let next: Shape;
  switch (tool) {
    case 'height':
      next = { ...shape, heightMm: easeHeight(shape.heightMm, p.y, amount, limits.minH, limits.maxH) };
      break;
    case 'press':
      // only where the fingertip is inside the outline, within the form's height
      if (row < 0 || row > n - 1 || targetR >= sampleRows(shape.radii, row)) return shape;
      next = { ...shape, radii: press(shape.radii, row, targetR, amount) };
      break;
    case 'pull':
      if (row < 0 || row > n - 1) return shape;
      next = { ...shape, radii: pull(shape.radii, row, targetR, amount) };
      break;
    case 'smooth':
      if (row < -n * 0.05 || row > n * 1.05) return shape;
      next = { ...shape, radii: smooth(shape.radii, row, amount) };
      break;
    default:
      return shape;
  }
  return clampShape(next, limits);
}
