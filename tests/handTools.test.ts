import { describe, expect, it } from 'vitest';
import { GRAB_REACH_MM, HAND_RIM_MM, applyTool, toolForDrag, toolForGesture } from '../src/app/tools';
import { PRINTERS, presetShape, radiusAt, shapeLimits } from '../src/geometry';

const printer = PRINTERS.filament; // roomy bed, so the size clamp stays out of the way
const cup = presetShape('cup', { wallMm: printer.wallMm, floorMm: printer.floorMm, mode: 'hollow' });
const limits = shapeLimits(cup, printer);
const mid = cup.heightMm / 2;
const wall = radiusAt(cup, mid);

describe('hand gestures to tools (SPEC.md 4.3)', () => {
  it('point presses, open palm smooths', () => {
    expect(toolForGesture('point', { x: 10, y: mid }, cup)).toBe('press');
    expect(toolForGesture('open', { x: 200, y: mid }, cup)).toBe('smooth');
  });

  it('fist and no pose rest', () => {
    expect(toolForGesture('fist', { x: 10, y: mid }, cup)).toBeNull();
    expect(toolForGesture('none', { x: 10, y: mid }, cup)).toBeNull();
  });

  it('a pinch at the wall or inside the form grabs it, on either side of the axis', () => {
    expect(toolForGesture('pinch', { x: wall, y: mid }, cup)).toBe('pull');
    expect(toolForGesture('pinch', { x: -wall - GRAB_REACH_MM + 1, y: mid }, cup)).toBe('pull');
    expect(toolForGesture('pinch', { x: 5, y: mid }, cup)).toBe('pull');
  });

  it('a pinch far from the form does nothing', () => {
    expect(toolForGesture('pinch', { x: wall + GRAB_REACH_MM + 5, y: mid }, cup)).toBeNull();
    expect(toolForGesture('pinch', { x: wall, y: -10 }, cup)).toBeNull();
  });

  it('a pinch at or above the rim moves the height', () => {
    const rim = cup.radii[cup.radii.length - 1];
    expect(toolForGesture('pinch', { x: rim, y: cup.heightMm - HAND_RIM_MM + 1 }, cup)).toBe('height');
    expect(toolForGesture('pinch', { x: 0, y: cup.heightMm + 40 }, cup)).toBe('height');
    expect(toolForGesture('pinch', { x: rim + GRAB_REACH_MM + 5, y: cup.heightMm + 5 }, cup)).toBeNull();
  });
});

describe('draw tool (SPEC.md 4.5)', () => {
  it('with the draw tool on, a pinch anywhere starts a stroke; other gestures keep their effect', () => {
    expect(toolForGesture('pinch', { x: wall + 80, y: cup.heightMm + 60 }, cup, 'draw')).toBe('draw');
    expect(toolForGesture('point', { x: 10, y: mid }, cup, 'draw')).toBe('press');
    expect(toolForGesture('fist', { x: 10, y: mid }, cup, 'draw')).toBeNull();
  });

  it('with the draw tool on, every mouse drag is a stroke', () => {
    expect(toolForDrag('draw', { x: 10, y: cup.heightMm + 5 }, cup, { shift: false, alt: false })).toBe('draw');
    expect(toolForDrag('draw', { x: 10, y: mid }, cup, { shift: true, alt: false })).toBe('draw');
  });

  it('drawing never eases the form itself', () => {
    expect(applyTool(cup, 'draw', { x: 5, y: mid }, 1 / 60, 1, limits)).toBe(cup);
  });
});

describe('shaping with the hand tools', () => {
  const run = (tool: 'press' | 'pull' | 'height' | 'smooth', p: { x: number; y: number }, spinRate: number) => {
    let s = cup;
    for (let i = 0; i < 120; i++) s = applyTool(s, tool, p, 1 / 60, spinRate, limits);
    return s;
  };

  it('pressing with a fingertip inside the wall moves the wall in to it', () => {
    const s = run('press', { x: wall - 8, y: mid }, 1);
    expect(radiusAt(s, mid)).toBeLessThan(wall - 7);
    expect(radiusAt(s, mid)).toBeGreaterThanOrEqual(wall - 8 - 1e-6);
  });

  it('a pinch pulls the wall out to the pinch', () => {
    const s = run('pull', { x: wall + 10, y: mid }, 1);
    expect(radiusAt(s, mid)).toBeGreaterThan(wall + 9);
  });

  it('a pinch above the rim raises the height', () => {
    const s = run('height', { x: 0, y: cup.heightMm + 20 }, 1);
    expect(s.heightMm).toBeGreaterThan(cup.heightMm + 15);
  });

  it('nothing changes while the wheel is stopped', () => {
    expect(run('press', { x: wall - 8, y: mid }, 0)).toBe(cup);
    expect(run('pull', { x: wall + 10, y: mid }, 0)).toBe(cup);
  });
});
