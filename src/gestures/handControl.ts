// Per-hand gesture state for the app: one classifier per hand, fed once per tracking frame.
// Pure: no DOM, no Three.js.

import type { Side } from '../tracking/handedness';
import { GestureClassifier } from './classifier';
import type { HandFeatures, Point3, Pose } from './pose';

export type HandInput = { side: Side; landmarks: Point3[] };
export type HandReading = { side: Side; gesture: Pose; features: HandFeatures };

export const GESTURE_LABEL: Record<Pose, string> = { pinch: 'Pinch', point: 'Point', open: 'Open palm', fist: 'Fist', none: 'Rest' };

const SIDES: Side[] = ['left', 'right'];

export class HandControl {
  readonly readings: Partial<Record<Side, HandReading>> = {};
  private readonly classifiers: Record<Side, GestureClassifier> = { left: new GestureClassifier(), right: new GestureClassifier() };
  private seq = -1;

  /** Call every rendered frame; does work only when the tracker has a new frame (`seq` changed).
   *  Returns true when the readings were refreshed. */
  update(hands: HandInput[], seq: number, aspect: number, tMs: number): boolean {
    if (seq === this.seq) return false;
    this.seq = seq;
    for (const side of SIDES) {
      const hand = hands.find(h => h.side === side);
      const c = this.classifiers[side];
      if (!hand) {
        c.reset();
        delete this.readings[side];
      } else {
        const gesture = c.update(hand.landmarks, aspect, tMs);
        this.readings[side] = { side, gesture, features: c.features! };
      }
    }
    return true;
  }

  clear(): void {
    for (const side of SIDES) {
      this.classifiers[side].reset();
      delete this.readings[side];
    }
    this.seq = -1;
  }
}
