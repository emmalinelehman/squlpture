import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { other, userSide, type HandednessLabel } from '../src/tracking/handedness';
import { assignSides, isPlausibleHand } from '../src/tracking/hands';
import { rawToView } from '../src/tracking/videoFit';

type FixtureRun = { flippedHorizontally: boolean; hands: { label: HandednessLabel; score: number; landmarks: [number, number, number][] }[] };
const fixture = JSON.parse(readFileSync(new URL('./fixtures/pointing-up-hands.json', import.meta.url), 'utf8')) as { runs: FixtureRun[] };
const raw = fixture.runs.find(r => !r.flippedHorizontally)!;
const flipped = fixture.runs.find(r => r.flippedHorizontally)!;

describe('handedness mapping (SPEC.md 4.2), checked against the real model', () => {
  // pointing_up.jpg is a photo of a right hand. A webcam frame is also a photo (not a mirror).
  it('the model labels a right hand as photographed "Right"', () => {
    expect(raw.hands).toHaveLength(1);
    expect(raw.hands[0].label).toBe('Right');
    expect(raw.hands[0].score).toBeGreaterThan(0.9);
  });

  it('and the same image mirrored "Left": labels follow the image, not a selfie convention', () => {
    expect(flipped.hands[0].label).toBe('Left');
  });

  it('so with the raw webcam frame as input, the label is the user\'s real hand', () => {
    expect(userSide(raw.hands[0].label)).toBe('right');
    // a mirrored frame of the same right hand also maps back to the user's right hand
    expect(userSide(flipped.hands[0].label, true)).toBe('right');
  });

  it('maps both labels both ways', () => {
    expect(userSide('Left')).toBe('left');
    expect(userSide('Right')).toBe('right');
    expect(userSide('Left', true)).toBe('right');
    expect(other('left')).toBe('right');
  });

  it('the user\'s right hand shows on the right of the mirrored display', () => {
    // in the raw frame a user's right hand is on the image's left half (the camera faces them);
    // mirrored for display it moves to the right half, like a mirror
    const fit = { sx: 1, sy: 1 };
    expect(rawToView(0.3, 0.5, fit).u).toBeCloseTo(0.7);
    // and the fixture's flipped image is exactly what the mirrored display shows
    const tip = raw.hands[0].landmarks[8], tipFlipped = flipped.hands[0].landmarks[8];
    expect(rawToView(tip[0], tip[1], fit).u).toBeCloseTo(tipFlipped[0], 1);
  });
});

describe('assigning the user\'s hands', () => {
  it('uses the labels when they differ', () => {
    expect(assignSides([{ label: 'Left', score: 0.9, wristX: 0.2 }, { label: 'Right', score: 0.9, wristX: 0.8 }])).toEqual(['left', 'right']);
  });

  it('breaks a tie by position: the user\'s right hand is on the raw image\'s left', () => {
    expect(assignSides([{ label: 'Right', score: 0.9, wristX: 0.75 }, { label: 'Right', score: 0.8, wristX: 0.25 }])).toEqual(['left', 'right']);
    expect(assignSides([{ label: 'Left', score: 0.9, wristX: 0.25 }, { label: 'Left', score: 0.8, wristX: 0.75 }])).toEqual(['right', 'left']);
  });

  it('handles one hand or none', () => {
    expect(assignSides([{ label: 'Left', score: 0.9, wristX: 0.5 }])).toEqual(['left']);
    expect(assignSides([])).toEqual([]);
  });
});

describe('rejecting impossible hands', () => {
  it('keeps a real hand from the model', () => {
    const pts = raw.hands[0].landmarks.map(([x, y, z]) => ({ x, y, z }));
    expect(isPlausibleHand(pts)).toBe(true);
  });

  it('drops collapsed output (all 21 points on one spot, as seen at startup in a production build)', () => {
    const collapsed = Array.from({ length: 21 }, () => ({ x: 0.238, y: 0.347, z: 0 }));
    expect(isPlausibleHand(collapsed)).toBe(false);
  });

  it('drops non-finite or incomplete output', () => {
    const pts = raw.hands[0].landmarks.map(([x, y, z]) => ({ x, y, z }));
    expect(isPlausibleHand([{ ...pts[0], x: NaN }, ...pts.slice(1)])).toBe(false);
    expect(isPlausibleHand(pts.slice(0, 20))).toBe(false);
  });
});
