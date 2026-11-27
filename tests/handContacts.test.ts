import { describe, expect, it } from 'vitest';
import { handContacts } from '../src/gestures/handContacts';
import { handFeatures, rawPose } from '../src/gestures/pose';
import { makeHand, type HandShape } from './hands';

const A = 16 / 9;
// identity-ish mapping: raw video units to "mm"
const toAxis = (p: { x: number; y: number }) => ({ x: p.x * 100, y: (1 - p.y) * 100 });

function contactsFor(shape: HandShape) {
  const lm = makeHand(shape, { aspect: A });
  const f = handFeatures(lm, A);
  return handContacts('right', lm, rawPose(f, false), f, toAxis);
}
const kinds = (shape: HandShape) => Object.fromEntries(contactsFor(shape).map(c => [c.id, c.kind]));

describe('a hand as clay contacts', () => {
  it('an open hand pushes with every fingertip and adds its palm', () => {
    expect(kinds('open')).toEqual({ 'right-4': 'push', 'right-8': 'push', 'right-12': 'push', 'right-16': 'push', 'right-20': 'push', 'right-palm': 'palm' });
  });

  it('a pointing hand pushes with the index finger and thumb; its tucked fingers do nothing', () => {
    expect(kinds('point')).toEqual({ 'right-4': 'push', 'right-8': 'push' });
  });

  it('a curled hand scoops with every finger: tips and middle joints', () => {
    const c = contactsFor('fist');
    expect(c).toHaveLength(8);
    expect(c.every(x => x.kind === 'scoop')).toBe(true);
    expect(c.map(x => x.id)).toContain('right-6');
  });

  it('a pinch is one grab between thumb and index', () => {
    const c = contactsFor('pinch');
    expect(c.filter(x => x.kind === 'grab').map(x => x.id)).toEqual(['right-pinch']);
    expect(c.some(x => x.id === 'right-4' || x.id === 'right-8' || x.kind === 'scoop')).toBe(false);
  });

  it('fingertips and the palm carry the direction they point on the axis plane; scoops and a pinch do not', () => {
    // a hand a third of the frame tall, on a form that fills it: fingers some tens of mm long
    const big = (p: { x: number; y: number }) => ({ x: p.x * 300, y: (1 - p.y) * 300 });
    const lmOpen = makeHand('open', { aspect: A }), fOpen = handFeatures(lmOpen, A);
    const open = handContacts('right', lmOpen, rawPose(fOpen, false), fOpen, big);
    expect(open).toHaveLength(6);
    for (const c of open) {
      expect(c.dir).toBeDefined();
      expect(Math.hypot(c.dir![0], c.dir![1])).toBeCloseTo(1, 9);
    }
    // the test hand points up the frame: its fingers and palm point up the axis plane
    expect(open.find(c => c.id === 'right-12')!.dir![1]).toBeGreaterThan(0.9);
    expect(open.find(c => c.id === 'right-palm')!.dir![1]).toBeGreaterThan(0.7);
    expect(contactsFor('fist').every(c => c.dir === undefined)).toBe(true);
    expect(contactsFor('pinch').find(c => c.kind === 'grab')!.dir).toBeUndefined();
    // a finger pointing at the camera is a few mm long on the axis plane: no direction, a tip
    const lm = makeHand('point', { aspect: A });
    const tiny = (p: { x: number; y: number }) => ({ x: p.x * 3, y: (1 - p.y) * 3 });
    expect(handContacts('right', lm, 'point', handFeatures(lm, A), tiny).every(c => c.dir === undefined)).toBe(true);
  });

  it('drops points that miss the axis plane', () => {
    const lm = makeHand('point', { aspect: A });
    expect(handContacts('left', lm, 'point', handFeatures(lm, A), () => null)).toEqual([]);
  });
});
