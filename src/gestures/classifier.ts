// Gesture classifier (SPEC.md 4.3): the per-frame pose, with pinch hysteresis so it doesn't
// flicker, and a hold time so a pose only takes effect once it has lasted. Pure.

import { handFeatures, rawPose, type HandFeatures, type Point3, type Pose } from './pose';

/** A pose must hold this long before it takes effect, ms. */
export const HOLD_MS = 120;

export class GestureClassifier {
  /** the pose in effect */
  gesture: Pose = 'none';
  /** features of the latest frame, for cursors and diagnostics */
  features: HandFeatures | null = null;
  private candidate: Pose = 'none';
  private candidateSince = 0;
  private pinching = false;

  /** Feed one tracking frame. `tMs` is the frame's time. Returns the pose in effect. */
  update(landmarks: Point3[], aspect: number, tMs: number): Pose {
    const f = handFeatures(landmarks, aspect);
    this.features = f;
    const pose = rawPose(f, this.pinching);
    this.pinching = pose === 'pinch';
    if (pose !== this.candidate) {
      this.candidate = pose;
      this.candidateSince = tMs;
    }
    if (this.candidate !== this.gesture && tMs - this.candidateSince >= HOLD_MS) this.gesture = this.candidate;
    return this.gesture;
  }

  /** The hand left the frame. */
  reset(): void {
    this.gesture = this.candidate = 'none';
    this.features = null;
    this.pinching = false;
  }
}
