import { describe, expect, it } from 'vitest';
import { roleOf, sideFor } from '../src/gestures/roles';

describe('hand roles', () => {
  it('defaults to left spins, right shapes', () => {
    expect(roleOf('left', false)).toBe('spin');
    expect(roleOf('right', false)).toBe('shape');
    expect(sideFor('spin', false)).toBe('left');
    expect(sideFor('shape', false)).toBe('right');
  });

  it('swaps with the setting', () => {
    expect(roleOf('left', true)).toBe('shape');
    expect(roleOf('right', true)).toBe('spin');
    expect(sideFor('spin', true)).toBe('right');
    expect(sideFor('shape', true)).toBe('left');
  });

  it('always gives the two hands different roles', () => {
    for (const swapped of [false, true]) {
      expect(roleOf('left', swapped)).not.toBe(roleOf('right', swapped));
      for (const side of ['left', 'right'] as const) expect(sideFor(roleOf(side, swapped), swapped)).toBe(side);
    }
  });
});
