import { describe, expect, it } from 'vitest';
import { IDLE_AFTER_MS, IDLE_HZ, trackingIntervalMs } from '../src/tracking/handTracker';

describe('trackingIntervalMs', () => {
  it('tracks at the full rate while a hand is in view', () => {
    expect(trackingIntervalMs(5000, 4990)).toBeCloseTo(1000 / 30);
  });
  it('keeps the full rate for a moment after the last hand is lost', () => {
    expect(trackingIntervalMs(5000, 5000 - IDLE_AFTER_MS + 1)).toBeCloseTo(1000 / 30);
  });
  it('drops to the idle rate once no hand has been seen for a while, and from the start', () => {
    expect(trackingIntervalMs(5000, 5000 - IDLE_AFTER_MS)).toBeCloseTo(1000 / IDLE_HZ);
    expect(trackingIntervalMs(100, -Infinity)).toBeCloseTo(1000 / IDLE_HZ);
  });
});
