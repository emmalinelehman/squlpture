import { describe, expect, it } from 'vitest';
import { TUNING_DEFS, TUNING_VERSION, changedTuning, clampTo, defaultTuning, formatTuning, storedTuning, tuningDef, tuningValue, validTuning } from '../src/app/tuning';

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
    const t = validTuning({ _v: TUNING_VERSION, strength: 10, fingerMm: 'big', volume: 7, nonsense: 1 });
    expect(t.strength).toBe(10);
    expect(t.fingerMm).toBe(defaultTuning().fingerMm);
    expect(t.volume).toBe(1);
    expect(validTuning(null)).toEqual(defaultTuning());
  });

  it('drops a saved value whose meaning changed since it was saved, and keeps the rest', () => {
    // saved before versions (strength was 3, the clay barely moved): the new default applies
    const old = validTuning({ strength: 3, palmMm: 30, filterBeta: 12 });
    expect(old.strength).toBe(defaultTuning().strength);
    expect(old.palmMm).toBe(30);
    expect(old.filterBeta).toBe(12);
    // saved now: kept as it is, and saving round-trips
    const now = validTuning(JSON.parse(JSON.stringify(storedTuning({ ...defaultTuning(), strength: 12 }))));
    expect(now.strength).toBe(12);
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
    expect(changedTuning({ ...defaultTuning(), palmMm: 30 })).toEqual({ palmMm: 30 });
  });
});
