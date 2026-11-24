import { describe, expect, it } from 'vitest';
import { TUNING_DEFS, changedTuning, clampTo, defaultTuning, formatTuning, tuningDef, tuningValue, validTuning } from '../src/app/tuning';

describe('tuning values (prompts/02 Step 1)', () => {
  it('every default is inside its range and on its step', () => {
    for (const d of TUNING_DEFS) {
      expect(d.def).toBeGreaterThanOrEqual(d.min);
      expect(d.def).toBeLessThanOrEqual(d.max);
      expect(clampTo(d, d.def)).toBeCloseTo(d.def, 9);
      if (d.choices) expect(d.choices.length).toBe(d.max - d.min + 1);
    }
  });

  it('keeps valid saved values, drops junk, clamps out-of-range ones', () => {
    const t = validTuning({ strength: 20, contactMm: 'big', volume: 7, nonsense: 1 });
    expect(t.strength).toBe(20);
    expect(t.contactMm).toBe(defaultTuning().contactMm);
    expect(t.volume).toBe(1);
    expect(validTuning(null)).toEqual(defaultTuning());
  });

  it('maps choice sliders to their values', () => {
    const t = defaultTuning();
    expect(tuningValue(t, 'detectWidth')).toBe(640);
    expect(tuningValue({ ...t, detectWidth: 3 }, 'detectWidth')).toBe(0); // full frame
    expect(formatTuning(tuningDef('penPoint'), 1)).toBe('Point');
    expect(formatTuning(tuningDef('strength'), 10)).toBe('10.0 /s');
  });

  it('copies only the values that changed', () => {
    expect(changedTuning(defaultTuning())).toEqual({});
    expect(changedTuning({ ...defaultTuning(), falloffMm: 20 })).toEqual({ falloffMm: 20 });
  });
});
