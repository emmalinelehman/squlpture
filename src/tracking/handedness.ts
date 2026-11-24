// Which of the user's real hands a MediaPipe handedness label refers to (SPEC.md 4.2).
//
// Verified 2026-11-24 with @mediapipe/tasks-vision 1.2.3 on MediaPipe's own test images
// (see tests/fixtures/pointing-up-hands.json and tests/handedness.test.ts): the HandLandmarker
// labels a hand as it appears in the image it is given. A photo of a right hand is "Right";
// the same photo flipped horizontally is "Left".
//
// We feed the model the RAW webcam frame. A camera facing the user records their hands with
// true chirality (like a photo, not a mirror), so the label is the user's real hand. Only the
// display is mirrored. If a frame were mirrored before detection, the labels would invert.

export type Side = 'left' | 'right';
export type HandednessLabel = 'Left' | 'Right';

export function userSide(label: HandednessLabel, inputMirrored = false): Side {
  const side: Side = label === 'Left' ? 'left' : 'right';
  return inputMirrored ? other(side) : side;
}

export function other(side: Side): Side {
  return side === 'left' ? 'right' : 'left';
}
