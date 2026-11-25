// HandLandmarker settings shared by the worker and the main-thread fallback.

import type { HandLandmarkerOptions } from '@mediapipe/tasks-vision';

export type Delegate = 'GPU' | 'CPU';

export function landmarkerOptions(base: string, delegate: Delegate, confidence: number): HandLandmarkerOptions {
  return {
    baseOptions: { modelAssetPath: base + 'hand_landmarker.task', delegate },
    runningMode: 'VIDEO',
    numHands: 2,
    minHandDetectionConfidence: 0.5,
    minHandPresenceConfidence: confidence,
    minTrackingConfidence: confidence,
  };
}
