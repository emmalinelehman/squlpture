import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GestureClassifier, HOLD_MS } from '../src/gestures/classifier';
import { PINCH_END, PINCH_START, handFeatures, rawPose } from '../src/gestures/pose';
import { makeHand, type HandShape } from './hands';

const A = 16 / 9;
const poseOf = (shape: HandShape, opts = {}) => rawPose(handFeatures(makeHand(shape, { aspect: A, ...opts }), A), false);

describe('pose from landmarks', () => {
  it('reads open palm, point, fist and pinch', () => {
    expect(poseOf('open')).toBe('open');
    expect(poseOf('point')).toBe('point');
    expect(poseOf('fist')).toBe('fist');
    expect(poseOf('pinch')).toBe('pinch');
  });

  it('is the same at any position, size or frame shape', () => {
    for (const shape of ['open', 'point', 'fist', 'pinch'] as const) {
      expect(poseOf(shape, { cx: 0.2, cy: 0.3, size: 0.05 })).toBe(shape);
      const sq = makeHand(shape, { aspect: 1, size: 0.3 });
      expect(rawPose(handFeatures(sq, 1), false)).toBe(shape);
    }
  });

  it('measures the pinch ratio against the wrist-to-middle-knuckle distance', () => {
    const f = handFeatures(makeHand('pinch', { aspect: A, pinchGap: 0.25 }), A);
    expect(f.pinchRatio).toBeCloseTo(0.25, 5);
  });

  it('does not read a fist as a pinch, though the thumb is by the index tip', () => {
    const f = handFeatures(makeHand('fist', { aspect: A }), A);
    expect(f.pinchRatio).toBeLessThan(PINCH_END);
    expect(rawPose(f, false)).toBe('fist');
    expect(rawPose(f, true)).toBe('fist');
  });

  it('reads a real pointing hand from the model as point', () => {
    const fx = JSON.parse(readFileSync(new URL('./fixtures/pointing-up-hands.json', import.meta.url), 'utf8'));
    const run = fx.runs.find((r: { flippedHorizontally: boolean }) => !r.flippedHorizontally);
    const lm = run.hands[0].landmarks.map(([x, y, z]: number[]) => ({ x, y, z }));
    expect(rawPose(handFeatures(lm, run.width / run.height), false)).toBe('point');
  });
});

describe('pinch hysteresis', () => {
  const at = (gap: number, was: boolean) => rawPose(handFeatures(makeHand('pinch', { aspect: A, pinchGap: gap }), A), was);

  it('starts below 0.30 and ends above 0.42', () => {
    expect(at(PINCH_START - 0.01, false)).toBe('pinch');
    expect(at(PINCH_START + 0.01, false)).not.toBe('pinch');
    expect(at(PINCH_END - 0.01, true)).toBe('pinch');
    expect(at(PINCH_END + 0.01, true)).not.toBe('pinch');
  });

  it('does not flicker when the ratio wobbles between the thresholds', () => {
    const c = new GestureClassifier();
    let t = 0;
    const feed = (gap: number) => c.update(makeHand('pinch', { aspect: A, pinchGap: gap }), A, (t += 33));
    for (let i = 0; i < 6; i++) feed(0.2);
    expect(c.gesture).toBe('pinch');
    for (let i = 0; i < 30; i++) expect(feed(i % 2 ? 0.33 : 0.4)).toBe('pinch');
    for (let i = 0; i < 6; i++) feed(0.5);
    expect(c.gesture).not.toBe('pinch');
  });
});

describe('hold time', () => {
  it('takes effect only after the pose has held about 120 ms', () => {
    const c = new GestureClassifier();
    expect(c.update(makeHand('point'), A, 0)).toBe('none');
    expect(c.update(makeHand('point'), A, HOLD_MS - 20)).toBe('none');
    expect(c.update(makeHand('point'), A, HOLD_MS)).toBe('point');
  });

  it('ignores a pose that lasts a single frame', () => {
    const c = new GestureClassifier();
    for (let t = 0; t <= 200; t += 33) c.update(makeHand('open'), A, t);
    expect(c.gesture).toBe('open');
    expect(c.update(makeHand('fist'), A, 233)).toBe('open');
    expect(c.update(makeHand('open'), A, 266)).toBe('open');
    for (let t = 300; t <= 500; t += 33) c.update(makeHand('fist'), A, t);
    expect(c.gesture).toBe('fist');
  });

  it('starts from rest after the hand leaves', () => {
    const c = new GestureClassifier();
    for (let t = 0; t <= 200; t += 33) c.update(makeHand('point'), A, t);
    c.reset();
    expect(c.gesture).toBe('none');
    expect(c.update(makeHand('point'), A, 1000)).toBe('none');
  });
});
